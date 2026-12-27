import {
  Injectable,
  UnauthorizedException,
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, randomUUID } from 'node:crypto';
import { AuditAction, LeadSource } from '../generated/prisma/client';
import { verifyHmacSignature } from '../common/utils';
import { AuditService } from '../audit/audit.service';
import { LeadsService } from '../leads/leads.service';
import { ConversationsService } from '../conversations/conversations.service';
import { TenantConfigService } from '../config/config.service';
import { PrismaService } from '../prisma/prisma.service';
import { runWithTenant } from '../tenancy/tenant-context';

const CHATWOOT_CONFIG_KEY = 'chatwootWebhookSecret';
const N8N_CONFIG_KEY = 'n8nWebhookSecret';

/** Spec 049 — anti-replay: janela do timestamp e memória de assinaturas vistas. */
export const WEBHOOK_TIMESTAMP_TOLERANCE_SECONDS = 300;
const REPLAY_CACHE_TTL_MS = 10 * 60 * 1000;

/** Lease do claim de entrada: handler é curto; crash libera por expiração. */
export const WEBHOOK_INBOUND_LEASE_MS = 120_000;

export interface WebhookReceiveResult {
  received: boolean;
  duplicate?: boolean;
}

function isUniqueViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === 'P2002';
}

/**
 * Identidade do fato Chatwoot (spec 061 fatia 2a). Sem ID do provedor não
 * há dedup segura (conteúdo igual pode ser mensagem nova legítima): o
 * caminho legado segue processando e isso fica documentado na spec.
 */
export function chatwootEventId(payload: ChatwootWebhookPayload): string | null {
  if (payload.event === 'conversation_created' && payload.conversation?.id != null) {
    return `conversation_created:${payload.conversation.id}`;
  }
  if (payload.event === 'message_created' && payload.id != null) {
    return `message_created:${payload.id}`;
  }
  return null;
}

@Injectable()
export class WebhooksService {
  /**
   * Assinaturas com timestamp já aceitas (chave = tenant+origem+assinatura).
   * Em memória: a API roda em instância única; se escalar, mover p/ Redis/DB.
   * Retry legítimo assina timestamp novo e cai no dedup durável (fatia 2a).
   */
  private readonly seenSignatures = new Map<string, number>();

  constructor(
    private readonly config: ConfigService,
    private readonly tenantConfig: TenantConfigService,
    private readonly audit: AuditService,
    private readonly leads: LeadsService,
    private readonly conversations: ConversationsService,
    private readonly prisma: PrismaService,
  ) {}

  async handleChatwoot(
    rawBody: string,
    signature: string | undefined,
    tenantId: string,
    payload: ChatwootWebhookPayload,
    timestamp?: string,
  ): Promise<WebhookReceiveResult> {
    const secret = await this.resolveWebhookSecret(
      tenantId,
      CHATWOOT_CONFIG_KEY,
      'CHATWOOT_WEBHOOK_SECRET',
    );
    this.assertSignature('chatwoot', tenantId, rawBody, signature, secret, timestamp);

    return this.processOnce(tenantId, 'chatwoot', chatwootEventId(payload), async () => {
      await this.audit.log({
        tenantId,
        action: AuditAction.WEBHOOK,
        entityType: 'chatwoot',
        metadata: { event: payload.event },
      });

      if (payload.event === 'conversation_created' && payload.conversation) {
        try {
          await this.conversations.create(tenantId, {
            chatwootId: payload.conversation.id,
            channel: payload.conversation.channel,
          });
        } catch (err) {
          // Fato já existe (unique tenant+chatwootId): replay convergente,
          // não erro 500 para o provedor ficar retentando.
          if (!isUniqueViolation(err)) throw err;
        }
      }

      if (payload.event === 'message_created' && payload.content) {
        await this.leads.create(tenantId, {
          title: `Lead from Chatwoot: ${payload.content.slice(0, 80)}`,
          source: LeadSource.CHATWOOT,
        });
      }
    });
  }

  async handleN8n(
    rawBody: string,
    signature: string | undefined,
    tenantId: string,
    payload: N8nWebhookPayload,
    timestamp?: string,
  ): Promise<WebhookReceiveResult> {
    const secret = await this.resolveWebhookSecret(tenantId, N8N_CONFIG_KEY, 'N8N_WEBHOOK_SECRET');
    this.assertSignature('n8n', tenantId, rawBody, signature, secret, timestamp);

    if (!payload.workflowId) {
      throw new BadRequestException('workflowId required');
    }

    // eventId presente = dedup obrigatória. Ausente segue compatível com
    // os workflows atuais; tornar obrigatório exige atualizar o n8n antes
    // (documentado como restante da fatia 2 na spec 061).
    const rawEventId =
      typeof payload.eventId === 'string' && payload.eventId.trim()
        ? payload.eventId.trim()
        : null;
    // Sem truncar (colisão falsa): ID longo vira hash estável.
    const eventId =
      rawEventId && rawEventId.length > 200
        ? `sha256:${createHash('sha256').update(rawEventId).digest('hex')}`
        : rawEventId;

    return this.processOnce(tenantId, 'n8n', eventId, async () => {
      await this.audit.log({
        tenantId,
        action: AuditAction.WEBHOOK,
        entityType: 'n8n',
        metadata: { workflowId: payload.workflowId, status: payload.status },
      });
    });
  }

