import { BadRequestException } from '@nestjs/common';
import { InvoiceStatus, PaymentMethod, PaymentStatus, Prisma } from '../generated/prisma/client';
import { FinanceService } from './finance.service';

const tenantId = 't1';
function inv(over: any = {}) {
  return {
    id: 'inv1',
    tenantId,
    number: 'OS-1',
    clientName: 'Cliente A',
    location: null,
    description: 'Serviço',
    status: InvoiceStatus.SENT,
    amount: new Prisma.Decimal(1000),
    contractId: null,
    companyId: null,
    dueDate: new Date(Date.now() - 86400000),
    paidAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    payments: [],
    ...over,
  };
}
function setup(invoice: any) {
  const prisma: any = {
    invoice: {
      findMany: jest.fn().mockResolvedValue([invoice]),
      findFirst: jest.fn().mockResolvedValue(invoice),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    payment: {
      create: jest.fn().mockResolvedValue({ id: 'p1' }),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
  };
  // Spec 061 fatia 1: pagamento/reabertura/cobrança rodam na transação
  // do núcleo (withTenant) com lock da fatura e outbox na mesma tx.
  prisma.$queryRaw = jest.fn().mockResolvedValue([{ id: invoice.id }]);
  // Spec 061 fatia 2b: ledger de notificações em memória (unique por chave).
  const deliveries: Record<string, unknown>[] = [];
  prisma.notificationDelivery = {
    create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
      if (
        deliveries.some(
          (d) =>
            d.tenantId === data.tenantId &&
            d.channel === data.channel &&
            d.dedupKey === data.dedupKey,
        )
      ) {
        const err = new Error('unique') as Error & { code: string };
        err.code = 'P2002';
        throw err;
      }
      const row = {
        id: `nd-${deliveries.length + 1}`,
        createdAt: new Date(),
        ...data,
      };
      deliveries.push(row);
      return row;
    }),
    findFirst: jest.fn(
      async ({ where }: { where: Record<string, unknown> }) =>
        deliveries.find(
          (d) =>
            d.tenantId === where.tenantId &&
            d.channel === where.channel &&
            d.dedupKey === where.dedupKey,
        ) ?? null,
    ),
    findMany: jest.fn(async () => []),
    updateMany: jest.fn(
      async ({
        where,
        data,
      }: {
        where: Record<string, unknown>;
        data: Record<string, unknown>;
      }) => {
        let count = 0;
        for (const d of deliveries) {
          if (d.id !== where.id || (where.state && d.state !== where.state)) continue;
          Object.assign(d, data);
          count += 1;
        }
        return { count };
      },
    ),
  };
  prisma.withTenant = jest.fn((_tenantId: string, fn: (tx: unknown) => Promise<unknown>) =>
    fn(prisma),
  );
  const events = {
    publish: jest.fn().mockResolvedValue({ eventId: 'ev-alert', duplicate: false }),
    publishInTx: jest.fn().mockResolvedValue({ eventId: 'ev-1', duplicate: false }),
    dispatchAfterCommit: jest.fn().mockResolvedValue(undefined),
  };
  const notifier = {
    notify: jest.fn().mockResolvedValue(true),
    sendOutcome: jest.fn().mockResolvedValue({ outcome: 'sent' }),
  };
  return {
    service: new FinanceService(prisma as any, events as any, notifier as any),
    prisma,
    events,
    notifier,
  };
}
describe('Spec054 receivables', () => {
  it('derives overdue and balance', async () => {
    const { service } = setup(
      inv({
        payments: [{ amount: new Prisma.Decimal(400), status: PaymentStatus.COMPLETED }],
      }),
    );
    const [r] = await service.findAll(tenantId);
    expect(r.paymentState).toBe('VENCIDO');
    expect(r.balance).toBe('600.00');
    expect(r.paidAmount).toBe('400.00');
  });
  it('partial then full payment', async () => {
    const a = setup(inv());
    await a.service.registerPayment(tenantId, 'inv1', {
      amount: 400,
      method: PaymentMethod.CASH,
    });
    expect(a.prisma.payment.create).toHaveBeenCalled();
    expect(a.prisma.invoice.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: InvoiceStatus.PAID }),
      }),
    );
    const b = setup(
      inv({
        payments: [{ amount: new Prisma.Decimal(400), status: PaymentStatus.COMPLETED }],
      }),
    );
    await b.service.registerPayment(tenantId, 'inv1', {
      amount: 600,
      method: PaymentMethod.CASH,
    });
    expect(b.prisma.invoice.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: InvoiceStatus.PAID }),
      }),
    );
  });
  it('rejects excess and draft', async () => {
    await expect(
      setup(inv()).service.registerPayment(tenantId, 'inv1', {
        amount: 1001,
        method: PaymentMethod.CASH,
      }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      setup(inv({ status: InvoiceStatus.DRAFT })).service.registerPayment(tenantId, 'inv1', {
        amount: 1,
        method: PaymentMethod.CASH,
      }),
    ).rejects.toThrow(BadRequestException);
  });
  it('reopen refunds payments', async () => {
    const s = setup(
      inv({
        status: InvoiceStatus.PAID,
        paidAt: new Date(),
        payments: [{ amount: new Prisma.Decimal(1000), status: PaymentStatus.COMPLETED }],
      }),
    );
    await s.service.reopen(tenantId, 'inv1');
    expect(s.prisma.payment.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: PaymentStatus.REFUNDED } }),
    );
  });
  it('summary and charge', async () => {
    const s = setup(inv());
    const sum = await s.service.receivablesSummary(tenantId);
    expect(sum.overdueTotal).toBe('1000.00');
    const c = await s.service.generateCharge(tenantId, 'inv1');
    expect(c.message).toContain('Cliente A');
    expect(c.message).toContain('1.000,00');
  });
  it('alerts only open due/overdue', async () => {
    const s = setup(inv());
    const r = await s.service.runReceivableAlerts(tenantId);
    expect(r.alerted).toBe(1);
    expect(s.notifier.sendOutcome).toHaveBeenCalledTimes(1);
  });
  it('retry de alerta no mesmo dia não realerta (fatia 2a)', async () => {
    const s = setup(inv());
    const seen = new Set<string>();
    s.events.publish.mockImplementation(
      async (_t: string, _type: string, _payload: unknown, opts?: { idempotencyKey?: string }) => {
        const key = opts?.idempotencyKey ?? '';
        const duplicate = seen.has(key);
        seen.add(key);
        return { eventId: key, duplicate };
      },
    );
    const first = await s.service.runReceivableAlerts(tenantId);
    const second = await s.service.runReceivableAlerts(tenantId);
    expect(first.alerted).toBe(1);
    expect(second.alerted).toBe(0);
    expect(second.alreadyAlerted).toBe(1);
    expect(s.notifier.sendOutcome).toHaveBeenCalledTimes(1);
    const key = s.events.publish.mock.calls[0][3].idempotencyKey as string;
    expect(key).toMatch(/^invoice\.receivable_alert:inv1:\d{4}-\d{2}-\d{2}:VENCIDO:1000\.00$/);
  });
  it('requires destination for Pix/bank and accepts cash', async () => {
    await expect(
      setup(inv()).service.registerPayment(tenantId, 'inv1', {
        amount: 100,
        method: PaymentMethod.PIX,
      }),
    ).rejects.toThrow(BadRequestException);
    const pix = setup(inv());
    await pix.service.registerPayment(tenantId, 'inv1', {
      amount: 100,
      method: PaymentMethod.PIX,
      destinationAccount: 'Pix Inova TI',
    });
    expect(pix.prisma.payment.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          method: PaymentMethod.PIX,
          destinationAccount: 'Pix Inova TI',
        }),
      }),
    );
    const cash = setup(inv());
    await cash.service.registerPayment(tenantId, 'inv1', {
      amount: 100,
      method: PaymentMethod.CASH,
    });
    expect(cash.prisma.payment.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ method: PaymentMethod.CASH }),
      }),
    );
  });
});
