import { Injectable, UnauthorizedException, BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuditAction, LeadSource } from '../generated/prisma/client';
import { verifyHmacSignature } from '../common/utils';
import { AuditService } from '../audit/audit.service';
import { LeadsService } from '../leads/leads.service';
import { ConversationsService } from '../conversations/conversations.service';
import { TenantConfigService } from '../config/config.service';

const CHATWOOT_CONFIG_KEY = 'chatwootWebhookSecret';
const N8N_CONFIG_KEY = 'n8nWebhookSecret';

/** Spec 049 — anti-replay: janela do timestamp e memória de assinaturas vistas. */
export const WEBHOOK_TIMESTAMP_TOLERANCE_SECONDS = 300;
const REPLAY_CACHE_TTL_MS = 10 * 60 * 1000;

@Injectable()
export class WebhooksService {
  /**
   * Assinaturas com timestamp já aceitas (chave = tenant+origem+assinatura).
   * Em memória: a API roda em instância única; se escalar, mover p/ Redis/DB.
   */
  private readonly seenSignatures = new Map<string, number>();

  constructor(
    private readonly config: ConfigService,
    private readonly tenantConfig: TenantConfigService,
    private readonly audit: AuditService,
    private readonly leads: LeadsService,
    private readonly conversations: ConversationsService,
  ) {}

  async handleChatwoot(
    rawBody: string,
    signature: string | undefined,
    tenantId: string,
    payload: ChatwootWebhookPayload,
    timestamp?: string,
  ): Promise<{ received: boolean }> {
    const secret = await this.resolveWebhookSecret(
      tenantId,
      CHATWOOT_CONFIG_KEY,
      'CHATWOOT_WEBHOOK_SECRET',
    );
    this.assertSignature('chatwoot', tenantId, rawBody, signature, secret, timestamp);

    await this.audit.log({
      tenantId,
      action: AuditAction.WEBHOOK,
      entityType: 'chatwoot',
      metadata: { event: payload.event },
    });

    if (payload.event === 'conversation_created' && payload.conversation) {
      await this.conversations.create(tenantId, {
        chatwootId: payload.conversation.id,
        channel: payload.conversation.channel,
      });
    }

    if (payload.event === 'message_created' && payload.content) {
      await this.leads.create(tenantId, {
        title: `Lead from Chatwoot: ${payload.content.slice(0, 80)}`,
        source: LeadSource.CHATWOOT,
      });
    }

    return { received: true };
  }

  async handleN8n(
    rawBody: string,
    signature: string | undefined,
    tenantId: string,
    payload: N8nWebhookPayload,
    timestamp?: string,
  ): Promise<{ received: boolean }> {
    const secret = await this.resolveWebhookSecret(tenantId, N8N_CONFIG_KEY, 'N8N_WEBHOOK_SECRET');
    this.assertSignature('n8n', tenantId, rawBody, signature, secret, timestamp);

    if (!payload.workflowId) {
      throw new BadRequestException('workflowId required');
    }

    await this.audit.log({
      tenantId,
      action: AuditAction.WEBHOOK,
      entityType: 'n8n',
      metadata: { workflowId: payload.workflowId, status: payload.status },
    });

    return { received: true };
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
  content?: string;
  conversation?: { id: number; channel?: string };
}

export interface N8nWebhookPayload {
  workflowId: string;
  status?: string;
  data?: Record<string, unknown>;
}
