import {
  Injectable,
  NotFoundException,
  BadRequestException,
  GoneException,
  Optional,
} from '@nestjs/common';
import {
  Invoice,
  InvoiceStatus,
  PaymentMethod,
  PaymentStatus,
  Prisma,
  UserRole,
} from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { EventsService, PublishResult } from '../events/events.service';
import {
  assertCurrentActorRole,
  IdempotencyService,
  IdempotentResult,
} from '../idempotency/idempotency.service';
import { CreateInvoiceDto, RegisterPaymentDto, UpdateInvoiceDto } from './dto/invoice.dto';
import { FinanceTelegramNotifier } from './finance-telegram-notifier';
import { NotificationsService } from '../notifications/notifications.service';
import { Cron } from '@nestjs/schedule';
import { createHash } from 'node:crypto';
import { runWithTenant } from '../tenancy/tenant-context';

export type PaymentState = 'QUITADO' | 'PARCIAL' | 'ABERTO' | 'VENCIDO' | 'RASCUNHO' | 'CANCELADO';

/** Ator + chave da tentativa (spec 061 fatia 1). */
export interface FinanceAttempt {
  actorId?: string;
  idempotencyKey?: string;
}

type InvoiceWithPayments = Invoice & {
  payments: { id: string; amount: Prisma.Decimal; status: PaymentStatus }[];
};
import { assertNever } from '../common/utils';

@Injectable()
export class FinanceService {
  private readonly idempotency: IdempotencyService;
  private readonly notifications: NotificationsService;

  constructor(
    private readonly prisma: PrismaService,
    private readonly events: EventsService,
    @Optional() private readonly notifier?: FinanceTelegramNotifier,
    @Optional() idempotency?: IdempotencyService,
    @Optional() notifications?: NotificationsService,
  ) {
    this.idempotency = idempotency ?? new IdempotencyService(prisma);
    this.notifications = notifications ?? new NotificationsService(prisma);
  }

  async findAll(tenantId: string) {
    const rows = await this.prisma.invoice.findMany({
      where: { tenantId },
      orderBy: { createdAt: 'desc' },
      include: { payments: { orderBy: { createdAt: 'desc' } } },
    });
    return rows.map((r) => this.enrich(r));
  }

  async findOne(tenantId: string, id: string) {
    const invoice = await this.prisma.invoice.findFirst({
      where: { id, tenantId },
      include: { payments: { orderBy: { createdAt: 'desc' } } },
    });
    if (!invoice) {
      throw new NotFoundException(`Invoice ${id} not found`);
    }
    return this.enrich(invoice);
  }

  async create(
    tenantId: string,
    dto: CreateInvoiceDto,
    attempt: FinanceAttempt = {},
  ): Promise<Invoice> {
    return (await this.createIdempotent(tenantId, dto, attempt)).result;
  }

  /** Spec 061 fatia 3 (classe C): claim + fatura + outbox atômicos. */
  async createIdempotent(
    tenantId: string,
    dto: CreateInvoiceDto,
    attempt: FinanceAttempt = {},
  ): Promise<IdempotentResult<Invoice>> {
    const pending: { payload: Record<string, unknown>; eventId: string }[] = [];
    const outcome = await this.idempotency.executeCreate<Invoice>({
      tenantId,
      attempt,
      operationId: 'finance.invoice.create',
      resourceType: 'invoice',
      fingerprintPayload: { dto },
      replayRoles: [UserRole.ADMIN, UserRole.MANAGER],
      create: async (tx) => {
        if (dto.contractId) {
          const contract = await tx.contract.findFirst({
            where: { id: dto.contractId, tenantId },
            select: { id: true },
          });
          if (!contract) throw new NotFoundException(`Contract ${dto.contractId} not found`);
        }
        if (dto.companyId) {
          const company = await tx.company.findFirst({
            where: { id: dto.companyId, tenantId },
            select: { id: true },
          });
          if (!company) throw new NotFoundException(`Company ${dto.companyId} not found`);
        }
        const invoice = await tx.invoice.create({
          data: {
            tenantId,
            number: dto.number,
            clientName: dto.clientName,
            location: dto.location,
            description: dto.description,
            amount: new Prisma.Decimal(dto.amount),
            status: dto.status ?? InvoiceStatus.DRAFT,
            contractId: dto.contractId,
            companyId: dto.companyId,
            dueDate: dto.dueDate ? new Date(dto.dueDate) : undefined,
          },
        });
        const payload = {
          invoiceId: invoice.id,
          number: invoice.number,
          amount: invoice.amount.toString(),
        };
        const result = await this.events.publishInTx(tx, tenantId, 'invoice.created', payload);
        pending.push({ payload, eventId: result.eventId });
        return invoice;
      },
      reload: (tx, id) => tx.invoice.findFirst({ where: { id, tenantId } }),
      snapshot: () =>
        pending.length ? { events: pending.map((e) => ({ type: 'invoice.created', ...e })) } : null,
    });
    await this.dispatchPending(
      tenantId,
      pending.map((e) => ({
        type: 'invoice.created',
        payload: e.payload,
        result: { eventId: e.eventId, duplicate: false },
      })),
      outcome,
    );
    return outcome;
  }

