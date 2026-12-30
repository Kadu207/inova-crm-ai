import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  Conversation,
  ConversationMessage,
  ConversationStatus,
  MemoryKind,
  MemoryScope,
  MemoryStatus,
} from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AiMemoryService } from './ai-memory.service';
import { MEMORY_CONTENT_MAX } from './dto/ai-memory.dto';
import { isAiMemoryEnabled } from './memory-policy';
import { redactSecrets } from './memory-sanitizer';

export interface IngestResult {
  scanned: number;
  ingested: number;
}

export interface TenantIngestResult extends IngestResult {
  tenants: number;
}

type SummaryConversation = Pick<Conversation, 'id' | 'channel' | 'title' | 'contactId' | 'leadId'>;
type SummaryMessage = Pick<ConversationMessage, 'direction' | 'body' | 'sentAt'>;

const EXCERPT_MAX = 80;

/**
 * Spec 075 fatia 2 — ingestão automática de memória a partir de conversas.
 * Gera um `SUMMARY` pesquisável por conversa resolvida (retenção b3: 12 meses
 * via expiresAt padrão do upsert; sem retenção ilimitada). Minimização: título
 * sem nome/título da conversa e trechos literais curtos (80 chars, sanitizados).
 * Motor determinístico: o backend é a fonte da regra e não chama LLM aqui; o
 * modelo entra atrás desta política na Fatia 4. Idempotente por `dedupeKey`, com
 * guarda de obsolescência para varreduras repetidas não inflarem `occurrences`.
 */
@Injectable()
export class ConversationMemoryService {
  private readonly logger = new Logger(ConversationMemoryService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly aiMemory: AiMemoryService,
    private readonly config: ConfigService,
  ) {}

  private envNumber(name: string, fallback: number): number {
    const raw = Number(this.config.get(name, String(fallback)));
    return Number.isFinite(raw) && raw > 0 ? raw : fallback;
  }

  /** `conversation:<id>:summary` — chave idempotente do resumo por conversa. */
  static dedupeKeyFor(conversationId: string): string {
    return `conversation:${conversationId}:summary`;
  }

  /** Monta o texto determinístico do resumo (puro; testável sem banco). */
  buildSummary(
    conv: SummaryConversation,
    messages: SummaryMessage[],
  ): { title: string; content: string; importance: number } {
    const ordered = [...messages].sort((a, b) => a.sentAt.getTime() - b.sentAt.getTime());
    const inbound = ordered.filter((m) => m.direction === 'inbound');
    const outbound = ordered.filter((m) => m.direction === 'outbound');
    const first = ordered[0];
    const last = ordered[ordered.length - 1];
    const channel = conv.channel?.trim() || 'omnichannel';

    const title = `Resumo — conversa ${channel}`.slice(0, 300);

    const content = [
      'Resumo da conversa (gerado automaticamente ao resolver; retenção de 12 meses).',
      `Canal: ${channel}. Status: RESOLVED.`,
      `Período: ${fmt(first.sentAt)} a ${fmt(last.sentAt)}.`,
      `Mensagens: ${ordered.length} (${inbound.length} recebidas, ${outbound.length} enviadas).`,
      `Primeira mensagem (cliente): "${excerpt((inbound[0] ?? first).body)}"`,
      `Última mensagem: "${excerpt(last.body)}"`,
    ]
      .join('\n')
      .slice(0, MEMORY_CONTENT_MAX);

    // Conversas mais longas tendem a carregar mais contexto: importância cresce
    // com o volume, limitada a 100.
    const importance = Math.min(100, 30 + ordered.length * 2);

    return { title, content, importance };
  }

