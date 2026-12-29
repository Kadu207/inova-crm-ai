import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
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

type AccessAction = 'READ' | 'SEARCH' | 'CONTEXT' | 'EXPORT' | 'FORGET' | 'REINFORCE';

/**
 * Spec 072 fatia 1 — memória permanente da IA. Backend é a fonte da regra:
 * dedupe/ranqueamento/forget/limites aqui; a IA só consome via API. RLS em
 * toda query; dinheiro N/A. Busca textual (FTS pt) agora; semântica na Fatia 3.
 */
@Injectable()
export class AiMemoryService {
  private readonly embeddings: EmbeddingProvider;

  constructor(
    private readonly prisma: PrismaService,
    // Spec 072 fatia 3: porta de embeddings. Default desligada (busca textual).
    @Optional() @Inject(EMBEDDING_PROVIDER) embeddings?: EmbeddingProvider,
  ) {
    this.embeddings = embeddings ?? new DisabledEmbeddingProvider();
  }

  /** Upsert idempotente por `dedupeKey`: reenvio reforça (não duplica). */
  async upsert(tenantId: string, dto: UpsertAiMemoryDto, actorId?: string): Promise<AiMemoryItem> {
    try {
      return await this.upsertOnce(tenantId, dto, actorId);
    } catch (e) {
      // Corrida no unique(dedupe_key): reenviar vira reforço.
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
    // Spec 072 fatia 3: embedding gerado FORA da transação (chamada HTTP). Porta
    // desligada ou indisponível → `null` → não grava/não regride o vetor.
    const vector = this.embeddings.isEnabled
      ? await this.embeddings.embed(`${title ?? ''}\n${content}`.trim(), tenantId)
      : null;
    const embeddingData: { embedding?: Prisma.InputJsonValue; embeddingModel?: string } = vector
      ? {
          embedding: vector as unknown as Prisma.InputJsonValue,
          embeddingModel: this.embeddings.model ?? undefined,
        }
      : {};
    return this.prisma.withTenant(tenantId, async (tx) => {
      if (dto.dedupeKey) {
        const existing = await tx.aiMemoryItem.findFirst({
          where: { tenantId, dedupeKey: dto.dedupeKey },
        });
        if (existing) {
          return tx.aiMemoryItem.update({
            where: { id: existing.id },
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
              pii: dto.pii ?? existing.pii,
              expiresAt: dto.expiresAt ? new Date(dto.expiresAt) : existing.expiresAt,
            },
          });
        }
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
          pii: dto.pii ?? true,
          sourceType: dto.sourceType ?? null,
          sourceId: dto.sourceId ?? null,
          dedupeKey: dto.dedupeKey ?? null,
          expiresAt: dto.expiresAt ? new Date(dto.expiresAt) : null,
          createdById: actorId ?? null,
        },
      });
    });
  }

  async findAll(
    tenantId: string,
    query: ListAiMemoryQueryDto,
    actorId?: string,
  ): Promise<AiMemoryItem[]> {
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
    const item = await this.getOrThrow(tenantId, id);
    await this.logAccess(tenantId, actorId, 'READ', {
      scope: item.scope,
      subjectId: item.subjectId,
    });
    return item;
  }

  /** Top-K para injetar como contexto nas chamadas de IA (ai-services). */
  async context(
    tenantId: string,
    query: ContextAiMemoryQueryDto,
    actorId?: string,
  ): Promise<AiMemoryItem[]> {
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
    const existing = await this.getOrThrow(tenantId, id);
    if (existing.status === MemoryStatus.FORGOTTEN) {
      throw new BadRequestException('Item esquecido (LGPD) não pode ser reforçado');
    }
    await this.prisma.aiMemoryItem.updateMany({
      where: { id, tenantId },
      data: { occurrences: { increment: 1 }, lastReinforcedAt: new Date() },
    });
    await this.logAccess(tenantId, actorId, 'REINFORCE', {
      scope: existing.scope,
      subjectId: existing.subjectId,
    });
    return this.getOrThrow(tenantId, id);
  }

  async update(tenantId: string, id: string, dto: UpdateAiMemoryDto): Promise<AiMemoryItem> {
    const existing = await this.getOrThrow(tenantId, id);
    if (existing.status === MemoryStatus.FORGOTTEN) {
      throw new BadRequestException('Item esquecido (LGPD) não pode ser editado');
    }
    const res = await this.prisma.aiMemoryItem.updateMany({
      where: { id, tenantId },
      data: {
        title: dto.title !== undefined ? redactSecrets(dto.title) : undefined,
        content: dto.content !== undefined ? redactSecrets(dto.content) : undefined,
        importance: dto.importance,
        status: dto.status,
        expiresAt: dto.expiresAt ? new Date(dto.expiresAt) : undefined,
      },
    });
    if (res.count === 0) throw new NotFoundException(`Memória ${id} não encontrada`);
    return this.getOrThrow(tenantId, id);
  }

  /** LGPD — esquece o dado de um titular (tombstone auditável, sem conteúdo). */
  async forgetSubject(
    tenantId: string,
    dto: ForgetAiMemoryDto,
    actorId?: string,
  ): Promise<{ forgotten: number }> {
    const res = await this.prisma.withTenant(tenantId, (tx) =>
      tx.aiMemoryItem.updateMany({
        where: {
          tenantId,
          scope: dto.scope,
          subjectId: dto.subjectId,
          status: { not: MemoryStatus.FORGOTTEN },
        },
        data: {
          status: MemoryStatus.FORGOTTEN,
          content: '',
          title: null,
          embedding: Prisma.DbNull,
          importance: 0,
        },
      }),
    );
    await this.logAccess(tenantId, actorId, 'FORGET', {
      scope: dto.scope,
      subjectId: dto.subjectId,
      resultCount: res.count,
    });
    return { forgotten: res.count };
  }

  /**
   * LGPD — esquece em lote vários titulares de um mesmo escopo DENTRO da
   * transação do chamador (spec 072 fatia 2). Usado pelo purge LGPD (spec 018):
   * esquecer na mesma tx do hard-delete evita que a memória vire órfã quando o
   * titular já não existe para ser re-encontrado numa próxima varredura.
   */
  async forgetSubjectsInTx(
    tx: Prisma.TransactionClient,
    tenantId: string,
    scope: MemoryScope,
    subjectIds: string[],
    actorId = 'system:lgpd-purge',
  ): Promise<{ forgotten: number }> {
    if (subjectIds.length === 0) return { forgotten: 0 };
    const res = await tx.aiMemoryItem.updateMany({
      where: {
        tenantId,
        scope,
        subjectId: { in: subjectIds },
        status: { not: MemoryStatus.FORGOTTEN },
      },
      data: {
        status: MemoryStatus.FORGOTTEN,
        content: '',
        title: null,
        embedding: Prisma.DbNull,
        importance: 0,
      },
    });
    try {
      await tx.aiMemoryAccessLog.create({
        data: { tenantId, actorId, action: 'FORGET', scope, resultCount: res.count },
      });
    } catch {
      // Trilha de acesso não deve derrubar o expurgo.
    }
    return { forgotten: res.count };
  }

  /** LGPD — portabilidade: tudo que há sobre um titular. */
  async exportSubject(
    tenantId: string,
    scope: MemoryScope,
    subjectId: string,
    actorId?: string,
  ): Promise<{ scope: MemoryScope; subjectId: string; count: number; items: AiMemoryItem[] }> {
    const items = await this.prisma.aiMemoryItem.findMany({
      where: { tenantId, scope, subjectId },
      orderBy: { createdAt: 'asc' },
    });
    await this.logAccess(tenantId, actorId, 'EXPORT', {
      scope,
      subjectId,
      resultCount: items.length,
    });
    return { scope, subjectId, count: items.length, items };
  }

  // ─── internos ───────────────────────────────────────────────────────────────

  private async getOrThrow(tenantId: string, id: string): Promise<AiMemoryItem> {
    const item = await this.prisma.aiMemoryItem.findFirst({ where: { id, tenantId } });
    if (!item) throw new NotFoundException(`Memória ${id} não encontrada`);
    return item;
  }

  /**
   * Busca: com `q` usa FTS português (ranqueado por relevância × importância ×
   * recência); sem `q`, ordena por importância/recência. Sempre sob RLS.
   */
  private searchWhere(tenantId: string, filters: SearchFilters): Prisma.AiMemoryItemWhereInput {
    return {
      tenantId,
      ...(filters.scope ? { scope: filters.scope } : {}),
      ...(filters.subjectId ? { subjectId: filters.subjectId } : {}),
      ...(filters.kind ? { kind: filters.kind } : {}),
      status: filters.status ?? { not: MemoryStatus.FORGOTTEN },
    };
  }

  private async searchItems(
    tenantId: string,
    filters: SearchFilters,
    limit: number,
  ): Promise<AiMemoryItem[]> {
    const take = Math.min(Math.max(limit, 1), 100);

    // Caminho semântico (Fatia 3): só com a porta de embeddings ligada e `q`. Busca
    // um pool ACTIVE por tenant/escopo e reclassifica por cosseno × importância ×
    // recência. Porta desligada ou embedding indisponível → segue para o textual.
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
        const items = await tx.aiMemoryItem.findMany({ where: { id: { in: ids } } });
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