  async update(tenantId: string, id: string, dto: UpdateInvoiceDto): Promise<Invoice> {
    await this.findOne(tenantId, id);
    const result = await this.prisma.invoice.updateMany({
      where: { id, tenantId },
      data: {
        status: dto.status,
        amount: dto.amount !== undefined ? new Prisma.Decimal(dto.amount) : undefined,
        dueDate: dto.dueDate ? new Date(dto.dueDate) : undefined,
      },
    });
    if (result.count === 0) throw new NotFoundException(`Invoice ${id} not found`);
    return this.findOne(tenantId, id);
  }

  async approve(tenantId: string, id: string): Promise<Invoice> {
    const invoice = await this.findOne(tenantId, id);
    if (
      invoice.status !== InvoiceStatus.DRAFT &&
      invoice.status !== InvoiceStatus.PENDING_APPROVAL
    ) {
      throw new BadRequestException('Invoice cannot be approved in current status');
    }

    // Spec 061 fatia 3 (classe B): aprovação reivindicada por update
    // condicional; corrida/repetição não republica invoice.approved.
    const result = await this.prisma.invoice.updateMany({
      where: {
        id,
        tenantId,
        status: { in: [InvoiceStatus.DRAFT, InvoiceStatus.PENDING_APPROVAL] },
      },
      data: { status: InvoiceStatus.APPROVED },
    });
    if (result.count === 0) {
      throw new BadRequestException('Invoice cannot be approved in current status');
    }
    const updated = await this.findOne(tenantId, id);

    await this.events.publish(tenantId, 'invoice.approved', {
      invoiceId: updated.id,
    });

    return updated;
  }

  async markPaid(
    tenantId: string,
    id: string,
    dto: Partial<RegisterPaymentDto> = {},
    attempt: FinanceAttempt = {},
  ) {
    return (await this.markPaidIdempotent(tenantId, id, dto, attempt)).result;
  }

  /**
   * Quitar (spec 061 fatia 1): lock da fatura + saldo lido sob lock +
   * pagamento + outbox na mesma transação. Retry com a mesma chave
   * replaya; corrida sem chave serializa no lock e a segunda vê saldo 0.
   */
  async markPaidIdempotent(
    tenantId: string,
    id: string,
    dto: Partial<RegisterPaymentDto> = {},
    attempt: FinanceAttempt = {},
  ): Promise<IdempotentResult<ReturnType<FinanceService['enrich']>>> {
    const pending: {
      type: string;
      payload: Record<string, unknown>;
      result: PublishResult;
    }[] = [];
    const outcome = await this.idempotency.execute({
      tenantId,
      actorType: 'user',
      actorId: attempt.actorId,
      operationId: 'finance.invoice.pay',
      key: attempt.idempotencyKey,
      fingerprintPayload: { invoiceId: id, dto },
      execute: async (tx) => {
        const invoice = await this.lockInvoice(tx, tenantId, id);
        const balance = new Prisma.Decimal(this.enrich(invoice).balance);
        if (balance.lte(0)) throw new BadRequestException('Recebimento já quitado');
        const registered = await this.registerPaymentInTx(tx, tenantId, invoice, {
          ...dto,
          amount: balance.toNumber(),
        });
        pending.push(registered.event);
        return {
          result: registered.updated,
          status: 201,
          resourceType: 'invoice',
          resourceId: id,
          snapshot: {
            paymentId: registered.paymentId,
            events: [this.snapshotEvent(registered.event)],
          },
        };
      },
      authorizeReplay: async (tx) => {
        if (attempt.actorId) {
          await assertCurrentActorRole(tx, tenantId, attempt.actorId, [UserRole.ADMIN]);
        }
      },
      replay: async (tx) => this.replayInvoice(tx, tenantId, id),
    });
    await this.dispatchPending(tenantId, pending, outcome);
    return outcome;
  }