  /**
   * Claim + efeito + conclusão. Duplicado completed não reexecuta;
   * processing com lease vigente responde 409 (provedor tenta de novo);
   * lease expirado é assumido com fencing pelo owner_token; falha do
   * handler apaga o claim do dono para o retry reprocessar.
   */
  private async processOnce(
    tenantId: string,
    provider: string,
    eventId: string | null,
    handler: () => Promise<void>,
  ): Promise<WebhookReceiveResult> {
    if (!eventId) {
      await handler();
      return { received: true };
    }

    const claim = await runWithTenant(tenantId, () =>
      this.claimInbound(tenantId, provider, eventId),
    );
    if (claim.duplicate) {
      return { received: true, duplicate: true };
    }

    try {
      await handler();
    } catch (err) {
      await runWithTenant(tenantId, () =>
        this.prisma.webhookInboundEvent.deleteMany({
          where: { id: claim.id, ownerToken: claim.ownerToken, state: 'processing' },
        }),
      ).catch(() => undefined);
      throw err;
    }

    await runWithTenant(tenantId, () =>
      this.prisma.webhookInboundEvent.updateMany({
        where: { id: claim.id, ownerToken: claim.ownerToken, state: 'processing' },
        data: { state: 'completed', completedAt: new Date(), leaseExpiresAt: null },
      }),
    );
    return { received: true };
  }

  private async claimInbound(
    tenantId: string,
    provider: string,
    eventId: string,
  ): Promise<{ id: string; ownerToken: string; duplicate: boolean }> {
    const ownerToken = randomUUID();
    const leaseExpiresAt = new Date(Date.now() + WEBHOOK_INBOUND_LEASE_MS);
    try {
      const row = await this.prisma.webhookInboundEvent.create({
        data: { tenantId, provider, eventId, ownerToken, leaseExpiresAt },
      });
      return { id: row.id, ownerToken, duplicate: false };
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
    }

    const existing = await this.prisma.webhookInboundEvent.findFirst({
      where: { tenantId, provider, eventId },
    });
    if (!existing) {
      // Linha apagada entre o conflito e a leitura (falha do dono):
      // pede retry em vez de processar sem claim.
      throw new ConflictException('Webhook event claim lost; retry');
    }
    if (existing.state === 'completed') {
      return { id: existing.id, ownerToken: existing.ownerToken, duplicate: true };
    }
    const now = new Date();
    if (existing.leaseExpiresAt && existing.leaseExpiresAt.getTime() > now.getTime()) {
      throw new ConflictException('Webhook event already in progress; retry later');
    }
    // Lease expirado (dono morreu): takeover condicional com fencing.
    const takeover = await this.prisma.webhookInboundEvent.updateMany({
      where: {
        id: existing.id,
        state: 'processing',
        ownerToken: existing.ownerToken,
        OR: [{ leaseExpiresAt: null }, { leaseExpiresAt: { lt: now } }],
      },
      data: { ownerToken, leaseExpiresAt, attemptCount: { increment: 1 } },
    });
    if (takeover.count === 0) {
      throw new ConflictException('Webhook event already in progress; retry later');
    }
    return { id: existing.id, ownerToken, duplicate: false };
  }

  /**
   * Com timestamp (`x-*-timestamp`, segundos Unix): assinatura é HMAC de
   * `v1:<timestamp>:<corpo>`, janela de ±300s e repetição recusada.
   * Sem timestamp: formato legado (HMAC do corpo puro), para não quebrar
   * o remetente atual; tornar obrigatório depois que o n8n assinar o novo.
   */
  private assertSignature(
    source: string,
    tenantId: string,
    rawBody: string,
    signature: string | undefined,
    secret: string,
    timestamp?: string,
  ): void {
    if (!timestamp) {
      if (!verifyHmacSignature(rawBody, signature, secret)) {
        throw new UnauthorizedException(`Invalid ${source} webhook signature`);
      }
      return;
    }
    const ts = Number(timestamp);
    const nowSeconds = Math.floor(Date.now() / 1000);
    if (
      !Number.isInteger(ts) ||
      Math.abs(nowSeconds - ts) > WEBHOOK_TIMESTAMP_TOLERANCE_SECONDS ||
      !verifyHmacSignature(`v1:${timestamp}:${rawBody}`, signature, secret)
    ) {
      throw new UnauthorizedException(`Invalid ${source} webhook signature`);
    }
    const replayKey = `${tenantId}:${source}:${signature}`;
    const now = Date.now();
    for (const [key, seenAt] of this.seenSignatures) {
      if (now - seenAt > REPLAY_CACHE_TTL_MS) this.seenSignatures.delete(key);
    }
    if (this.seenSignatures.has(replayKey)) {
      throw new UnauthorizedException(`Replayed ${source} webhook`);
    }
    this.seenSignatures.set(replayKey, now);
  }

  /**
   * Prefer per-tenant secret from TenantConfig; fall back to global env (compat).
   */
  async resolveWebhookSecret(tenantId: string, configKey: string, envKey: string): Promise<string> {
    const row = await this.tenantConfig.get(tenantId, configKey);
    const fromTenant = extractConfigSecret(row?.value);
    if (fromTenant) return fromTenant;
    return this.config.get<string>(envKey, '');
  }
}

/** Accept JSON string or `{ "secret": "..." }`. */
export function extractConfigSecret(value: unknown): string | null {
  if (typeof value === 'string' && value.length > 0) return value;
  if (value && typeof value === 'object' && !Array.isArray(value) && 'secret' in value) {
    const secret = (value as { secret: unknown }).secret;
    if (typeof secret === 'string' && secret.length > 0) return secret;
  }
  return null;
}

export interface ChatwootWebhookPayload {
  event: string;
  /** ID da mensagem no Chatwoot (message_created). */
  id?: number | string;
  content?: string;
  conversation?: { id: number; channel?: string };
}

export interface N8nWebhookPayload {
  workflowId: string;
  /** Identidade da entrega; presente = dedup, ausente = compat legada. */
  eventId?: string;
  status?: string;
  data?: Record<string, unknown>;
}
