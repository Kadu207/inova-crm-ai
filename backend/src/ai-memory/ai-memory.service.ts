import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  AiMemoryItem,
  MemoryKind,
  MemoryScope,
  MemoryStatus,
  Prisma,
} from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  ContextAiMemoryQueryDto,
  ForgetAiMemoryDto,
  ListAiMemoryQueryDto,
  UpdateAiMemoryDto,
  UpsertAiMemoryDto,
} from './dto/ai-memory.dto';
import { redactSecrets } from './memory-sanitizer';
import {
  addMonths,
  effectiveExpiresAt,
  isAiMemoryEnabled,
  MEMORY_ACCESS_LOG_RETENTION_MONTHS,
} from './memory-policy';
import { EMBEDDING_PROVIDER, EmbeddingProvider } from './embeddings/embedding-provider';
import { DisabledEmbeddingProvider } from './embeddings/disabled-embedding.provider';
import { rerankBySimilarity } from './embeddings/embedding.util';

interface SearchFilters {
  scope?: MemoryScope;
  subjectId?: string;
  kind?: MemoryKind;
  status?: MemoryStatus;
  q?: string;
}

/** Spec 075 fatia 5 — resultado do backfill de embeddings (por tenant). */
export interface BackfillResult {
  enabled: boolean;
  scanned: number;
  embedded: number;
  failed: number;
  remaining: number;
}

export interface MemoryPurgeResult {
  expiredItemsDeleted: number;
  accessLogsDeleted: number;
  metadataCopiesCleaned: number;
}

type AccessAction = 'READ' | 'SEARCH' | 'CONTEXT' | 'EXPORT' | 'FORGET' | 'REINFORCE' | 'BACKFILL';
type Tx = Prisma.TransactionClient;

const TOMBSTONE = {
  status: MemoryStatus.FORGOTTEN,
  content: '',
  title: null,
  embedding: Prisma.DbNull,
  embeddingModel: null,
  importance: 0,
  expiresAt: null,
} as const;

/**
 * Spec 075 — memória permanente da IA, com correções LGPD da revisão do PR #98:
 * FORGOTTEN é terminal em toda escrita; forget/export/purge alcançam resumos
 * CONVERSATION do titular e cópias em `aiSuggestion.metadata.memoryContext`;
 * retenção b3 (12 meses, sem ilimitada p/ dado pessoal); kill-switch próprio
 * `AI_MEMORY_ENABLED` (forget/export/purge LGPD seguem ativos desligado).
 * Backend é a fonte da regra; RLS em toda query.
 */
@Injectable()
export class AiMemoryService {
  private readonly logger = new Logger(AiMemoryService.name);
  private readonly embeddings: EmbeddingProvider;

  constructor(
    private readonly prisma: PrismaService,
    @Optional() @Inject(EMBEDDING_PROVIDER) embeddings?: EmbeddingProvider,
  ) {
    this.embeddings = embeddings ?? new DisabledEmbeddingProvider();
  }

  private assertEnabled(): void {
    if (!isAiMemoryEnabled()) {
      throw new ServiceUnavailableException(
        'Memória permanente desligada (AI_MEMORY_ENABLED=false)',
      );
    }
  }

  /** Upsert idempotente por `dedupeKey`: reenvio reforça (não duplica). */
  async upsert(tenantId: string, dto: UpsertAiMemoryDto, actorId?: string): Promise<AiMemoryItem> {
    this.assertEnabled();
    try {
      return await this.upsertOnce(tenantId, dto, actorId);
    } catch (e) {
      if (
        dto.dedupeKey &&
        e instanceof Prisma.PrismaClientKnownRequestError &&
        e.code === 'P2002'
      ) {
        return this.upsertOnce(tenantId, dto, actorId);
      }
      throw e;
    }
  }