  async registerPayment(
    tenantId: string,
    id: string,
    dto: RegisterPaymentDto,
    attempt: FinanceAttempt = {},
  ) {
    return (await this.registerPaymentIdempotent(tenantId, id, dto, attempt)).result;
  }

  /**
   * Pagamento parcial/total (spec 061 fatia 1): transacional com lock da
   * fatura — repetição com a mesma chave = um pagamento; pagamentos
   * concorrentes (chaves distintas ou sem chave) nunca excedem o saldo.
   */
  async registerPaymentIdempotent(
    tenantId: string,
    id: string,
    dto: RegisterPaymentDto,
    attempt: FinanceAttempt = {},
  ): Promise<IdempotentResult<ReturnType<FinanceService['enrich']>>> {
    const pending: {
      type: string;
      payload: Record<string, unknown>;
      result: PublishResult;
    }[] = [];
    const outcome = await this.idempotency.execute({
      tenantId,
      actorType: 'user',
      actorId: attempt.actorId,
      operationId: 'finance.invoice.register-payment',
      key: attempt.idempotencyKey,
      fingerprintPayload: { invoiceId: id, dto },
      execute: async (tx) => {
        const invoice = await this.lockInvoice(tx, tenantId, id);
        const registered = await this.registerPaymentInTx(tx, tenantId, invoice, dto);
        pending.push(registered.event);
        return {
          result: registered.updated,
          status: 201,
          resourceType: 'invoice',
          resourceId: id,
          snapshot: {
            paymentId: registered.paymentId,
            events: [this.snapshotEvent(registered.event)],
          },
        };
      },
      authorizeReplay: async (tx) => {
        if (attempt.actorId) {
          await assertCurrentActorRole(tx, tenantId, attempt.actorId, [UserRole.ADMIN]);
        }
      },
      replay: async (tx) => this.replayInvoice(tx, tenantId, id),
    });
    await this.dispatchPending(tenantId, pending, outcome);
    return outcome;
  }

  async reopen(tenantId: string, id: string, attempt: FinanceAttempt = {}) {
    return (await this.reopenIdempotent(tenantId, id, attempt)).result;
  }

  /**
   * Reabrir (classe B): estorna pagamentos concluídos uma vez. Segunda
   * chamada sem chave não republica evento — sem pagamento concluído e
   * fora de PAID, é erro determinístico. Com a mesma chave, replaya.
   */
  async reopenIdempotent(
    tenantId: string,
    id: string,
    attempt: FinanceAttempt = {},
  ): Promise<IdempotentResult<ReturnType<FinanceService['enrich']>>> {
    const pending: {
      type: string;
      payload: Record<string, unknown>;
      result: PublishResult;
    }[] = [];
    const outcome = await this.idempotency.execute({
      tenantId,
      actorType: 'user',
      actorId: attempt.actorId,
      operationId: 'finance.invoice.reopen',
      key: attempt.idempotencyKey,
      fingerprintPayload: { invoiceId: id },
      execute: async (tx) => {
        const invoice = await this.lockInvoice(tx, tenantId, id);
        if (invoice.status === InvoiceStatus.CANCELLED || invoice.status === InvoiceStatus.DRAFT)
          throw new BadRequestException('Recebimento não pode ser reaberto neste status');
        const completed = invoice.payments.filter((p) => p.status === PaymentStatus.COMPLETED);
        if (invoice.status !== InvoiceStatus.PAID && completed.length === 0) {
          throw new BadRequestException('Recebimento sem pagamento concluído para estornar');
        }
        await tx.payment.updateMany({
          where: { tenantId, invoiceId: id, status: PaymentStatus.COMPLETED },
          data: { status: PaymentStatus.REFUNDED },
        });
        const overdue = invoice.dueDate && invoice.dueDate.getTime() < Date.now();
        await tx.invoice.updateMany({
          where: { id, tenantId },
          data: {
            status: overdue ? InvoiceStatus.OVERDUE : InvoiceStatus.SENT,
            paidAt: null,
          },
        });
        const updated = this.enrich(await this.invoiceInTx(tx, tenantId, id));
        // Hash do conjunto ordenado: chave de tamanho fixo (messageId do
        // RabbitMQ tem limite de 255 bytes; lista de IDs estouraria).
        const fact =
          completed.length > 0
            ? createHash('sha256')
                .update(
                  completed
                    .map((p) => p.id)
                    .sort()
                    .join(','),
                )
                .digest('hex')
            : `legacy:${invoice.paidAt?.toISOString() ?? 'paid'}`;
        const payload = { invoiceId: id, balance: updated.balance };
        const result = await this.events.publishInTx(tx, tenantId, 'invoice.reopened', payload, {
          idempotencyKey: `invoice.reopened:${id}:${fact}`,
        });
        pending.push({ type: 'invoice.reopened', payload, result });
        return {
          result: updated,
          status: 201,
          resourceType: 'invoice',
          resourceId: id,
          snapshot: {
            events: [this.snapshotEvent({ type: 'invoice.reopened', payload, result })],
          },
        };
      },
      authorizeReplay: async (tx) => {
        if (attempt.actorId) {
          await assertCurrentActorRole(tx, tenantId, attempt.actorId, [UserRole.ADMIN]);
        }
      },
      replay: async (tx) => this.replayInvoice(tx, tenantId, id),
    });
    await this.dispatchPending(tenantId, pending, outcome);
    return outcome;
  }

