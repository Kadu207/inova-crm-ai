import { createHmac, randomUUID } from 'node:crypto';
import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { WebhookSubscription } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { assertSafeOutboundUrl } from '../common/security/outbound-url';

/** Spec 049: destino lento não segura o dispatch. */
export const WEBHOOK_DISPATCH_TIMEOUT_MS = 5_000;
/** Lease do claim de entrega (spec 061 fatia 2a). */
export const WEBHOOK_DELIVERY_LEASE_MS = 30_000;

function isUniqueViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === 'P2002';
}
import {
  CreateWebhookSubscriptionDto,
  UpdateWebhookSubscriptionDto,
} from './dto/webhook-subscription.dto';

/** API response: never expose outbound HMAC secret in clear text. */
export type WebhookSubscriptionSafe = Omit<WebhookSubscription, 'secret'> & {
  secretMasked: string | null;
};

export function toSafeWebhookSubscription(row: WebhookSubscription): WebhookSubscriptionSafe {
  const { secret, ...rest } = row;
  return {
    ...rest,
    secretMasked: secret ? '********' : null,
  };
}

@Injectable()
export class WebhookSubscriptionsService {
  private readonly logger = new Logger(WebhookSubscriptionsService.name);

  constructor(private readonly prisma: PrismaService) {}

  async findAll(tenantId: string): Promise<WebhookSubscriptionSafe[]> {
    const rows = await this.prisma.webhookSubscription.findMany({
      where: { tenantId },
      orderBy: { createdAt: 'desc' },
    });
    return rows.map(toSafeWebhookSubscription);
  }

  async findOne(tenantId: string, id: string): Promise<WebhookSubscriptionSafe> {
    const row = await this.prisma.webhookSubscription.findFirst({ where: { id, tenantId } });
    if (!row) throw new NotFoundException(`WebhookSubscription ${id} not found`);
    return toSafeWebhookSubscription(row);
  }

  async create(
    tenantId: string,
    dto: CreateWebhookSubscriptionDto,
  ): Promise<WebhookSubscriptionSafe> {
    await assertSafeOutboundUrl(dto.url);
    const row = await this.prisma.webhookSubscription.create({
      data: {
        tenantId,
        url: dto.url,
        secret: dto.secret,
        eventTypes: dto.eventTypes,
        active: dto.active ?? true,
      },
    });
    return toSafeWebhookSubscription(row);
  }

  async update(
    tenantId: string,
    id: string,
    dto: UpdateWebhookSubscriptionDto,
  ): Promise<WebhookSubscriptionSafe> {
    if (dto.url) await assertSafeOutboundUrl(dto.url);
    await this.requireRow(tenantId, id);
    const result = await this.prisma.webhookSubscription.updateMany({
      where: { id, tenantId },
      data: {
        url: dto.url,
        secret: dto.secret,
        eventTypes: dto.eventTypes,
        active: dto.active,
      },
    });
    if (result.count === 0) throw new NotFoundException(`WebhookSubscription ${id} not found`);
    return this.findOne(tenantId, id);
  }

  async remove(tenantId: string, id: string): Promise<void> {
    await this.requireRow(tenantId, id);
    await this.prisma.webhookSubscription.deleteMany({ where: { id, tenantId } });
  }

  private async requireRow(tenantId: string, id: string): Promise<WebhookSubscription> {
    const row = await this.prisma.webhookSubscription.findFirst({ where: { id, tenantId } });
    if (!row) throw new NotFoundException(`WebhookSubscription ${id} not found`);
    return row;
  }