  private async upsertOnce(
    tenantId: string,
    dto: UpsertAiMemoryDto,
    actorId?: string,
  ): Promise<AiMemoryItem> {
    const content = redactSecrets(dto.content);
    const title = dto.title ? redactSecrets(dto.title) : null;
    // FORGOTTEN terminal: checa ANTES de gerar embedding (não envia conteúdo
    // esquecido ao ai-services) e antes de qualquer escrita.
    const existing = await this.findUpsertTarget(tenantId, dto);
    if (existing?.status === MemoryStatus.FORGOTTEN) return existing;

    const vector = this.embeddings.isEnabled
      ? await this.embeddings.embed(`${title ?? ''}\n${content}`.trim(), tenantId)
      : null;
    const embeddingData: { embedding?: Prisma.InputJsonValue; embeddingModel?: string } = vector
      ? {
          embedding: vector as unknown as Prisma.InputJsonValue,
          embeddingModel: this.embeddings.model ?? undefined,
        }
      : {};
    const pii = dto.pii ?? existing?.pii ?? true;
    const expiresAt = effectiveExpiresAt(existing?.scope ?? dto.scope, pii, dto.expiresAt);

    return this.prisma.withTenant(tenantId, async (tx) => {
      if (existing) {
        const res = await tx.aiMemoryItem.updateMany({
          where: { id: existing.id, tenantId, status: { not: MemoryStatus.FORGOTTEN } },
          data: {
            ...embeddingData,
            content,
            title,
            kind: dto.kind,
            importance:
              dto.importance !== undefined
                ? Math.max(existing.importance, dto.importance)
                : existing.importance,
            occurrences: { increment: 1 },
            lastReinforcedAt: new Date(),
            status: MemoryStatus.ACTIVE,
            sourceType: dto.sourceType ?? existing.sourceType,
            sourceId: dto.sourceId ?? existing.sourceId,
            pii,
            expiresAt,
          },
        });
        const row = await tx.aiMemoryItem.findFirst({ where: { id: existing.id, tenantId } });
        if (!row) throw new NotFoundException(`Memória ${existing.id} não encontrada`);
        // Corrida com forget: updateMany não tocou o tombstone; devolve ele.
        void res;
        return row;
      }
      return tx.aiMemoryItem.create({
        data: {
          ...embeddingData,
          tenantId,
          scope: dto.scope,
          subjectId: dto.subjectId ?? null,
          kind: dto.kind,
          title,
          content,
          importance: dto.importance ?? 0,
          pii,
          sourceType: dto.sourceType ?? null,
          sourceId: dto.sourceId ?? null,
          dedupeKey: dto.dedupeKey ?? null,
          expiresAt,
          createdById: actorId ?? null,
        },
      });
    });
  }

  /** Alvo do upsert: por dedupeKey, ou pela fonte (scope+subject+source) esquecida. */
  private async findUpsertTarget(
    tenantId: string,
    dto: UpsertAiMemoryDto,
  ): Promise<AiMemoryItem | null> {
    const ors: Prisma.AiMemoryItemWhereInput[] = [];
    if (dto.dedupeKey) ors.push({ dedupeKey: dto.dedupeKey });
    if (dto.sourceId) {
      ors.push({
        scope: dto.scope,
        subjectId: dto.subjectId ?? null,
        sourceType: dto.sourceType ?? null,
        sourceId: dto.sourceId,
        status: MemoryStatus.FORGOTTEN,
      });
    }
    if (ors.length === 0) return null;
    return this.prisma.withTenant(tenantId, (tx) =>
      tx.aiMemoryItem.findFirst({ where: { tenantId, OR: ors } }),
    );
  }

  async findAll(
    tenantId: string,
    query: ListAiMemoryQueryDto,
    actorId?: string,
  ): Promise<AiMemoryItem[]> {
    if (!isAiMemoryEnabled()) return [];
    const items = await this.searchItems(tenantId, query, query.limit ?? 20);
    await this.logAccess(tenantId, actorId, query.q ? 'SEARCH' : 'READ', {
      scope: query.scope,
      subjectId: query.subjectId,
      query: query.q,
      resultCount: items.length,
    });
    return items;
  }

  async findOne(tenantId: string, id: string, actorId?: string): Promise<AiMemoryItem> {
    this.assertEnabled();
    const item = await this.getOrThrow(tenantId, id);
    if (item.expiresAt && item.expiresAt <= new Date()) {
      throw new NotFoundException(`Memória ${id} não encontrada`);
    }
    await this.logAccess(tenantId, actorId, 'READ', {
      scope: item.scope,
      subjectId: item.subjectId,
    });
    return item;
  }