  async receivablesSummary(tenantId: string) {
    const rows = await this.findAll(tenantId);
    const sum = (f: (r: any) => boolean, k: 'balance' | 'paidAmount') =>
      rows
        .filter(f)
        .reduce((a, r) => a.plus(new Prisma.Decimal(r[k])), new Prisma.Decimal(0))
        .toFixed(2);
    return {
      openTotal: sum((r) => ['ABERTO', 'PARCIAL', 'VENCIDO'].includes(r.paymentState), 'balance'),
      overdueTotal: sum((r) => r.paymentState === 'VENCIDO', 'balance'),
      receivedTotal: sum(() => true, 'paidAmount'),
      counts: {
        quitado: rows.filter((r) => r.paymentState === 'QUITADO').length,
        parcial: rows.filter((r) => r.paymentState === 'PARCIAL').length,
        aberto: rows.filter((r) => r.paymentState === 'ABERTO').length,
        vencido: rows.filter((r) => r.paymentState === 'VENCIDO').length,
      },
    };
  }

  async generateCharge(tenantId: string, id: string, attempt: FinanceAttempt = {}) {
    return (await this.generateChargeIdempotent(tenantId, id, attempt)).result;
  }

  /**
   * Cobrança (classe D/B): gerar de novo intencionalmente é ação nova;
   * duplo clique da mesma tentativa (mesma chave) replaya a mensagem sem
   * republicar evento. Snapshot guarda só saldo/estado (sem PII); a
   * mensagem é reconstruída sob a autorização atual.
   */
  async generateChargeIdempotent(
    tenantId: string,
    id: string,
    attempt: FinanceAttempt = {},
  ): Promise<
    IdempotentResult<{
      invoiceId: string;
      balance: string;
      paymentState: PaymentState;
      message: string;
    }>
  > {
    const pending: {
      type: string;
      payload: Record<string, unknown>;
      result: PublishResult;
    }[] = [];
    const outcome = await this.idempotency.execute({
      tenantId,
      actorType: 'user',
      actorId: attempt.actorId,
      operationId: 'finance.invoice.charge',
      key: attempt.idempotencyKey,
      fingerprintPayload: { invoiceId: id },
      execute: async (tx) => {
        const invoice = this.enrich(await this.lockInvoice(tx, tenantId, id));
        if (invoice.paymentState === 'QUITADO')
          throw new BadRequestException('Recebimento já quitado; cobrança não gerada');
        if (['RASCUNHO', 'CANCELADO'].includes(invoice.paymentState))
          throw new BadRequestException('Cobrança só para recebimento aprovado/aberto');
        if (invoice.status === InvoiceStatus.APPROVED)
          await tx.invoice.updateMany({
            where: { id, tenantId },
            data: { status: InvoiceStatus.SENT },
          });
        const payload = {
          invoiceId: id,
          balance: invoice.balance,
          paymentState: invoice.paymentState,
        };
        const result = await this.events.publishInTx(
          tx,
          tenantId,
          'invoice.charge_generated',
          payload,
        );
        pending.push({ type: 'invoice.charge_generated', payload, result });
        return {
          result: {
            invoiceId: id,
            balance: invoice.balance,
            paymentState: invoice.paymentState,
            message: this.chargeMessage(invoice, invoice.balance),
          },
          status: 201,
          resourceType: 'invoice',
          resourceId: id,
          snapshot: {
            balance: invoice.balance,
            paymentState: invoice.paymentState,
            events: [
              this.snapshotEvent({
                type: 'invoice.charge_generated',
                payload,
                result,
              }),
            ],
          },
        };
      },
      authorizeReplay: async (tx) => {
        if (attempt.actorId) {
          await assertCurrentActorRole(tx, tenantId, attempt.actorId, [
            UserRole.ADMIN,
            UserRole.MANAGER,
          ]);
        }
      },
      replay: async (tx, record) => {
        const invoice = await this.replayInvoice(tx, tenantId, id);
        const snapshot = (record.response_snapshot ?? {}) as {
          balance?: string;
          paymentState?: PaymentState;
        };
        const balance = snapshot.balance ?? invoice.balance;
        return {
          invoiceId: id,
          balance,
          paymentState: snapshot.paymentState ?? invoice.paymentState,
          message: this.chargeMessage(invoice, balance),
        };
      },
    });
    await this.dispatchPending(tenantId, pending, outcome);
    return outcome;
  }