  /**
   * Gera/atualiza o resumo permanente de uma conversa. Idempotente: pula quando o
   * resumo já reflete a última mensagem (evita reforço espúrio).
   */
  async summarizeConversation(
    tenantId: string,
    conversationId: string,
  ): Promise<{ ingested: boolean; reason?: string }> {
    if (!isAiMemoryEnabled()) return { ingested: false, reason: 'memory_disabled' };
    const data = await this.prisma.withTenant(tenantId, async (tx) => {
      const conv = await tx.conversation.findFirst({
        where: { id: conversationId, tenantId },
      });
      if (!conv) return null;
      const existing = await tx.aiMemoryItem.findFirst({
        where: { tenantId, dedupeKey: ConversationMemoryService.dedupeKeyFor(conversationId) },
        select: { updatedAt: true, status: true },
      });
      // FORGOTTEN terminal: nem lê as mensagens para regravar o resumo.
      if (existing?.status === MemoryStatus.FORGOTTEN) {
        return { conv, messages: [], existing, forgotten: true as const, forgottenAt: null };
      }
      // Titular esquecido (contato/lead): trechos anteriores ao forget nunca
      // voltam; só mensagens posteriores ao tombstone podem gerar resumo novo.
      const titularOrs = [
        ...(conv.contactId
          ? [{ scope: MemoryScope.CONTACT, subjectId: conv.contactId }]
          : []),
        ...(conv.leadId ? [{ scope: MemoryScope.LEAD, subjectId: conv.leadId }] : []),
      ];
      let forgottenAt: Date | null = null;
      if (titularOrs.length > 0 && typeof tx.aiMemoryItem.findMany === 'function') {
        const tombstones = await tx.aiMemoryItem.findMany({
          where: { tenantId, status: MemoryStatus.FORGOTTEN, OR: titularOrs },
          select: { updatedAt: true },
        });
        for (const t of tombstones) {
          if (!forgottenAt || t.updatedAt > forgottenAt) forgottenAt = t.updatedAt;
        }
      }
      const messages = await tx.conversationMessage.findMany({
        where: {
          tenantId,
          conversationId,
          ...(forgottenAt ? { sentAt: { gt: forgottenAt } } : {}),
        },
        orderBy: { sentAt: 'asc' },
      });
      return { conv, messages, existing, forgotten: false as const, forgottenAt };
    });

    if (!data) return { ingested: false, reason: 'not_found' };
    if (data.forgotten) return { ingested: false, reason: 'forgotten' };
    if (data.messages.length === 0) {
      return { ingested: false, reason: data.forgottenAt ? 'forgotten' : 'no_messages' };
    }

    const lastMessageAt = data.messages.reduce<Date>(
      (acc, m) => (m.sentAt > acc ? m.sentAt : acc),
      data.messages[0].sentAt,
    );
    if (data.existing && data.existing.updatedAt >= lastMessageAt) {
      return { ingested: false, reason: 'up_to_date' };
    }

    const { title, content, importance } = this.buildSummary(data.conv, data.messages);
    await this.aiMemory.upsert(
      tenantId,
      {
        scope: MemoryScope.CONVERSATION,
        subjectId: conversationId,
        kind: MemoryKind.SUMMARY,
        title,
        content,
        importance,
        sourceType: 'CONVERSATION',
        sourceId: conversationId,
        dedupeKey: ConversationMemoryService.dedupeKeyFor(conversationId),
        pii: true,
      },
      'system:conversation-ingest',
    );
    return { ingested: true };
  }

  /** Varre conversas resolvidas recentes de um tenant e garante o resumo de cada. */
  async ingestResolvedConversations(
    tenantId: string,
    opts: { since?: Date; max?: number } = {},
  ): Promise<IngestResult> {
    if (!isAiMemoryEnabled()) return { scanned: 0, ingested: 0 };
    const lookbackHours = this.envNumber('MEMORY_INGEST_LOOKBACK_HOURS', 25);
    const since = opts.since ?? new Date(Date.now() - lookbackHours * 60 * 60 * 1000);
    const max = opts.max ?? this.envNumber('MEMORY_INGEST_MAX_PER_TENANT', 200);

    const conversations = await this.prisma.withTenant(tenantId, (tx) =>
      tx.conversation.findMany({
        where: { tenantId, status: ConversationStatus.RESOLVED, updatedAt: { gte: since } },
        orderBy: { updatedAt: 'desc' },
        take: max,
        select: { id: true },
      }),
    );

    let ingested = 0;
    for (const conv of conversations) {
      try {
        const result = await this.summarizeConversation(tenantId, conv.id);
        if (result.ingested) ingested += 1;
      } catch (err) {
        // Uma conversa problemática não derruba a varredura das demais.
        this.logger.warn(
          `Falha ao resumir conversa ${conv.id} (tenant ${tenantId}): ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }
    return { scanned: conversations.length, ingested };
  }

  /** Varredura multi-tenant chamada pelo cron. */
  async ingestAllTenants(opts: { since?: Date; max?: number } = {}): Promise<TenantIngestResult> {
    if (!isAiMemoryEnabled()) return { tenants: 0, scanned: 0, ingested: 0 };
    const tenants = await this.prisma.tenant.findMany({ select: { id: true } });
    let scanned = 0;
    let ingested = 0;
    for (const tenant of tenants) {
      const result = await this.ingestResolvedConversations(tenant.id, opts);
      scanned += result.scanned;
      ingested += result.ingested;
    }
    return { tenants: tenants.length, scanned, ingested };
  }
}

function fmt(date: Date): string {
  return date.toISOString().slice(0, 16).replace('T', ' ');
}

function excerpt(body: string | null | undefined): string {
  const text = redactSecrets((body ?? '').replace(/\s+/g, ' ').trim());
  if (!text) return '[sem texto]';
  return text.length > EXCERPT_MAX ? `${text.slice(0, EXCERPT_MAX)}…` : text;
}