  /** Top-K para injetar como contexto nas chamadas de IA. Desligado → []. */
  async context(
    tenantId: string,
    query: ContextAiMemoryQueryDto,
    actorId?: string,
  ): Promise<AiMemoryItem[]> {
    if (!isAiMemoryEnabled()) return [];
    const items = await this.searchItems(
      tenantId,
      { scope: query.scope, subjectId: query.subjectId, status: MemoryStatus.ACTIVE, q: query.q },
      query.limit ?? 10,
    );
    await this.logAccess(tenantId, actorId, 'CONTEXT', {
      scope: query.scope,
      subjectId: query.subjectId,
      query: query.q,
      resultCount: items.length,
    });
    return items;
  }

  async reinforce(tenantId: string, id: string, actorId?: string): Promise<AiMemoryItem> {
    this.assertEnabled();
    const existing = await this.getOrThrow(tenantId, id);
    if (existing.status === MemoryStatus.FORGOTTEN) {
      throw new BadRequestException('Item esquecido (LGPD) não pode ser reforçado');
    }
    const res = await this.prisma.aiMemoryItem.updateMany({
      where: {
        id,
        tenantId,
        status: { not: MemoryStatus.FORGOTTEN },
        OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
      },
      data: { occurrences: { increment: 1 }, lastReinforcedAt: new Date() },
    });
    if (res.count === 0) {
      throw new BadRequestException('Item expirado ou esquecido não pode ser reforçado');
    }
    await this.logAccess(tenantId, actorId, 'REINFORCE', {
      scope: existing.scope,
      subjectId: existing.subjectId,
    });
    return this.getOrThrow(tenantId, id);
  }

  async update(tenantId: string, id: string, dto: UpdateAiMemoryDto): Promise<AiMemoryItem> {
    const existing = await this.getOrThrow(tenantId, id);
    if (existing.status === MemoryStatus.FORGOTTEN) {
      // Forget oficial é idempotente: PATCH FORGOTTEN repetido é sucesso no-op.
      if (dto.status === MemoryStatus.FORGOTTEN) return existing;
      throw new BadRequestException('Item esquecido (LGPD) não pode ser editado');
    }
    if (dto.status === MemoryStatus.FORGOTTEN) {
      // PATCH para FORGOTTEN = forget: zera conteúdo/título/embedding e limpa
      // cópias em metadata, mesmo com kill-switch desligado (LGPD).
      return this.prisma.withTenant(tenantId, async (tx) => {
        await tx.aiMemoryItem.updateMany({
          where: { id, tenantId, status: { not: MemoryStatus.FORGOTTEN } },
          data: { ...TOMBSTONE },
        });
        await this.cleanMetadataCopies(tx, tenantId, [id]);
        const row = await tx.aiMemoryItem.findFirst({ where: { id, tenantId } });
        if (!row) throw new NotFoundException(`Memória ${id} não encontrada`);
        return row;
      });
    }
    this.assertEnabled();
    const res = await this.prisma.aiMemoryItem.updateMany({
      where: { id, tenantId, status: { not: MemoryStatus.FORGOTTEN } },
      data: {
        title: dto.title !== undefined ? redactSecrets(dto.title) : undefined,
        content: dto.content !== undefined ? redactSecrets(dto.content) : undefined,
        importance: dto.importance,
        status: dto.status,
        expiresAt:
          dto.expiresAt !== undefined
            ? effectiveExpiresAt(existing.scope, existing.pii, dto.expiresAt)
            : undefined,
      },
    });
    if (res.count === 0) throw new NotFoundException(`Memória ${id} não encontrada`);
    return this.getOrThrow(tenantId, id);
  }

  /**
   * LGPD — esquece o dado de um titular, incluindo resumos CONVERSATION dele
   * (mapeados via contato/lead/empresa) e cópias em metadata. Idempotente:
   * repetir não ressuscita nem conta de novo; cria tombstones das conversas
   * ainda sem resumo para a ingestão não regravar trechos pré-forget.
   */
  async forgetSubject(
    tenantId: string,
    dto: ForgetAiMemoryDto,
    actorId?: string,
  ): Promise<{ forgotten: number }> {
    const forgotten = await this.prisma.withTenant(tenantId, (tx) =>
      this.forgetSubjectInTx(tx, tenantId, dto.scope, dto.subjectId),
    );
    await this.logAccess(tenantId, actorId, 'FORGET', {
      scope: dto.scope,
      subjectId: dto.subjectId,
      resultCount: forgotten,
    });
    return { forgotten };
  }

