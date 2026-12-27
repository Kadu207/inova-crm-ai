import { createHmac } from 'node:crypto';
import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { WebhookSubscription } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { assertSafeOutboundUrl } from '../common/security/outbound-url';

/** Spec 049: destino lento não segura o dispatch. */
export const WEBHOOK_DISPATCH_TIMEOUT_MS = 5_000;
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
   * Deliver domain event to active subscriptions matching eventType (HMAC X-Inova-Signature).
   */
  async dispatch(
    tenantId: string,
    eventType: string,
    envelope: Record<string, unknown>,
  ): Promise<{ delivered: number }> {
    const subs = await this.prisma.webhookSubscription.findMany({
      where: {
        tenantId,
        active: true,
        eventTypes: { has: eventType },
      },
    });

    let delivered = 0;
    const body = JSON.stringify(envelope);
    const timestamp = Math.floor(Date.now() / 1000).toString();

    for (const sub of subs) {
      try {
        // Revalida no disparo: assinatura legada ou DNS que mudou para
        // dentro não dispara (spec 049, anti-SSRF).
        await assertSafeOutboundUrl(sub.url);
        const payload = `v1:${timestamp}:${body}`;
        const digest = createHmac('sha256', sub.secret).update(payload).digest('hex');
        // Spec 061 fatia 0: event_id estável (mesmo em retry) para o
        // receptor deduplicar; envelope antigo sem eventId usa a chave.
        const eventId = String(envelope.eventId ?? envelope.idempotencyKey ?? '');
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
        } else {
          this.logger.warn(`Webhook ${sub.id} failed status=${res.status} eventType=${eventType}`);
        }
      } catch (err) {
        this.logger.warn(
          `Webhook ${sub.id} error: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    return { delivered };
  }
}
