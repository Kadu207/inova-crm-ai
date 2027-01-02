import { BadRequestException, ConflictException } from '@nestjs/common';
import { FinanceEntryStatus, PaymentMethod, Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { IdempotencyService } from '../idempotency/idempotency.service';
import { FinanceSettlementsService } from './finance-settlements.service';
import { SettleEntryDto } from './dto/finance-settlement.dto';

const tenantId = 'tenant-1';
const D = (v: string) => new Prisma.Decimal(v);

type Row = Record<string, unknown> & {
  id: string;
  entryId: string;
  installmentId: string | null;
  amount: Prisma.Decimal;
  reversed: boolean;
};

/** Store de baixas em memória: reflete create/findMany/updateMany como o banco. */
function settlementStore(initial: Partial<Row>[] = []) {
  const rows: Row[] = initial.map((r, i) => ({
    id: r.id ?? `s${i}`,
    entryId: r.entryId ?? 'entry-1',
    installmentId: r.installmentId ?? null,
    amount: r.amount ?? D('0.00'),
    feeAmount: r.feeAmount ?? D('0.00'),
    netAmount: r.netAmount ?? r.amount ?? D('0.00'),
    method: r.method ?? 'CASH',
    cardBrand: r.cardBrand ?? null,
    cardInstallments: r.cardInstallments ?? null,
    reversed: r.reversed ?? false,
    ...r,
  })) as Row[];
  return {
    rows,
    create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
      const row = {
        id: `s${rows.length + 1}`,
        reversed: false,
        reversedAt: null,
        reversedById: null,
        ...data,
      } as unknown as Row;
      rows.push(row);
      return row;
    }),
    findMany: jest.fn(async ({ where }: { where: { entryId: string } }) =>
      rows.filter((s) => !s.reversed && s.entryId === where.entryId),
    ),
    findFirst: jest.fn(
      async ({ where }: { where: { id: string } }) => rows.find((s) => s.id === where.id) ?? null,
    ),
    updateMany: jest.fn(
      async ({
        where,
        data,
      }: {
        where: { id: string; reversed?: boolean };
        data: Record<string, unknown>;
      }) => {
        const s = rows.find(
          (x) =>
            x.id === where.id && (where.reversed === undefined || x.reversed === where.reversed),
        );
        if (s) Object.assign(s, data);
        return { count: s ? 1 : 0 };
      },
    ),
  };
}

function entry(over: Record<string, unknown> = {}) {
  return {
    id: 'entry-1',
    tenantId,
    originType: null,
    amount: D('300.00'),
    discount: D('0'),
    interestFine: D('0'),
    status: FinanceEntryStatus.OPEN,
    installments: [],
    settlements: [],
    ...over,
  };
}