  /** Forget em lote dentro da tx do chamador (purge LGPD). */
  async forgetSubjectsInTx(
    tx: Tx,
    tenantId: string,
    scope: MemoryScope,
    subjectIds: string[],
    actorId = 'system:lgpd-purge',
  ): Promise<{ forgotten: number }> {
    if (subjectIds.length === 0) return { forgotten: 0 };
    let forgotten = 0;
    if (typeof tx.aiMemoryItem.findMany !== 'function') {
      // Compat com mocks antigos sem findMany: caminho direto por escopo.
      const res = await tx.aiMemoryItem.updateMany({
        where: {
          tenantId,
          scope,
          subjectId: { in: subjectIds },
          status: { not: MemoryStatus.FORGOTTEN },
        },
        data: { ...TOMBSTONE },
      });
      forgotten = res.count;
    } else {
      for (const subjectId of subjectIds) {
        forgotten += await this.forgetSubjectInTx(tx, tenantId, scope, subjectId);
      }
    }
    try {
      await tx.aiMemoryAccessLog.create({
        data: { tenantId, actorId, action: 'FORGET', scope, resultCount: forgotten },
      });
    } catch {
      // Trilha de acesso não deve derrubar o expurgo.
    }
    return { forgotten };
  }

  private async forgetSubjectInTx(
    tx: Tx,
    tenantId: string,
    scope: MemoryScope,
    subjectId: string,
  ): Promise<number> {
    const targets = await this.resolveSubjectTargets(tx, tenantId, scope, subjectId);
    const items = await tx.aiMemoryItem.findMany({
      where: {
        tenantId,
        status: { not: MemoryStatus.FORGOTTEN },
        OR: targets.conditions,
      },
      select: { id: true },
    });
    const ids = items.map((i) => i.id);
    let forgotten = 0;
    if (ids.length > 0) {
      const res = await tx.aiMemoryItem.updateMany({
        where: { tenantId, id: { in: ids }, status: { not: MemoryStatus.FORGOTTEN } },
        data: { ...TOMBSTONE },
      });
      forgotten = res.count;
      await this.cleanMetadataCopies(tx, tenantId, ids);
    }
    await this.ensureTombstones(tx, tenantId, scope, subjectId, targets.conversationIds);
    return forgotten;
  }

  /**
   * Tombstones sem PII que bloqueiam ressurreição: um por conversa do titular
   * sem resumo (dedupeKey da ingestão) e, se o titular não tinha item algum,
   * um do próprio escopo (marca temporal p/ a ingestão filtrar pré-forget).
   */
  private async ensureTombstones(
    tx: Tx,
    tenantId: string,
    scope: MemoryScope,
    subjectId: string,
    conversationIds: string[],
  ): Promise<void> {
    if (typeof tx.aiMemoryItem.create !== 'function') return;
    if (conversationIds.length > 0) {
      const existing = await tx.aiMemoryItem.findMany({
        where: { tenantId, scope: MemoryScope.CONVERSATION, subjectId: { in: conversationIds } },
        select: { subjectId: true },
      });
      const covered = new Set(existing.map((e) => e.subjectId));
      for (const conversationId of conversationIds) {
        if (covered.has(conversationId)) continue;
        await tx.aiMemoryItem.create({
          data: {
            tenantId,
            scope: MemoryScope.CONVERSATION,
            subjectId: conversationId,
            kind: MemoryKind.SUMMARY,
            title: null,
            content: '',
            importance: 0,
            pii: true,
            status: MemoryStatus.FORGOTTEN,
            sourceType: 'CONVERSATION',
            sourceId: conversationId,
            dedupeKey: `conversation:${conversationId}:summary`,
            expiresAt: null,
          },
        });
      }
    }
    const own = await tx.aiMemoryItem.findFirst({
      where: { tenantId, scope, subjectId },
      select: { id: true },
    });
    if (!own) {
      await tx.aiMemoryItem.create({
        data: {
          tenantId,
          scope,
          subjectId,
          kind: MemoryKind.FACT,
          title: null,
          content: '',
          importance: 0,
          pii: true,
          status: MemoryStatus.FORGOTTEN,
          sourceType: 'LGPD_FORGET',
          sourceId: subjectId,
          dedupeKey: `forget:${scope}:${subjectId}`,
          expiresAt: null,
        },
      });
    }
  }