  /**
   * Deliver domain event to active subscriptions matching eventType
   * (HMAC X-Inova-Signature).
   *
   * Spec 061 fatia 2a — ledger por assinatura + event_id estável:
   * entrega já `sent` nunca reenvia (replay da idempotência não duplica
   * no receptor); `failed`/`unknown` reenviam o MESMO event_id para o
   * receptor deduplicar; timeout/erro de rede ambíguo = `unknown`.
   * Envelope sem event_id segue sem ledger (compat, documentado).
   */
  async dispatch(
    tenantId: string,
    eventType: string,
    envelope: Record<string, unknown>,
  ): Promise<{ delivered: number; skipped: number }> {
    const subs = await this.prisma.webhookSubscription.findMany({
      where: {
        tenantId,
        active: true,
        eventTypes: { has: eventType },
      },
    });

    let delivered = 0;
    let skipped = 0;
    const body = JSON.stringify(envelope);
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const eventId = String(envelope.eventId ?? envelope.idempotencyKey ?? '');

    for (const sub of subs) {
      let claim: { id: string; claimToken: string } | null = null;
      if (eventId) {
        try {
          claim = await this.claimDelivery(tenantId, sub.id, eventId, eventType);
        } catch (err) {
          // Sem ledger não envia (fail-closed) e não derruba as demais
          // assinaturas; o replay com o mesmo event_id tenta de novo.
          this.logger.warn(
            `Webhook ${sub.id} ledger claim failed: ${err instanceof Error ? err.message : String(err)}`,
          );
          skipped += 1;
          continue;
        }
      }
      if (eventId && !claim) {
        skipped += 1;
        continue;
      }

      let phase: 'validate' | 'fetch' = 'validate';
      try {
        // Revalida no disparo: assinatura legada ou DNS que mudou para
        // dentro não dispara (spec 049, anti-SSRF).
        await assertSafeOutboundUrl(sub.url);
        const payload = `v1:${timestamp}:${body}`;
        const digest = createHmac('sha256', sub.secret).update(payload).digest('hex');
        phase = 'fetch';
        const res = await fetch(sub.url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Inova-Signature': `sha256=${digest}`,
            'X-Inova-Timestamp': timestamp,
            ...(eventId ? { 'X-Inova-Event-Id': eventId } : {}),
          },
          body,
          redirect: 'error',
          signal: AbortSignal.timeout(WEBHOOK_DISPATCH_TIMEOUT_MS),
        });
        if (res.ok) {
          delivered += 1;
          await this.finishDelivery(claim, {
            state: 'sent',
            sentAt: new Date(),
            lastStatus: res.status,
            lastError: null,
          });
        } else {
          this.logger.warn(`Webhook ${sub.id} failed status=${res.status} eventType=${eventType}`);
          await this.finishDelivery(claim, {
            state: 'failed',
            lastStatus: res.status,
            lastError: `HTTP ${res.status}`,
          });
        }
      } catch (err) {
        this.logger.warn(
          `Webhook ${sub.id} error: ${err instanceof Error ? err.message : String(err)}`,
        );
        await this.finishDelivery(claim, {
          // SSRF/validação é determinístico (failed); rede/timeout é
          // ambíguo — o receptor pode ter recebido (unknown).
          state: phase === 'validate' ? 'failed' : 'unknown',
          lastError: err instanceof Error ? err.message.slice(0, 500) : String(err).slice(0, 500),
        });
      }
    }

    return { delivered, skipped };
  }

  private async claimDelivery(
    tenantId: string,
    subscriptionId: string,
    eventId: string,
    eventType: string,
  ): Promise<{ id: string; claimToken: string } | null> {
    const claimToken = randomUUID();
    const claimExpiresAt = new Date(Date.now() + WEBHOOK_DELIVERY_LEASE_MS);
    try {
      const row = await this.prisma.webhookDelivery.create({
        data: {
          tenantId,
          subscriptionId,
          eventId,
          eventType,
          state: 'pending',
          claimToken,
          claimExpiresAt,
        },
      });
      return { id: row.id, claimToken };
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
    }

    const existing = await this.prisma.webhookDelivery.findFirst({
      where: { tenantId, subscriptionId, eventId },
    });
    if (!existing || existing.state === 'sent') return null;
    const now = new Date();
    if (
      existing.state === 'pending' &&
      existing.claimExpiresAt &&
      existing.claimExpiresAt.getTime() > now.getTime()
    ) {
      return null;
    }
    const takeover = await this.prisma.webhookDelivery.updateMany({
      where: {
        id: existing.id,
        OR: [
          { state: { in: ['failed', 'unknown'] } },
          { claimExpiresAt: null },
          { claimExpiresAt: { lt: now } },
        ],
      },
      data: {
        state: 'pending',
        claimToken,
        claimExpiresAt,
        attempts: { increment: 1 },
      },
    });
    if (takeover.count === 0) return null;
    return { id: existing.id, claimToken };
  }

  private async finishDelivery(
    claim: { id: string; claimToken: string } | null,
    data: {
      state: string;
      sentAt?: Date;
      lastStatus?: number;
      lastError: string | null;
    },
  ): Promise<void> {
    if (!claim) return;
    // Fencing: zumbi não sobrescreve o estado de quem assumiu o claim.
    await this.prisma.webhookDelivery
      .updateMany({
        where: { id: claim.id, claimToken: claim.claimToken, state: 'pending' },
        data: { ...data, claimToken: null, claimExpiresAt: null },
      })
      .catch((err) => {
        this.logger.warn(
          `Webhook delivery ledger update failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      });
  }
}
