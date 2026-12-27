import { Injectable, Logger, OnModuleInit, OnModuleDestroy, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as amqp from 'amqplib';
import { createHash } from 'node:crypto';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { generateCorrelationId, generateIdempotencyKey } from '../common/utils';
import { WebhookSubscriptionsService } from '../webhook-subscriptions/webhook-subscriptions.service';
import { runWithTenant } from '../tenancy/tenant-context';

interface DomainEventEnvelope {
  eventId: string;
  eventType: string;
  tenantId: string;
  correlationId: string;
  idempotencyKey: string;
  timestamp: string;
  payload: Record<string, unknown>;
}

export interface PublishOptions {
  /**
   * Identidade do fato fornecida pelo chamador (ex.: `lead.updated:<id>:v7`).
   * Manda sobre a derivação automática; retry com a mesma chave deduplica.
   */
  idempotencyKey?: string;
}

export interface PublishResult {
  eventId: string;
  duplicate: boolean;
}

/**
 * Spec 061 fatia 0 — fatos únicos por construção: o event_id deriva
 * deterministicamente de tenant + tipo + identidade do fato no payload,
 * então retry do chamador cai no unique(tenant, idempotencyKey) do outbox
 * em vez de criar linha/webhook novos.
 *
 * Eventos repetíveis sem versão do fato (lead.updated,
 * opportunity.stage.changed, conversation.resolved, invoice.reopened,
 * invoice.charge_generated, invoice.receivable_alert, ai.assist.requested)
 * NÃO derivam: payload idêntico pode ser fato novo legítimo (ex.: estágio
 * A->B, B->A, A->B). Eles seguem com chave aleatória até ganharem versão
 * do fato na fatia 1/2, ou o chamador passar `options.idempotencyKey`.
 */
const DETERMINISTIC_FACT_FIELDS: Record<string, string[]> = {
  'lead.created': ['leadId'],
  'lead.qualified': ['leadId'],
  'lead.converted': ['leadId'],
  'lead.deleted': ['leadId'],
  'opportunity.created': ['opportunityId'],
  'opportunity.won': ['opportunityId'],
  'opportunity.lost': ['opportunityId'],
  'opportunity.deleted': ['opportunityId'],
  'opportunity.sla.breached': ['opportunityId', 'stageEnteredAt'],
  'conversation.created': ['conversationId'],
  'conversation.message.received': ['messageId'],
  'invoice.created': ['invoiceId'],
  'invoice.approved': ['invoiceId'],
  'ai.suggestion.created': ['suggestionId'],
  'ai.agent.run.created': ['runId'],
  'ai.agent.run.decided': ['runId', 'decision'],
};

export function deriveDeterministicEventId(
  tenantId: string,
  eventType: string,
  payload: Record<string, unknown>,
): string | null {
  const fields = DETERMINISTIC_FACT_FIELDS[eventType];
  if (!fields) return null;
  const parts: string[] = [];
  for (const field of fields) {
    const value = payload[field];
    if (value === undefined || value === null || value === '') return null;
    parts.push(String(value));
  }
  const hash = createHash('sha256')
    .update(`${tenantId}:${eventType}:${parts.join(':')}`)
    .digest('hex');
  return `${eventType}:${hash}`;
}

function isUniqueViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === 'P2002';
}