  /**
   * Mapeia titular → condições de memória que são dele, incluindo resumos
   * CONVERSATION: CONTACT alcança seus leads e conversas; LEAD alcança seu
   * contato e conversas; COMPANY alcança contatos/leads da empresa e as
   * conversas deles. TENANT/USER/CONVERSATION são só o próprio escopo.
   */
  async resolveSubjectTargets(
    tx: Tx,
    tenantId: string,
    scope: MemoryScope,
    subjectId: string,
  ): Promise<{ conditions: Prisma.AiMemoryItemWhereInput[]; conversationIds: string[] }> {
    const contactIds = new Set<string>();
    const leadIds = new Set<string>();
    const companyIds = new Set<string>();
    let conversationIds: string[] = [];

    const findIds = async (
      delegate: { findMany?: (args: never) => Promise<{ id: string }[]> } | undefined,
      where: Record<string, unknown>,
    ): Promise<string[]> => {
      if (!delegate?.findMany) return [];
      const rows = await delegate.findMany({ where, select: { id: true } } as never);
      return rows.map((r) => r.id);
    };

    if (scope === MemoryScope.CONTACT) {
      contactIds.add(subjectId);
      for (const id of await findIds(tx.lead, { tenantId, contactId: subjectId })) leadIds.add(id);
    } else if (scope === MemoryScope.LEAD) {
      leadIds.add(subjectId);
      const lead = tx.lead?.findFirst
        ? await tx.lead.findFirst({
            where: { id: subjectId, tenantId },
            select: { contactId: true },
          })
        : null;
      if (lead?.contactId) contactIds.add(lead.contactId);
    } else if (scope === MemoryScope.COMPANY) {
      companyIds.add(subjectId);
      for (const id of await findIds(tx.contact, { tenantId, companyId: subjectId })) {
        contactIds.add(id);
      }
      for (const id of await findIds(tx.lead, { tenantId, companyId: subjectId })) leadIds.add(id);
      if (contactIds.size > 0) {
        for (const id of await findIds(tx.lead, {
          tenantId,
          contactId: { in: [...contactIds] },
        })) {
          leadIds.add(id);
        }
      }
    } else if (scope === MemoryScope.CONVERSATION) {
      conversationIds = [subjectId];
    }

    if (scope !== MemoryScope.CONVERSATION && (contactIds.size > 0 || leadIds.size > 0)) {
      const ors: Record<string, unknown>[] = [];
      if (contactIds.size > 0) ors.push({ contactId: { in: [...contactIds] } });
      if (leadIds.size > 0) ors.push({ leadId: { in: [...leadIds] } });
      conversationIds = await findIds(tx.conversation, { tenantId, OR: ors });
    }

    const conditions: Prisma.AiMemoryItemWhereInput[] = [{ scope, subjectId }];
    if (contactIds.size > 0 && scope !== MemoryScope.CONTACT) {
      conditions.push({ scope: MemoryScope.CONTACT, subjectId: { in: [...contactIds] } });
    }
    if (leadIds.size > 0 && scope !== MemoryScope.LEAD) {
      conditions.push({ scope: MemoryScope.LEAD, subjectId: { in: [...leadIds] } });
    }
    if (companyIds.size > 0 && scope !== MemoryScope.COMPANY) {
      conditions.push({ scope: MemoryScope.COMPANY, subjectId: { in: [...companyIds] } });
    }
    if (conversationIds.length > 0 && scope !== MemoryScope.CONVERSATION) {
      conditions.push({ scope: MemoryScope.CONVERSATION, subjectId: { in: conversationIds } });
    }
    return { conditions, conversationIds };
  }

