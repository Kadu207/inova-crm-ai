import { Injectable, NotFoundException, BadRequestException, Optional } from '@nestjs/common';
import {
  Invoice,
  InvoiceStatus,
  PaymentMethod,
  PaymentStatus,
  Prisma,
} from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { EventsService } from '../events/events.service';
import { CreateInvoiceDto, RegisterPaymentDto, UpdateInvoiceDto } from './dto/invoice.dto';
import { FinanceTelegramNotifier } from './finance-telegram-notifier';
import { Cron } from '@nestjs/schedule';
import { runWithTenant } from '../tenancy/tenant-context';

export type PaymentState = 'QUITADO' | 'PARCIAL' | 'ABERTO' | 'VENCIDO' | 'RASCUNHO' | 'CANCELADO';
import { assertNever } from '../common/utils';

@Injectable()
export class FinanceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly events: EventsService,
    @Optional() private readonly notifier?: FinanceTelegramNotifier,
  ) {}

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

  async create(tenantId: string, dto: CreateInvoiceDto): Promise<Invoice> {
    const invoice = await this.prisma.invoice.create({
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

    await this.events.publish(tenantId, 'invoice.created', {
      invoiceId: invoice.id,
      number: invoice.number,
      amount: invoice.amount.toString(),
    });

    return invoice;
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

    const result = await this.prisma.invoice.updateMany({
      where: { id, tenantId },
      data: { status: InvoiceStatus.APPROVED },
    });
    if (result.count === 0) throw new NotFoundException(`Invoice ${id} not found`);
    const updated = await this.findOne(tenantId, id);

    await this.events.publish(tenantId, 'invoice.approved', {
      invoiceId: updated.id,
    });

    return updated;
  }

  async markPaid(tenantId: string, id: string, dto: Partial<RegisterPaymentDto> = {}) {
    const invoice = await this.findOne(tenantId, id);
    const balance = new Prisma.Decimal(invoice.balance);
    if (balance.lte(0)) throw new BadRequestException('Recebimento já quitado');
    return this.registerPayment(tenantId, id, { ...dto, amount: balance.toNumber() });
  }

  async registerPayment(tenantId: string, id: string, dto: RegisterPaymentDto) {
    const invoice = await this.findOne(tenantId, id);
    this.assertPayableStatus(invoice.status);
    const amount = new Prisma.Decimal(dto.amount);
    const balance = new Prisma.Decimal(invoice.balance);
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
    await this.prisma.payment.create({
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
      await this.prisma.invoice.updateMany({
        where: { id, tenantId },
        data: { status: InvoiceStatus.PAID, paidAt },
      });
    }
    const updated = await this.findOne(tenantId, id);
    await this.events.publish(
      tenantId,
      updated.paymentState === 'QUITADO' ? 'invoice.paid' : 'invoice.partially_paid',
      {
        invoiceId: id,
        amount: amount.toFixed(2),
        balance: updated.balance,
        paymentState: updated.paymentState,
      },
    );
    return updated;
  }

  async reopen(tenantId: string, id: string) {
    const invoice = await this.findOne(tenantId, id);
    if (invoice.status === InvoiceStatus.CANCELLED || invoice.status === InvoiceStatus.DRAFT)
      throw new BadRequestException('Recebimento não pode ser reaberto neste status');
    await this.prisma.payment.updateMany({
      where: { tenantId, invoiceId: id, status: PaymentStatus.COMPLETED },
      data: { status: PaymentStatus.REFUNDED },
    });
    const overdue = invoice.dueDate && invoice.dueDate.getTime() < Date.now();
    await this.prisma.invoice.updateMany({
      where: { id, tenantId },
      data: { status: overdue ? InvoiceStatus.OVERDUE : InvoiceStatus.SENT, paidAt: null },
    });
    const updated = await this.findOne(tenantId, id);
    await this.events.publish(tenantId, 'invoice.reopened', {
      invoiceId: id,
      balance: updated.balance,
    });
    return updated;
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

  async generateCharge(tenantId: string, id: string) {
    const invoice = await this.findOne(tenantId, id);
    if (invoice.paymentState === 'QUITADO')
      throw new BadRequestException('Recebimento já quitado; cobrança não gerada');
    if (['RASCUNHO', 'CANCELADO'].includes(invoice.paymentState))
      throw new BadRequestException('Cobrança só para recebimento aprovado/aberto');
    if (invoice.status === InvoiceStatus.APPROVED)
      await this.prisma.invoice.updateMany({
        where: { id, tenantId },
        data: { status: InvoiceStatus.SENT },
      });
    const due = invoice.dueDate
      ? invoice.dueDate.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' })
      : 'sem vencimento definido';
    const value = Number(invoice.balance).toLocaleString('pt-BR', {
      style: 'currency',
      currency: 'BRL',
    });
    const message = `Olá, ${invoice.clientName ?? 'cliente'}! Passando para lembrar do recebimento ${invoice.number}, referente a ${invoice.description ?? 'serviços prestados'}, no valor em aberto de ${value}, com vencimento em ${due}. Se já tiver pago, por favor desconsidere e nos envie o comprovante. Obrigado! — Inova TI`;
    await this.events.publish(tenantId, 'invoice.charge_generated', {
      invoiceId: id,
      balance: invoice.balance,
      paymentState: invoice.paymentState,
    });
    return { invoiceId: id, balance: invoice.balance, paymentState: invoice.paymentState, message };
  }

  async runReceivableAlerts(tenantId: string) {
    const rows = await this.findAll(tenantId);
    const limit = Date.now() + 3 * 86400000;
    const due = rows.filter(
      (r) =>
        ['ABERTO', 'PARCIAL', 'VENCIDO'].includes(r.paymentState) &&
        r.dueDate &&
        r.dueDate.getTime() <= limit,
    );
    for (const r of due) {
      await this.events.publish(tenantId, 'invoice.receivable_alert', {
        invoiceId: r.id,
        number: r.number,
        balance: r.balance,
        paymentState: r.paymentState,
        dueDate: r.dueDate?.toISOString(),
      });
    }
    if (due.length && this.notifier) {
      const lines = due
        .slice(0, 20)
        .map(
          (r) =>
            `• ${r.number} ${r.clientName ?? ''}: R$ ${r.balance} (${r.paymentState}, vence ${r.dueDate?.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' })})`,
        );
      await this.notifier.notify(
        `⚠️ Recebimentos vencendo/vencidos (${due.length}):\n${lines.join('\n')}`,
      );
    }
    return { alerted: due.length, invoiceIds: due.map((r) => r.id) };
  }

  @Cron(process.env.CRON_RECEIVABLES_EXPR || '0 12 * * *')
  async dailyReceivableAlerts() {
    const tenants = await this.prisma.tenant.findMany({ select: { id: true } });
    for (const t of tenants) await runWithTenant(t.id, () => this.runReceivableAlerts(t.id));
  }

  private enrich(
    invoice: Invoice & { payments?: { amount: Prisma.Decimal; status: PaymentStatus }[] },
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
