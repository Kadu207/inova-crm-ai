import { Injectable, Logger, OnModuleInit, OnModuleDestroy, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as amqp from 'amqplib';
import { createHash, randomUUID } from 'node:crypto';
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
 * Spec 061 fatia 2a — lease do claim do flush. Claim NÃO é publicação:
 * só marca publishedAt depois do publish aceito, com fencing pelo
 * claim_token. Crash entre claim e publish deixa lease expirado e o
 * próximo flush republica (at-least-once; messageId = event_id).
 */
export const OUTBOX_CLAIM_LEASE_MS = 60_000;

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
  // Pagamento é fato único por paymentId (spec 061 fatia 1).
  'invoice.paid': ['invoiceId', 'paymentId'],
  'invoice.partially_paid': ['invoiceId', 'paymentId'],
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
        void this.retryWebhookDeliveries();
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
    await this.channel.assertExchange(this.exchange, 'topic', {
      durable: true,
    });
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

  /**
   * Spec 061 fatia 1: grava a linha do outbox DENTRO da transação de
   * domínio (claim de idempotência + efeito + outbox atômicos).
   * INSERT ... ON CONFLICT DO NOTHING: fato repetido não aborta a
   * transação nem duplica linha. O chamador dispara
   * dispatchAfterCommit depois do commit (flush + webhook).
   */
  async publishInTx(
    tx: Prisma.TransactionClient,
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
    const inserted = await tx.$queryRaw<{ id: string }[]>`
      INSERT INTO outbox_events (
        id, tenant_id, event_type, correlation_id, idempotency_key, payload, created_at
      ) VALUES (
        ${generateCorrelationId()}, ${tenantId}, ${eventType}, ${correlationId},
        ${idempotencyKey}, ${JSON.stringify(payload)}::jsonb, NOW()
      )
      ON CONFLICT (tenant_id, idempotency_key) DO NOTHING
      RETURNING id
    `;
    return { eventId: idempotencyKey, duplicate: inserted.length === 0 };
  }

  /**
   * Pós-commit do publishInTx: flush do outbox (Rabbit) e webhook de
   * saída com event_id estável. Falha aqui não desfaz o domínio: o
   * Rabbit é entregue pelo flush periódico e o webhook HTTP é
   * reenviado no replay da idempotência com o mesmo event_id.
   */
  async dispatchAfterCommit(
    tenantId: string,
    eventType: string,
    payload: Record<string, unknown>,
    result: PublishResult,
  ): Promise<void> {
    await this.flushOutbox().catch((err) => {
      this.logger.warn(
        `Outbox flush after commit failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    });
    if (this.webhooks && !result.duplicate) {
      const envelope: DomainEventEnvelope = {
        eventId: result.eventId,
        eventType,
        tenantId,
        correlationId: generateCorrelationId(),
        idempotencyKey: result.eventId,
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
  }

  /**
   * Spec 061 fatia 2b: sweep periódico do ledger de webhook de saída,
   * independente do RabbitMQ estar conectado.
   */
  async retryWebhookDeliveries(): Promise<void> {
    if (!this.webhooks) return;
    try {
      const tenants = await this.prisma.tenant.findMany({
        select: { id: true },
      });
      for (const tenant of tenants) {
        await runWithTenant(tenant.id, () => this.webhooks!.retryFailedDeliveries(tenant.id)).catch(
          (err) => {
            this.logger.warn(
              `Webhook delivery retry failed: ${err instanceof Error ? err.message : String(err)}`,
            );
          },
        );
      }
    } catch (err) {
      this.logger.warn(
        `Webhook delivery retry sweep failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  async flushOutbox(): Promise<void> {
    if (!this.channel) {
      return;
    }

    const tenants = await this.prisma.tenant.findMany({ select: { id: true } });

    for (const tenant of tenants) {
      await runWithTenant(tenant.id, async () => {
        const now = new Date();
        const pending = await this.prisma.outboxEvent.findMany({
          where: {
            publishedAt: null,
            tenantId: tenant.id,
            OR: [{ claimExpiresAt: null }, { claimExpiresAt: { lt: now } }],
          },
          take: 50,
          orderBy: { createdAt: 'asc' },
        });

        for (const event of pending) {
          // Claim atômico com lease: UPDATE condicional só vence se a
          // linha segue não publicada e sem lease vigente. Dois
          // flushers simultâneos, só o vencedor publica.
          const claimToken = randomUUID();
          const claimNow = new Date();
          const claim = await this.prisma.outboxEvent.updateMany({
            where: {
              id: event.id,
              publishedAt: null,
              OR: [{ claimExpiresAt: null }, { claimExpiresAt: { lt: claimNow } }],
            },
            data: {
              claimToken,
              claimExpiresAt: new Date(claimNow.getTime() + OUTBOX_CLAIM_LEASE_MS),
              attempts: { increment: 1 },
            },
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
            const accepted = this.channel!.publish(
              this.exchange,
              event.eventType,
              Buffer.from(JSON.stringify(envelope)),
              {
                persistent: true,
                contentType: 'application/json',
                messageId: event.idempotencyKey,
              },
            );
            if (accepted === false) {
              // Backpressure: broker não aceitou agora; não é publicado.
              throw new Error('RabbitMQ publish returned false (backpressure)');
            }
            // Fencing: só o dono do claim marca publicado. Zumbi cujo
            // lease venceu e outro assumiu vê count=0 e não sobrescreve.
            await this.prisma.outboxEvent.updateMany({
              where: { id: event.id, publishedAt: null, claimToken },
              data: {
                publishedAt: new Date(),
                claimToken: null,
                claimExpiresAt: null,
              },
            });
          } catch (err) {
            this.logger.error(`Failed to publish event ${event.id}`, err);
            // Libera o claim (só se ainda é nosso) para retry imediato;
            // se o processo morrer antes, o lease expirado recupera.
            await this.prisma.outboxEvent
              .updateMany({
                where: { id: event.id, publishedAt: null, claimToken },
                data: { claimToken: null, claimExpiresAt: null },
              })
              .catch(() => undefined);
          }
        }
      });
    }
  }
}