  /**
   * Remove entradas `memoryContext` dos ids esquecidos/expirados das cópias
   * em `ai_suggestions.metadata`. Busca por JSONB `@>`; fallback varredura.
   */
  async cleanMetadataCopies(tx: Tx, tenantId: string, memoryIds: string[]): Promise<number> {
    if (memoryIds.length === 0 || !tx.aiSuggestion?.update) return 0;
    type Row = { id: string; metadata: unknown };
    let rows: Row[] | null = null;
    if (typeof tx.$queryRaw === 'function') {
      try {
        const conds = memoryIds.map(
          (id) => Prisma.sql`metadata->'memoryContext' @> ${JSON.stringify([{ id }])}::jsonb`,
        );
        rows = await tx.$queryRaw<Row[]>(Prisma.sql`
          SELECT id, metadata FROM ai_suggestions
          WHERE tenant_id = ${tenantId} AND (${Prisma.join(conds, ' OR ')})
        `);
      } catch {
        rows = null;
      }
    }
    if (!rows) {
      if (!tx.aiSuggestion.findMany) return 0;
      rows = await tx.aiSuggestion.findMany({
        where: { tenantId },
        select: { id: true, metadata: true },
      });
    }
    const drop = new Set(memoryIds);
    let cleaned = 0;
    for (const row of rows) {
      const metadata = (row.metadata ?? {}) as Record<string, unknown>;
      const ctx = metadata.memoryContext;
      if (!Array.isArray(ctx)) continue;
      const kept = ctx.filter(
        (e) => !(e && typeof e === 'object' && drop.has(String((e as { id?: unknown }).id))),
      );
      if (kept.length === ctx.length) continue;
      await tx.aiSuggestion.update({
        where: { id: row.id },
        data: {
          metadata: { ...metadata, memoryContext: kept } as unknown as Prisma.InputJsonValue,
        },
      });
      cleaned += 1;
    }
    return cleaned;
  }

  /**
   * Retenção b3 na tx do chamador (purge LGPD): apaga itens expirados
   * (hard-delete, incl. cópias em metadata) e access_log com >12 meses.
   * Roda mesmo com kill-switch desligado. Repetir é no-op.
   */
  async purgeExpiredInTx(tx: Tx, tenantId: string, now = new Date()): Promise<MemoryPurgeResult> {
    let expiredItemsDeleted = 0;
    let metadataCopiesCleaned = 0;
    if (typeof tx.aiMemoryItem.findMany === 'function' && tx.aiMemoryItem.deleteMany) {
      const expired = await tx.aiMemoryItem.findMany({
        where: { tenantId, expiresAt: { lte: now } },
        select: { id: true },
      });
      const ids = expired.map((i) => i.id);
      if (ids.length > 0) {
        metadataCopiesCleaned = await this.cleanMetadataCopies(tx, tenantId, ids);
        const res = await tx.aiMemoryItem.deleteMany({ where: { tenantId, id: { in: ids } } });
        expiredItemsDeleted = res.count;
      }
    }
    let accessLogsDeleted = 0;
    if (tx.aiMemoryAccessLog?.deleteMany) {
      const cutoff = addMonths(now, -MEMORY_ACCESS_LOG_RETENTION_MONTHS);
      const res = await tx.aiMemoryAccessLog.deleteMany({
        where: { tenantId, createdAt: { lt: cutoff } },
      });
      accessLogsDeleted = res.count;
    }
    return { expiredItemsDeleted, accessLogsDeleted, metadataCopiesCleaned };
  }

  /** LGPD — portabilidade: tudo sobre o titular, incl. resumos de conversa. */
  async exportSubject(
    tenantId: string,
    scope: MemoryScope,
    subjectId: string,
    actorId?: string,
  ): Promise<{ scope: MemoryScope; subjectId: string; count: number; items: AiMemoryItem[] }> {
    const items = await this.prisma.withTenant(tenantId, async (tx) => {
      const targets = await this.resolveSubjectTargets(tx, tenantId, scope, subjectId);
      return tx.aiMemoryItem.findMany({
        where: { tenantId, OR: targets.conditions },
        orderBy: { createdAt: 'asc' },
      });
    });
    await this.logAccess(tenantId, actorId, 'EXPORT', {
      scope,
      subjectId,
      resultCount: items.length,
    });
    return { scope, subjectId, count: items.length, items };
  }

