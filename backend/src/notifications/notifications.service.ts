import { Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';
import { runWithTenant } from '../tenancy/tenant-context';

/**
 * Spec 061 fatia 2b — ledger de envio de notificação (Telegram hoje;
 * WhatsApp/e-mail reusam o mesmo desenho quando existirem).
 *
 * - Claim ANTES do envio: unique(tenant, channel, dedup_key) com lease e
 *   fencing. Dois chamadores do mesmo fato: um envia, o outro vê duplicate.
 * - `sent` nunca reenvia. `unknown` (timeout/rede ambígua: o Telegram pode
 *   ter entregue) NUNCA reenvia automaticamente — reconciliação é humana,
 *   porque duplicar cobrança/alerta é pior que o registro do unknown.
 * - `failed` (HTTP não-ok ou não configurado: comprovadamente não
 *   entregou) pode ser reenviado pelo sweep `retryPending`, com o mesmo
 *   texto gravado, até o teto de tentativas e a janela de idade.
 * - O texto fica gravado para o retry; é o mesmo conteúdo já presente no
 *   domínio/outbox do tenant e a tabela nasce com RLS. Retenção (fatia
 *   3b): o cron LGPD limpa o texto de entregas terminais antigas
 *   (RETENTION_NOTIFICATION_TEXT_DAYS, padrão 30); sem texto, sem retry.
 */

export type DeliveryOutcome = 'sent' | 'failed' | 'unknown';
export interface SendResult {
  outcome: DeliveryOutcome;
  error?: string;
}
export interface DeliverOnceInput {
  tenantId: string;
  channel?: string;
  kind: string;
  dedupKey: string;
  text: string;
  send: () => Promise<SendResult>;
}
export interface DeliverOnceResult {
  state: string;
  delivered: boolean;
  duplicate: boolean;
}

export const NOTIFICATION_LEASE_MS = 30_000;
export const NOTIFICATION_MAX_ATTEMPTS = 5;
export const NOTIFICATION_RETRY_MAX_AGE_MS = 24 * 60 * 60_000;

function isUniqueViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === 'P2002';
}

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(private readonly prisma: PrismaService) {}

  async deliverOnce(input: DeliverOnceInput): Promise<DeliverOnceResult> {
    const channel = input.channel ?? 'telegram';
    const claim = await runWithTenant(input.tenantId, () =>
      this.claim(input.tenantId, channel, input.kind, input.dedupKey, input.text),
    );
    if (!claim) {
      const existing = await runWithTenant(
        input.tenantId,
        async () =>
          await this.prisma.notificationDelivery.findFirst({
            where: {
              tenantId: input.tenantId,
              channel,
              dedupKey: input.dedupKey,
            },
            select: { state: true },
          }),
      );
      return {
        state: existing?.state ?? 'pending',
        delivered: existing?.state === 'sent',
        duplicate: true,
      };
    }
    const result = await this.safeSend(input.send);
    await this.finish(input.tenantId, claim, result);
    return {
      state: result.outcome,
      delivered: result.outcome === 'sent',
      duplicate: false,
    };
  }

  /**
   * Sweep de retry: só `failed` e `pending` com lease vencido (crash entre
   * claim e envio — o envio pode não ter acontecido; como o claim precede
   * o envio e o lease é curto, pending vencido sem finish é tratado como
   * não entregue apenas se attempts indica que o dono morreu antes do
   * finish; para não duplicar em ambiguidade, pending vencido vira
   * `unknown` em vez de reenviar). `unknown`/`sent` nunca entram.
   */
  async retryPending(
    tenantId: string,
    send: (text: string) => Promise<SendResult>,
    now = new Date(),
  ): Promise<{ retried: number; delivered: number }> {
    const cutoff = new Date(now.getTime() - NOTIFICATION_RETRY_MAX_AGE_MS);
    const rows = await runWithTenant(
      tenantId,
      async () =>
        await this.prisma.notificationDelivery.findMany({
          where: {
            tenantId,
            channel: 'telegram',
            state: { in: ['failed', 'pending'] },
            createdAt: { gte: cutoff },
          },
          orderBy: { createdAt: 'asc' },
          take: 50,
        }),
    );
    let retried = 0;
    let delivered = 0;
    for (const row of rows) {
      if (row.state === 'pending') {
        if (row.leaseExpiresAt && row.leaseExpiresAt.getTime() > now.getTime()) continue;
        // Dono morreu sem concluir: pode ter enviado. Unknown, sem reenvio.
        await runWithTenant(
          tenantId,
          async () =>
            await this.prisma.notificationDelivery.updateMany({
              where: { id: row.id, state: 'pending', claimToken: row.claimToken },
              data: {
                state: 'unknown',
                claimToken: null,
                leaseExpiresAt: null,
                lastError: 'claim expirado sem conclusão (crash entre claim e finish)',
              },
            }),
        );
        continue;
      }
      if (row.attempts >= NOTIFICATION_MAX_ATTEMPTS) continue;
      // Texto expurgado pela retenção (fatia 3b): sem texto não há retry.
      if (!row.text) continue;
      const claim = await runWithTenant(tenantId, () =>
        this.claim(tenantId, row.channel, row.kind, row.dedupKey, row.text),
      );
      if (!claim) continue;
      retried += 1;
      const result = await this.safeSend(() => send(row.text));
      await this.finish(tenantId, claim, result);
      if (result.outcome === 'sent') delivered += 1;
    }
    return { retried, delivered };
  }

  private async safeSend(send: () => Promise<SendResult>): Promise<SendResult> {
    try {
      return await send();
    } catch (err) {
      // Exceção inesperada do remetente é ambígua: unknown, sem reenvio.
      return {
        outcome: 'unknown',
        error: err instanceof Error ? err.message.slice(0, 500) : String(err).slice(0, 500),
      };
    }
  }

  private async claim(
    tenantId: string,
    channel: string,
    kind: string,
    dedupKey: string,
    text: string,
  ): Promise<{ id: string; claimToken: string } | null> {
    const claimToken = randomUUID();
    const leaseExpiresAt = new Date(Date.now() + NOTIFICATION_LEASE_MS);
    try {
      const row = await this.prisma.notificationDelivery.create({
        data: {
          tenantId,
          channel,
          kind,
          dedupKey,
          text,
          state: 'pending',
          attempts: 1,
          claimToken,
          leaseExpiresAt,
        },
      });
      return { id: row.id, claimToken };
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
    }
    const existing = await this.prisma.notificationDelivery.findFirst({
      where: { tenantId, channel, dedupKey },
    });
    if (!existing) return null;
    if (existing.state !== 'failed') return null;
    if (existing.attempts >= NOTIFICATION_MAX_ATTEMPTS) return null;
    const takeover = await this.prisma.notificationDelivery.updateMany({
      where: {
        id: existing.id,
        state: 'failed',
        claimToken: existing.claimToken,
      },
      data: {
        state: 'pending',
        claimToken,
        leaseExpiresAt,
        attempts: { increment: 1 },
        text,
      },
    });
    if (takeover.count === 0) return null;
    return { id: existing.id, claimToken };
  }

  private async finish(
    tenantId: string,
    claim: { id: string; claimToken: string },
    result: SendResult,
  ): Promise<void> {
    await runWithTenant(
      tenantId,
      async () =>
        await this.prisma.notificationDelivery.updateMany({
          where: { id: claim.id, state: 'pending', claimToken: claim.claimToken },
          data: {
            state: result.outcome,
            claimToken: null,
            leaseExpiresAt: null,
            sentAt: result.outcome === 'sent' ? new Date() : null,
            lastError: result.error ? result.error.slice(0, 500) : null,
          },
        }),
    ).catch((err) => {
      this.logger.warn(
        `Notification ledger finish failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    });
  }
}