function makeTx(opts: {
  entryRow: Record<string, unknown>;
  store: ReturnType<typeof settlementStore>;
  account?: { active: boolean } | null;
  rule?: Record<string, unknown> | null;
}) {
  return {
    $queryRaw: jest.fn().mockResolvedValue([{ id: (opts.entryRow as { id: string }).id }]),
    financeEntry: {
      findFirst: jest.fn().mockResolvedValue(opts.entryRow),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    financeInstallment: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    financeAccount: { findFirst: jest.fn().mockResolvedValue(opts.account ?? { active: true }) },
    financeCardFeeRule: { findFirst: jest.fn().mockResolvedValue(opts.rule ?? null) },
    financeSettlement: opts.store,
    auditLog: { create: jest.fn().mockResolvedValue({ id: 'audit-1' }) },
  };
}

function makeService(tx: unknown) {
  const captured: { opts?: Record<string, unknown> } = {};
  const execute = jest.fn(async (opts: Record<string, unknown>) => {
    captured.opts = opts;
    const o = (await (opts.execute as (t: unknown) => Promise<{ result: unknown; status: number }>)(
      tx,
    )) as {
      result: unknown;
      status: number;
    };
    return { result: o.result, replayed: false, status: o.status };
  });
  const service = new FinanceSettlementsService(
    {} as PrismaService,
    { execute } as unknown as IdempotencyService,
  );
  return { service, execute, captured };
}

function baseDto(over: Partial<SettleEntryDto> = {}): SettleEntryDto {
  return {
    amount: '100.00',
    method: PaymentMethod.CASH,
    accountId: 'acc-1',
    ...over,
  } as SettleEntryDto;
}

describe('FinanceSettlementsService.settle — validações antes do banco', () => {
  it('valor ≤ 0 é rejeitado sem abrir transação', async () => {
    const { service, execute } = makeService({});
    await expect(
      service.settle(tenantId, 'entry-1', baseDto({ amount: '0.00' })),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(execute).not.toHaveBeenCalled();
  });

  it('PIX/transferência exige conta destino', async () => {
    const { service, execute } = makeService({});
    await expect(
      service.settle(tenantId, 'entry-1', baseDto({ method: PaymentMethod.PIX })),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(execute).not.toHaveBeenCalled();
  });

  it('dados de cartão só valem para cartão (CASH + card → 400)', async () => {
    const { service, execute } = makeService({});
    await expect(
      service.settle(tenantId, 'entry-1', baseDto({ card: { brand: 'VISA', installments: 1 } })),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(execute).not.toHaveBeenCalled();
  });
});

describe('FinanceSettlementsService.settle — estado derivado', () => {
  it('baixa parcial deixa o lançamento PARTIAL e audita SETTLE', async () => {
    const store = settlementStore();
    const tx = makeTx({ entryRow: entry(), store });
    const { service, captured } = makeService(tx);

    const r = await service.settle(
      tenantId,
      'entry-1',
      baseDto({ amount: '100.00' }),
      {},
      'user-1',
    );

    expect((r.result as { entryStatus: string }).entryStatus).toBe(FinanceEntryStatus.PARTIAL);
    expect((r.result as { netAmount: string }).netAmount).toBe('100.00'); // sem taxa
    expect(tx.financeEntry.updateMany).toHaveBeenCalledWith({
      where: { id: 'entry-1', tenantId },
      data: { status: FinanceEntryStatus.PARTIAL },
    });
    const audit = tx.auditLog.create.mock.calls[0][0].data as { metadata: { action: string } };
    expect(audit.metadata.action).toBe('SETTLE');
    expect(captured.opts?.operationId).toBe('finance.settlement.create');
  });

  it('baixa total quita o lançamento (SETTLED)', async () => {
    const store = settlementStore();
    const tx = makeTx({ entryRow: entry(), store });
    const { service } = makeService(tx);
    const r = await service.settle(tenantId, 'entry-1', baseDto({ amount: '300.00' }));
    expect((r.result as { entryStatus: string }).entryStatus).toBe(FinanceEntryStatus.SETTLED);
  });

  it('baixa não pode exceder o saldo restante', async () => {
    const store = settlementStore([
      { id: 's0', entryId: 'entry-1', installmentId: null, amount: D('250.00') },
    ]);
    const entryRow = entry({ settlements: store.rows });
    const tx = makeTx({ entryRow, store });
    const { service } = makeService(tx);
    await expect(
      service.settle(tenantId, 'entry-1', baseDto({ amount: '100.00' })),
    ).rejects.toBeInstanceOf(BadRequestException); // restante 50 < 100
  });

  it('recebível de fatura não baixa aqui (409 — baixe pela fatura, fatia 3b)', async () => {
    const store = settlementStore();
    const tx = makeTx({ entryRow: entry({ originType: 'INVOICE' }), store });
    const { service } = makeService(tx);
    await expect(
      service.settle(tenantId, 'entry-1', baseDto({ amount: '50.00' })),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('lançamento parcelado exige installmentId', async () => {
    const store = settlementStore();
    const entryRow = entry({
      installments: [
        { id: 'i1', number: 1, amount: D('150.00'), status: FinanceEntryStatus.OPEN },
        { id: 'i2', number: 2, amount: D('150.00'), status: FinanceEntryStatus.OPEN },
      ],
    });
    const tx = makeTx({ entryRow, store });
    const { service } = makeService(tx);
    await expect(
      service.settle(tenantId, 'entry-1', baseDto({ amount: '100.00' })),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('baixa de uma parcela deixa a parcela SETTLED e o lançamento PARTIAL', async () => {
    const store = settlementStore();
    const entryRow = entry({
      installments: [
        { id: 'i1', number: 1, amount: D('150.00'), status: FinanceEntryStatus.OPEN },
        { id: 'i2', number: 2, amount: D('150.00'), status: FinanceEntryStatus.OPEN },
      ],
    });
    const tx = makeTx({ entryRow, store });
    const { service } = makeService(tx);
    const r = await service.settle(
      tenantId,
      'entry-1',
      baseDto({ amount: '150.00', installmentId: 'i1' }),
    );
    expect((r.result as { entryStatus: string }).entryStatus).toBe(FinanceEntryStatus.PARTIAL);
    expect(tx.financeInstallment.updateMany).toHaveBeenCalledWith({
      where: { id: 'i1', tenantId },
      data: { status: FinanceEntryStatus.SETTLED },
    });
  });
});

describe('FinanceSettlementsService.settle — taxa de maquininha', () => {
  it('resolve taxa/líquido pela regra e guarda bandeira/parcelas/data prevista', async () => {
    const store = settlementStore();
    const tx = makeTx({
      entryRow: entry({ amount: D('100.00') }),
      store,
      rule: {
        id: 'rule-1',
        brand: 'VISA',
        installments: 1,
        feePercent: D('2.50'),
        settlementDays: 30,
      },
    });
    const { service } = makeService(tx);
    const r = await service.settle(
      tenantId,
      'entry-1',
      baseDto({
        amount: '100.00',
        method: PaymentMethod.CREDIT_CARD,
        card: { brand: 'VISA', installments: 1 },
        settledAt: '2027-01-02T00:00:00.000Z',
      }),
    );
    const res = r.result as {
      feeAmount: string;
      netAmount: string;
      cardBrand: string;
      cardInstallments: number;
      expectedSettlementDate: Date;
      entryStatus: string;
    };
    expect(res.feeAmount).toBe('2.50');
    expect(res.netAmount).toBe('97.50');
    expect(res.cardBrand).toBe('VISA');
    expect(res.cardInstallments).toBe(1);
    expect(res.expectedSettlementDate.toISOString()).toBe('2027-02-01T00:00:00.000Z');
    expect(res.entryStatus).toBe(FinanceEntryStatus.SETTLED);
  });

  it('cartão sem regra ativa é rejeitado (400)', async () => {
    const store = settlementStore();
    const tx = makeTx({ entryRow: entry({ amount: D('100.00') }), store, rule: null });
    const { service } = makeService(tx);
    await expect(
      service.settle(
        tenantId,
        'entry-1',
        baseDto({
          amount: '100.00',
          method: PaymentMethod.CREDIT_CARD,
          card: { brand: 'ELO', installments: 2 },
        }),
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('FinanceSettlementsService.reverse — estorno não apaga e recalcula', () => {
  it('estorna a baixa, reabre o lançamento (OPEN) e audita REVERSE', async () => {
    const store = settlementStore([
      { id: 's1', entryId: 'entry-1', installmentId: null, amount: D('300.00'), reversed: false },
    ]);
    const entryRow = entry({ status: FinanceEntryStatus.SETTLED, settlements: store.rows });
    const tx = makeTx({ entryRow, store });
    const { service, captured } = makeService(tx);

    const r = await service.reverse(tenantId, 's1', {}, {}, 'admin-1');

    expect((r.result as { entryStatus: string }).entryStatus).toBe(FinanceEntryStatus.OPEN);
    expect(store.rows[0].reversed).toBe(true);
    expect(store.rows[0].reversedById).toBe('admin-1');
    const audit = tx.auditLog.create.mock.calls[0][0].data as { metadata: { action: string } };
    expect(audit.metadata.action).toBe('REVERSE');
    expect(captured.opts?.operationId).toBe('finance.settlement.reverse');
  });

  it('estorno de baixa já estornada é idempotente (não reescreve)', async () => {
    const store = settlementStore([
      { id: 's1', entryId: 'entry-1', installmentId: null, amount: D('300.00'), reversed: true },
    ]);
    const entryRow = entry({ status: FinanceEntryStatus.OPEN, settlements: store.rows });
    const tx = makeTx({ entryRow, store });
    const { service } = makeService(tx);
    await service.reverse(tenantId, 's1', {}, {}, 'admin-1');
    expect(store.updateMany).not.toHaveBeenCalled();
  });
});