  private chargeMessage(
    invoice: {
      clientName: string | null;
      number: string;
      description: string | null;
      dueDate: Date | null;
    },
    balance: string,
  ): string {
    const due = invoice.dueDate
      ? invoice.dueDate.toLocaleDateString('pt-BR', {
          timeZone: 'America/Sao_Paulo',
        })
      : 'sem vencimento definido';
    const value = Number(balance).toLocaleString('pt-BR', {
      style: 'currency',
      currency: 'BRL',
    });
    return `Olá, ${invoice.clientName ?? 'cliente'}! Passando para lembrar do recebimento ${invoice.number}, referente a ${invoice.description ?? 'serviços prestados'}, no valor em aberto de ${value}, com vencimento em ${due}. Se já tiver pago, por favor desconsidere e nos envie o comprovante. Obrigado! — Inova TI`;
  }

  /** Lock pessimista da fatura: serializa pagamentos/reabertura/cobrança. */
  private async lockInvoice(
    tx: Prisma.TransactionClient,
    tenantId: string,
    id: string,
  ): Promise<InvoiceWithPayments> {
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM invoices WHERE id = ${id} AND tenant_id = ${tenantId} FOR UPDATE
    `;
    if (locked.length === 0) throw new NotFoundException(`Invoice ${id} not found`);
    return this.invoiceInTx(tx, tenantId, id);
  }

  private async invoiceInTx(
    tx: Prisma.TransactionClient,
    tenantId: string,
    id: string,
  ): Promise<InvoiceWithPayments> {
    const invoice = await tx.invoice.findFirst({
      where: { id, tenantId },
      include: { payments: { orderBy: { createdAt: 'desc' } } },
    });
    if (!invoice) throw new NotFoundException(`Invoice ${id} not found`);
    return invoice as InvoiceWithPayments;
  }

  /** Replay relê a fatura atual; expurgada/inexistente = 410 sem corpo. */
  private async replayInvoice(tx: Prisma.TransactionClient, tenantId: string, id: string) {
    const invoice = await tx.invoice.findFirst({
      where: { id, tenantId },
      include: { payments: { orderBy: { createdAt: 'desc' } } },
    });
    if (!invoice) throw new GoneException('Recebimento não existe mais');
    return this.enrich(invoice);
  }

  private async registerPaymentInTx(
    tx: Prisma.TransactionClient,
    tenantId: string,
    invoice: InvoiceWithPayments,
    dto: RegisterPaymentDto,
  ) {
    const id = invoice.id;
    this.assertPayableStatus(invoice.status);
    const amount = new Prisma.Decimal(dto.amount);
    const balance = new Prisma.Decimal(this.enrich(invoice).balance);
    if (amount.lte(0)) throw new BadRequestException('Valor do pagamento deve ser maior que zero');
    if (amount.gt(balance))
      throw new BadRequestException(
        `Pagamento maior que o saldo em aberto (${balance.toFixed(2)})`,
      );
    if (!dto.method)
      throw new BadRequestException(
        'Informe a forma de pagamento: dinheiro, Pix ou conta bancária',
      );
    const method = dto.method;
    const destinationAccount = dto.destinationAccount?.trim() || undefined;
    if (
      (method === PaymentMethod.PIX || method === PaymentMethod.BANK_TRANSFER) &&
      !destinationAccount
    ) {
      throw new BadRequestException(
        'Informe a conta/chave destino para Pix ou transferência bancária',
      );
    }
    const paidAt = dto.paidAt ? new Date(dto.paidAt) : new Date();
    const payment = await tx.payment.create({
      data: {
        tenantId,
        invoiceId: id,
        amount,
        status: PaymentStatus.COMPLETED,
        method,
        destinationAccount,
        paidAt,
        reference: dto.reference,
      },
    });
    if (amount.eq(balance)) {
      await tx.invoice.updateMany({
        where: { id, tenantId },
        data: { status: InvoiceStatus.PAID, paidAt },
      });
    }
    const updated = this.enrich(await this.invoiceInTx(tx, tenantId, id));
    const type = updated.paymentState === 'QUITADO' ? 'invoice.paid' : 'invoice.partially_paid';
    const payload = {
      invoiceId: id,
      paymentId: payment.id,
      amount: amount.toFixed(2),
      balance: updated.balance,
      paymentState: updated.paymentState,
    };
    const result = await this.events.publishInTx(tx, tenantId, type, payload);
    return { updated, paymentId: payment.id, event: { type, payload, result } };
  }

  private snapshotEvent(event: {
    type: string;
    payload: Record<string, unknown>;
    result: PublishResult;
  }): Record<string, unknown> {
    return {
      type: event.type,
      payload: event.payload,
      eventId: event.result.eventId,
    };
  }

  private async dispatchPending(
    tenantId: string,
    pending: {
      type: string;
      payload: Record<string, unknown>;
      result: PublishResult;
    }[],
    outcome?: IdempotentResult<unknown>,
  ): Promise<void> {
    for (const event of pending) {
      await this.events.dispatchAfterCommit(tenantId, event.type, event.payload, event.result);
    }
    // Replay reenvia o webhook com o MESMO event_id (receptor deduplica):
    // se o processo caiu entre o commit e o despacho original, o retry
    // recupera a entrega em vez de perder o evento para sempre.
    if (outcome?.replayed) {
      const stored = (outcome.snapshot?.events ?? []) as {
        type: string;
        payload: Record<string, unknown>;
        eventId: string;
      }[];
      for (const event of stored) {
        await this.events.dispatchAfterCommit(tenantId, event.type, event.payload, {
          eventId: event.eventId,
          duplicate: false,
        });
      }
    }
  }

  async runReceivableAlerts(tenantId: string, now = new Date()) {
    const rows = await this.findAll(tenantId);
    const limit = now.getTime() + 3 * 86400000;
    const due = rows.filter(
      (r) =>
        ['ABERTO', 'PARCIAL', 'VENCIDO'].includes(r.paymentState) &&
        r.dueDate &&
        r.dueDate.getTime() <= limit,
    );
    // Spec 061 fatia 2a: chave determinística por fatura + dia (SP) +
    // estado + saldo. Retry do cron/manual no mesmo dia cai no unique
    // do outbox e NÃO realerta no Telegram; mudança de saldo/estado é
    // fato novo e alerta; dia seguinte alerta de novo.
    const dayKey = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Sao_Paulo',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(now);
    const newlyAlerted: typeof due = [];
    for (const r of due) {
      const result = await this.events.publish(
        tenantId,
        'invoice.receivable_alert',
        {
          invoiceId: r.id,
          number: r.number,
          balance: r.balance,
          paymentState: r.paymentState,
          dueDate: r.dueDate?.toISOString(),
          dayKey,
        },
        {
          idempotencyKey: `invoice.receivable_alert:${r.id}:${dayKey}:${r.paymentState}:${r.balance}`,
        },
      );
      if (!result?.duplicate) newlyAlerted.push(r);
    }
    if (newlyAlerted.length && this.notifier) {
      const lines = newlyAlerted
        .slice(0, 20)
        .map(
          (r) =>
            `• ${r.number} ${r.clientName ?? ''}: R$ ${r.balance} (${r.paymentState}, vence ${r.dueDate?.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' })})`,
        );
      const text = `⚠️ Recebimentos vencendo/vencidos (${newlyAlerted.length}):\n${lines.join('\n')}`;
      // Spec 061 fatia 2b: digest pelo ledger, chave determinística do
      // conjunto alertado no dia. failed reenvia no sweep; unknown
      // (timeout ambíguo) nunca reenvia cobrança/alerta automaticamente.
      const digestKey = createHash('sha256')
        .update(
          newlyAlerted
            .map((r) => `${r.id}:${dayKey}:${r.paymentState}:${r.balance}`)
            .sort()
            .join('|'),
        )
        .digest('hex');
      const notifier = this.notifier;
      await this.notifications.deliverOnce({
        tenantId,
        kind: 'receivables-alert',
        dedupKey: `receivables:${dayKey}:${digestKey}`,
        text,
        send: () => notifier.sendOutcome(text),
      });
    }
    if (this.notifier) {
      const notifier = this.notifier;
      await this.notifications
        .retryPending(tenantId, (text) => notifier.sendOutcome(text))
        .catch(() => undefined);
    }
    return {
      alerted: newlyAlerted.length,
      alreadyAlerted: due.length - newlyAlerted.length,
      due: due.length,
      invoiceIds: newlyAlerted.map((r) => r.id),
    };
  }

