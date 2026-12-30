import { BadRequestException } from '@nestjs/common';
import {
  FinanceDirection,
  FinanceEntryStatus,
  FinanceRecurrence,
  Prisma,
} from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { IdempotencyService } from '../idempotency/idempotency.service';
import { FinanceEntriesService } from './finance-entries.service';
import { CreateFinanceEntryDto } from './dto/finance-entry.dto';

function makeTx() {
  return {
    financeChartAccount: { findFirst: jest.fn().mockResolvedValue({ active: true }) },
    financeCostCenter: { findFirst: jest.fn().mockResolvedValue({ active: true }) },
    financeAccount: { findFirst: jest.fn().mockResolvedValue({ active: true }) },
    company: { findFirst: jest.fn().mockResolvedValue({ id: 'c1' }) },
    contact: { findFirst: jest.fn().mockResolvedValue({ id: 'ct1' }) },
    financeEntry: {
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({
        id: 'entry-1',
        ...data,
      })),
      findFirst: jest.fn().mockResolvedValue({ id: 'entry-1', installments: [] }),
    },
    financeInstallment: { createMany: jest.fn().mockResolvedValue({ count: 3 }) },
    auditLog: { create: jest.fn().mockResolvedValue({ id: 'audit-1' }) },
  };
}

function baseDto(over: Partial<CreateFinanceEntryDto> = {}): CreateFinanceEntryDto {
  return {
    direction: FinanceDirection.PAYABLE,
    description: 'Fornecedor X',
    chartAccountId: 'chart-1',
    amount: '300.00',
    competenceDate: '2026-12-01T00:00:00.000Z',
    dueDate: '2027-01-10T00:00:00.000Z',
    ...over,
  };
}

describe('FinanceEntriesService', () => {
  const tenantId = 'tenant-1';

  describe('createIdempotent — validação de parcelas', () => {
    it('rejeita quando a soma das parcelas difere do valor total', async () => {
      const executeCreate = jest.fn();
      const service = new FinanceEntriesService(
        {} as PrismaService,
        {
          executeCreate,
        } as unknown as IdempotencyService,
      );
      const dto = baseDto({
        amount: '300.00',
        installments: [
          { number: 1, amount: '100.00', dueDate: '2027-01-10T00:00:00.000Z' },
          { number: 2, amount: '150.00', dueDate: '2027-02-10T00:00:00.000Z' },
        ],
      });
      await expect(service.createIdempotent(tenantId, dto)).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(executeCreate).not.toHaveBeenCalled();
    });

    it('rejeita números de parcela duplicados', async () => {
      const service = new FinanceEntriesService(
        {} as PrismaService,
        {
          executeCreate: jest.fn(),
        } as unknown as IdempotencyService,
      );
      const dto = baseDto({
        amount: '200.00',
        installments: [
          { number: 1, amount: '100.00', dueDate: '2027-01-10T00:00:00.000Z' },
          { number: 1, amount: '100.00', dueDate: '2027-02-10T00:00:00.000Z' },
        ],
      });
      await expect(service.createIdempotent(tenantId, dto)).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it('cria lançamento parcelado com valores em Decimal (sem float)', async () => {
      const tx = makeTx();
      const executeCreate = jest.fn(async (opts: { create: (t: unknown) => Promise<unknown> }) => ({
        outcome: 'created',
        result: await opts.create(tx),
      }));
      const service = new FinanceEntriesService(
        {} as PrismaService,
        {
          executeCreate,
        } as unknown as IdempotencyService,
      );
      // 0.1 + 0.2 + ... soma exata com Decimal: 100.10 + 100.20 + 99.70 = 300.00
      const dto = baseDto({
        amount: '300.00',
        installments: [
          { number: 1, amount: '100.10', dueDate: '2027-01-10T00:00:00.000Z' },
          { number: 2, amount: '100.20', dueDate: '2027-02-10T00:00:00.000Z' },
          { number: 3, amount: '99.70', dueDate: '2027-03-10T00:00:00.000Z' },
        ],
      });
      await service.createIdempotent(tenantId, dto, {}, 'user-1');

      expect(tx.financeEntry.create).toHaveBeenCalledTimes(1);
      const entryData = tx.financeEntry.create.mock.calls[0][0].data as {
        recurrence: unknown;
        amount: Prisma.Decimal;
      };
      expect(entryData.recurrence).toBe(FinanceRecurrence.INSTALLMENTS);
      expect(entryData.amount).toBeInstanceOf(Prisma.Decimal);
      expect(entryData.amount.toFixed(2)).toBe('300.00');

      const createdInstallments = tx.financeInstallment.createMany.mock.calls[0][0].data;
      expect(createdInstallments).toHaveLength(3);
      createdInstallments.forEach((i: { amount: Prisma.Decimal }) =>
        expect(i.amount).toBeInstanceOf(Prisma.Decimal),
      );
      const sum = createdInstallments.reduce(
        (acc: Prisma.Decimal, i: { amount: Prisma.Decimal }) => acc.plus(i.amount),
        new Prisma.Decimal(0),
      );
      expect(sum.toFixed(2)).toBe('300.00');
    });

    it('bloqueia categoria inativa do plano de contas', async () => {
      const tx = makeTx();
      tx.financeChartAccount.findFirst.mockResolvedValue({ active: false });
      const executeCreate = jest.fn(async (opts: { create: (t: unknown) => Promise<unknown> }) => ({
        outcome: 'created',
        result: await opts.create(tx),
      }));
      const service = new FinanceEntriesService(
        {} as PrismaService,
        {
          executeCreate,
        } as unknown as IdempotencyService,
      );
      await expect(service.createIdempotent(tenantId, baseDto())).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });
  });

  describe('enrich — estado derivado e valor líquido', () => {
    const service = new FinanceEntriesService(
      {} as PrismaService,
      {
        executeCreate: jest.fn(),
      } as unknown as IdempotencyService,
    );

    function entry(over: Record<string, unknown> = {}) {
      return {
        id: 'e',
        amount: new Prisma.Decimal('100.10'),
        discount: new Prisma.Decimal('0.20'),
        interestFine: new Prisma.Decimal('0'),
        status: FinanceEntryStatus.OPEN,
        dueDate: new Date(Date.now() + 86400000),
        installments: [],
        ...over,
      } as never;
    }

    it('OPEN quando futuro e sem baixa', () => {
      expect(service.enrich(entry()).paymentState).toBe('OPEN');
    });

    it('OVERDUE quando vencido e ainda aberto', () => {
      expect(service.enrich(entry({ dueDate: new Date(Date.now() - 86400000) })).paymentState).toBe(
        'OVERDUE',
      );
    });

    it('CANCELLED não vira OVERDUE mesmo vencido', () => {
      const e = entry({
        status: FinanceEntryStatus.CANCELLED,
        dueDate: new Date(Date.now() - 86400000),
      });
      expect(service.enrich(e).paymentState).toBe('CANCELLED');
    });

    it('valor líquido = amount - discount + interestFine (Decimal, 2 casas)', () => {
      expect(service.enrich(entry()).netAmount).toBe('99.90');
    });
  });
});