  /**
   * Backfill de embeddings (fatia 5). No-op se embeddings ou memória
   * desligados. Nunca toca FORGOTTEN nem expirado (where na escrita também).
   */
  async backfillEmbeddings(
    tenantId: string,
    opts: { max?: number } = {},
    actorId?: string,
  ): Promise<BackfillResult> {
    if (!isAiMemoryEnabled() || !this.embeddings.isEnabled) {
      return { enabled: false, scanned: 0, embedded: 0, failed: 0, remaining: 0 };
    }
    const model = this.embeddings.model;
    const rawMax = Number(process.env.AI_MEMORY_BACKFILL_MAX);
    const defMax = Number.isFinite(rawMax) && rawMax > 0 ? rawMax : 200;
    const max = Math.min(2000, Math.max(1, Math.floor(opts.max ?? defMax)));
    const where = this.backfillWhere(tenantId, model);

    const candidates = await this.prisma.withTenant(tenantId, (tx) =>
      tx.aiMemoryItem.findMany({
        where,
        orderBy: { createdAt: 'asc' },
        take: max,
        select: { id: true, title: true, content: true },
      }),
    );

    let embedded = 0;
    let failed = 0;
    for (const item of candidates) {
      let vector: number[] | null = null;
      try {
        vector = await this.embeddings.embed(
          `${item.title ?? ''}\n${item.content}`.trim(),
          tenantId,
        );
      } catch {
        vector = null;
      }
      if (!vector) {
        failed += 1;
        continue;
      }
      const v = vector;
      const res = await this.prisma.withTenant(tenantId, (tx) =>
        tx.aiMemoryItem.updateMany({
          where: {
            id: item.id,
            tenantId,
            status: { not: MemoryStatus.FORGOTTEN },
            OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
          },
          data: {
            embedding: v as unknown as Prisma.InputJsonValue,
            embeddingModel: model ?? undefined,
          },
        }),
      );
      if (res.count > 0) embedded += 1;
      else failed += 1;
    }

    const remaining = await this.prisma.withTenant(tenantId, (tx) =>
      tx.aiMemoryItem.count({ where }),
    );
    await this.logAccess(tenantId, actorId, 'BACKFILL', { resultCount: embedded });
    return { enabled: true, scanned: candidates.length, embedded, failed, remaining };
  }