@Injectable()
export class EventsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(EventsService.name);
  private connection: amqp.ChannelModel | null = null;
  private channel: amqp.Channel | null = null;
  private flushTimer: ReturnType<typeof setInterval> | null = null;
  private readonly exchange: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    @Optional() private readonly webhooks?: WebhookSubscriptionsService,
  ) {
    this.exchange = this.config.get<string>('RABBITMQ_EXCHANGE', 'crm.events');
  }

  async onModuleInit(): Promise<void> {
    try {
      await this.connect();
      this.flushTimer = setInterval(() => {
        void this.flushOutbox();
      }, 10_000);
    } catch (err) {
      this.logger.warn('RabbitMQ unavailable — outbox will queue locally', err);
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (this.flushTimer) {
      clearInterval(this.flushTimer);
    }
    await this.channel?.close().catch(() => undefined);
    await this.connection?.close().catch(() => undefined);
  }

  private async connect(): Promise<void> {
    const url = this.config.get<string>('RABBITMQ_URL');
    if (!url) {
      return;
    }
    this.connection = await amqp.connect(url);
    this.channel = await this.connection.createChannel();
    await this.channel.assertExchange(this.exchange, 'topic', { durable: true });
    this.logger.log(`Connected to RabbitMQ exchange: ${this.exchange}`);
  }

  async publish(
    tenantId: string,
    eventType: string,
    payload: Record<string, unknown>,
    options: PublishOptions = {},
  ): Promise<PublishResult> {
    const correlationId = generateCorrelationId();
    const idempotencyKey =
      options.idempotencyKey ??
      deriveDeterministicEventId(tenantId, eventType, payload) ??
      generateIdempotencyKey(eventType);
    const eventId = idempotencyKey;

    let duplicate = false;
    try {
      await this.prisma.outboxEvent.create({
        data: {
          tenantId,
          eventType,
          correlationId,
          idempotencyKey,
          payload: payload as Prisma.InputJsonValue,
        },
      });
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      // Mesmo fato já registrado: retry do chamador não duplica linha
      // nem webhook. O flush abaixo ainda entrega se estiver pendente.
      duplicate = true;
    }

    await this.flushOutbox();

    if (this.webhooks && !duplicate) {
      const envelope: DomainEventEnvelope = {
        eventId,
        eventType,
        tenantId,
        correlationId,
        idempotencyKey,
        timestamp: new Date().toISOString(),
        payload,
      };
      void this.webhooks
        .dispatch(tenantId, eventType, envelope as unknown as Record<string, unknown>)
        .catch((err) => {
          this.logger.warn(
            `Outbound webhook dispatch failed: ${err instanceof Error ? err.message : String(err)}`,
          );
        });
    }

    return { eventId, duplicate };
  }

  async flushOutbox(): Promise<void> {
    if (!this.channel) {
      return;
    }

    const tenants = await this.prisma.tenant.findMany({ select: { id: true } });

    for (const tenant of tenants) {
      await runWithTenant(tenant.id, async () => {
        const pending = await this.prisma.outboxEvent.findMany({
          where: { publishedAt: null, tenantId: tenant.id },
          take: 50,
          orderBy: { createdAt: 'asc' },
        });

        for (const event of pending) {
          // Claim atômico antes de publicar: UPDATE condicional
          // (publishedAt IS NULL) — dois flushers simultâneos, só o
          // vencedor publica; o perdedor vê count=0 e pula a linha.
          const claimedAt = new Date();
          const claim = await this.prisma.outboxEvent.updateMany({
            where: { id: event.id, publishedAt: null },
            data: { publishedAt: claimedAt },
          });
          if (claim.count === 0) {
            continue;
          }

          const envelope: DomainEventEnvelope = {
            eventId: event.idempotencyKey,
            eventType: event.eventType,
            tenantId: event.tenantId,
            correlationId: event.correlationId,
            idempotencyKey: event.idempotencyKey,
            timestamp: event.createdAt.toISOString(),
            payload: event.payload as Record<string, unknown>,
          };

          try {
            this.channel!.publish(
              this.exchange,
              event.eventType,
              Buffer.from(JSON.stringify(envelope)),
              {
                persistent: true,
                contentType: 'application/json',
                messageId: event.idempotencyKey,
              },
            );
          } catch (err) {
            this.logger.error(`Failed to publish event ${event.id}`, err);
            // Devolve para pendente só se o claim ainda é nosso.
            await this.prisma.outboxEvent
              .updateMany({
                where: { id: event.id, publishedAt: claimedAt },
                data: { publishedAt: null },
              })
              .catch(() => undefined);
          }
        }
      });
    }
  }
}