  @Cron(process.env.CRON_RECEIVABLES_EXPR || '0 12 * * *')
  async dailyReceivableAlerts() {
    const tenants = await this.prisma.tenant.findMany({ select: { id: true } });
    for (const t of tenants) await runWithTenant(t.id, () => this.runReceivableAlerts(t.id));
  }

  private enrich(
    invoice: Invoice & {
      payments?: { amount: Prisma.Decimal; status: PaymentStatus }[];
    },
  ) {
    const paid = (invoice.payments ?? [])
      .filter((p) => p.status === PaymentStatus.COMPLETED)
      .reduce((a, p) => a.plus(p.amount), new Prisma.Decimal(0));
    // Legado: PAID sem payment registrado conta como recebido integral.
    const paidAmount = invoice.status === InvoiceStatus.PAID && paid.eq(0) ? invoice.amount : paid;
    const balance = Prisma.Decimal.max(invoice.amount.minus(paidAmount), 0);
    let paymentState: PaymentState;
    if (invoice.status === InvoiceStatus.CANCELLED) paymentState = 'CANCELADO';
    else if (
      invoice.status === InvoiceStatus.DRAFT ||
      invoice.status === InvoiceStatus.PENDING_APPROVAL
    )
      paymentState = 'RASCUNHO';
    else if (balance.eq(0)) paymentState = 'QUITADO';
    else if (invoice.dueDate && invoice.dueDate.getTime() < Date.now()) paymentState = 'VENCIDO';
    else if (paidAmount.gt(0)) paymentState = 'PARCIAL';
    else paymentState = 'ABERTO';
    const daysOverdue =
      paymentState === 'VENCIDO' && invoice.dueDate
        ? Math.floor((Date.now() - invoice.dueDate.getTime()) / 86400000)
        : 0;
    return {
      ...invoice,
      paidAmount: paidAmount.toFixed(2),
      balance: balance.toFixed(2),
      paymentState,
      daysOverdue,
    };
  }

  private assertPayableStatus(status: InvoiceStatus): void {
    switch (status) {
      case InvoiceStatus.APPROVED:
      case InvoiceStatus.SENT:
      case InvoiceStatus.OVERDUE:
        return;
      case InvoiceStatus.DRAFT:
      case InvoiceStatus.PENDING_APPROVAL:
      case InvoiceStatus.PAID:
      case InvoiceStatus.CANCELLED:
        throw new BadRequestException(`Cannot mark invoice as paid from status: ${status}`);
      default:
        assertNever(status);
    }
  }
}