  async backfillAllTenants(
    opts: { max?: number } = {},
  ): Promise<BackfillResult & { tenants: number }> {
    if (!isAiMemoryEnabled() || !this.embeddings.isEnabled) {
      return { enabled: false, tenants: 0, scanned: 0, embedded: 0, failed: 0, remaining: 0 };
    }
    const tenants = await this.prisma.tenant.findMany({ select: { id: true } });
    let scanned = 0;
    let embedded = 0;
    let failed = 0;
    let remaining = 0;
    for (const t of tenants) {
      try {
        const r = await this.backfillEmbeddings(t.id, opts, 'system:embeddings-backfill');
        scanned += r.scanned;
        embedded += r.embedded;
        failed += r.failed;
        remaining += r.remaining;
      } catch (err) {
        this.logger.warn(
          `Backfill de embeddings falhou no tenant ${t.id}: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }
    return { enabled: true, tenants: tenants.length, scanned, embedded, failed, remaining };
  }

  private backfillWhere(tenantId: string, model: string | null): Prisma.AiMemoryItemWhereInput {
    const staleOrMissing: Prisma.AiMemoryItemWhereInput = model
      ? { OR: [{ embeddingModel: null }, { embeddingModel: { not: model } }] }
      : { embeddingModel: null };
    return {
      tenantId,
      status: { not: MemoryStatus.FORGOTTEN },
      AND: [
        staleOrMissing,
        { OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] },
      ],
    };
  }

  private async getOrThrow(tenantId: string, id: string): Promise<AiMemoryItem> {
    const item = await this.prisma.aiMemoryItem.findFirst({ where: { id, tenantId } });
    if (!item) throw new NotFoundException(`Memória ${id} não encontrada`);
    return item;
  }

  private searchWhere(tenantId: string, filters: SearchFilters): Prisma.AiMemoryItemWhereInput {
    return {
      tenantId,
      ...(filters.scope ? { scope: filters.scope } : {}),
      ...(filters.subjectId ? { subjectId: filters.subjectId } : {}),
      ...(filters.kind ? { kind: filters.kind } : {}),
      status: filters.status ?? { not: MemoryStatus.FORGOTTEN },
      // Retenção b3: expirado não é lido nem injetado, mesmo antes do purge.
      OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
    };
  }

  private async searchItems(
    tenantId: string,
    filters: SearchFilters,
    limit: number,
  ): Promise<AiMemoryItem[]> {
    const take = Math.min(Math.max(limit, 1), 100);

    if (this.embeddings.isEnabled && filters.q && filters.q.trim()) {
      const queryVec = await this.embeddings.embed(filters.q.trim(), tenantId);
      if (queryVec) {
        const rawPool = Number(process.env.AI_MEMORY_SEMANTIC_POOL);
        const poolSize = Math.min(
          500,
          Math.max(take, Number.isFinite(rawPool) && rawPool > 0 ? rawPool : 200),
        );
        const pool = await this.prisma.aiMemoryItem.findMany({
          where: this.searchWhere(tenantId, filters),
          orderBy: [
            { importance: 'desc' },
            { lastReinforcedAt: { sort: 'desc', nulls: 'last' } },
            { createdAt: 'desc' },
          ],
          take: poolSize,
        });
        return rerankBySimilarity(pool, queryVec, take);
      }
    }

    if (filters.q && filters.q.trim()) {
      const q = filters.q.trim();
      return this.prisma.withTenant(tenantId, async (tx) => {
        const conds: Prisma.Sql[] = [Prisma.sql`tenant_id = ${tenantId}`];
        if (filters.status) {
          conds.push(Prisma.sql`status = ${filters.status}::"MemoryStatus"`);
        } else {
          conds.push(Prisma.sql`status <> 'FORGOTTEN'::"MemoryStatus"`);
        }
        conds.push(Prisma.sql`(expires_at IS NULL OR expires_at > now())`);
        if (filters.scope) conds.push(Prisma.sql`scope = ${filters.scope}::"MemoryScope"`);
        if (filters.subjectId) conds.push(Prisma.sql`subject_id = ${filters.subjectId}`);
        if (filters.kind) conds.push(Prisma.sql`kind = ${filters.kind}::"MemoryKind"`);
        conds.push(
          Prisma.sql`to_tsvector('portuguese', coalesce(title, '') || ' ' || content) @@ plainto_tsquery('portuguese', ${q})`,
        );
        const rows = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
          SELECT id FROM ai_memory_items
          WHERE ${Prisma.join(conds, ' AND ')}
          ORDER BY ts_rank(
                     to_tsvector('portuguese', coalesce(title, '') || ' ' || content),
                     plainto_tsquery('portuguese', ${q})
                   ) DESC,
                   importance DESC,
                   created_at DESC
          LIMIT ${take}
        `);
        const ids = rows.map((r) => r.id);
        if (ids.length === 0) return [];
        const items = await tx.aiMemoryItem.findMany({
          where: {
            id: { in: ids },
            OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
          },
        });
        const byId = new Map(items.map((i) => [i.id, i]));
        return ids.map((id) => byId.get(id)).filter((i): i is AiMemoryItem => Boolean(i));
      });
    }

    return this.prisma.aiMemoryItem.findMany({
      where: this.searchWhere(tenantId, filters),
      orderBy: [
        { importance: 'desc' },
        { lastReinforcedAt: { sort: 'desc', nulls: 'last' } },
        { createdAt: 'desc' },
      ],
      take,
    });
  }

  private async logAccess(
    tenantId: string,
    actorId: string | undefined,
    action: AccessAction,
    opts: { scope?: MemoryScope; subjectId?: string | null; query?: string; resultCount?: number },
  ): Promise<void> {
    try {
      await this.prisma.aiMemoryAccessLog.create({
        data: {
          tenantId,
          actorId: actorId ?? null,
          action,
          scope: opts.scope ?? null,
          subjectId: opts.subjectId ?? null,
          query: opts.query ? redactSecrets(opts.query).slice(0, 300) : null,
          resultCount: opts.resultCount ?? null,
        },
      });
    } catch {
      // Trilha de acesso não deve derrubar a request principal.
    }
  }
}
