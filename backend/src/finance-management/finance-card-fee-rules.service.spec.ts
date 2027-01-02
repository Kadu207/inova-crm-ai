import 'reflect-metadata';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { PaymentMethod, Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  FinanceCardFeeRulesService,
  roundMoney,
  simulateCardFee,
} from './finance-card-fee-rules.service';
import { CreateCardFeeRuleDto, SimulateCardFeeDto } from './dto/finance-card-fee-rule.dto';

const tenantId = 'tenant-1';
const D = (v: string) => new Prisma.Decimal(v);

describe('simulateCardFee / roundMoney (simulação pura da maquininha)', () => {
  it('arredonda a taxa meio-para-cima em 2 casas, sem float', () => {
    // 99.99 × 2.50% = 2.499750 → HALF_UP → 2.50; líquido = 97.49
    const sim = simulateCardFee(D('99.99'), D('2.50'), 30, new Date('2027-01-02T00:00:00.000Z'));
    expect(sim.feeAmount.toFixed(2)).toBe('2.50');
    expect(sim.netAmount.toFixed(2)).toBe('97.49');
    expect(sim.feeAmount).toBeInstanceOf(Prisma.Decimal);
  });

  it('líquido = bruto − taxa (caso exato)', () => {
    const sim = simulateCardFee(D('100.00'), D('2.00'), 1, new Date('2027-01-02T00:00:00.000Z'));
    expect(sim.feeAmount.toFixed(2)).toBe('2.00');
    expect(sim.netAmount.toFixed(2)).toBe('98.00');
  });

  it('data prevista = baixa + settlement_days corridos (UTC)', () => {
    const from = new Date('2027-01-02T12:00:00.000Z');
    expect(
      simulateCardFee(D('10.00'), D('1.00'), 30, from).expectedSettlementDate.toISOString(),
    ).toBe('2027-02-01T12:00:00.000Z');
    // settlement_days = 0 → mesma data
    expect(
      simulateCardFee(D('10.00'), D('1.00'), 0, from).expectedSettlementDate.toISOString(),
    ).toBe(from.toISOString());
  });

  it('roundMoney é HALF_UP em 2 casas', () => {
    expect(roundMoney(D('2.495')).toFixed(2)).toBe('2.50');
    expect(roundMoney(D('2.494')).toFixed(2)).toBe('2.49');
  });
});

describe('DTOs de maquininha (dinheiro/porcentagem como string, sem float)', () => {
  it('CreateCardFeeRuleDto: rejeita feePercent com ≠2 casas e method não-cartão; aceita válido', async () => {
    const base = {
      brand: 'VISA',
      method: PaymentMethod.CREDIT_CARD,
      installments: 1,
      settlementDays: 30,
    };
    for (const feePercent of ['2.5', '2', '2.555', 2.5]) {
      const errors = await validate(plainToInstance(CreateCardFeeRuleDto, { ...base, feePercent }));
      expect(errors.some((e) => e.property === 'feePercent')).toBe(true);
    }
    const badMethod = await validate(
      plainToInstance(CreateCardFeeRuleDto, {
        ...base,
        method: PaymentMethod.PIX,
        feePercent: '2.50',
      }),
    );
    expect(badMethod.some((e) => e.property === 'method')).toBe(false); // IsEnum passa (PIX é enum válido); regra de negócio barra no service
    const ok = await validate(
      plainToInstance(CreateCardFeeRuleDto, { ...base, feePercent: '2.50' }),
    );
    expect(ok).toEqual([]);
  });

  it('SimulateCardFeeDto: amount precisa ser string decimal de 2 casas', async () => {
    const base = { brand: 'VISA', method: PaymentMethod.DEBIT_CARD, installments: 1 };
    for (const amount of [100, '100', '100.0', '100.000']) {
      const errors = await validate(plainToInstance(SimulateCardFeeDto, { ...base, amount }));
      expect(errors.some((e) => e.property === 'amount')).toBe(true);
    }
    expect(
      await validate(plainToInstance(SimulateCardFeeDto, { ...base, amount: '100.00' })),
    ).toEqual([]);
  });
});

describe('FinanceCardFeeRulesService — regras de negócio', () => {
  it('bloqueia método não-cartão antes de tocar o banco', async () => {
    const service = new FinanceCardFeeRulesService({} as PrismaService);
    await expect(
      service.create(tenantId, {
        brand: 'VISA',
        method: PaymentMethod.PIX,
        installments: 1,
        feePercent: '2.50',
        settlementDays: 30,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('recusa feePercent fora de 0..100 antes de tocar o banco', async () => {
    const service = new FinanceCardFeeRulesService({} as PrismaService);
    await expect(
      service.create(tenantId, {
        brand: 'VISA',
        method: PaymentMethod.CREDIT_CARD,
        installments: 1,
        feePercent: '150.00',
        settlementDays: 30,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('cria regra com feePercent em Decimal, grava createdById e audita', async () => {
    const tx = {
      financeCardFeeRule: {
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({
          id: 'rule-1',
          active: true,
          ...data,
        })),
      },
      auditLog: { create: jest.fn().mockResolvedValue({ id: 'audit-1' }) },
    };
    const prisma = {
      withTenant: jest.fn((_t: string, fn: (tx: unknown) => unknown) => fn(tx)),
    } as unknown as PrismaService;
    const service = new FinanceCardFeeRulesService(prisma);

    const dto: CreateCardFeeRuleDto = {
      brand: '  VISA  ',
      method: PaymentMethod.CREDIT_CARD,
      installments: 3,
      feePercent: '3.19',
      settlementDays: 30,
    };
    const result = await service.create(tenantId, dto, 'admin-1');

    const data = tx.financeCardFeeRule.create.mock.calls[0][0].data as {
      brand: string;
      feePercent: Prisma.Decimal;
      createdById: string;
    };
    expect(data.brand).toBe('VISA'); // trim
    expect(data.feePercent).toBeInstanceOf(Prisma.Decimal);
    expect(data.createdById).toBe('admin-1');
    expect(result.feePercent).toBe('3.19'); // apresentado como string 2 casas

    const audit = tx.auditLog.create.mock.calls[0][0].data as {
      entityType: string;
      metadata: { after: { feePercent: string } };
    };
    expect(audit.entityType).toBe('finance_card_fee_rule');
    expect(audit.metadata.after.feePercent).toBe('3.19');
  });

  it('duplicata (P2002) vira 409 Conflict', async () => {
    const tx = {
      financeCardFeeRule: {
        create: jest.fn(async () => {
          throw new Prisma.PrismaClientKnownRequestError('dup', {
            code: 'P2002',
            clientVersion: '7.10.1',
          });
        }),
      },
      auditLog: { create: jest.fn() },
    };
    const prisma = {
      withTenant: jest.fn((_t: string, fn: (tx: unknown) => unknown) => fn(tx)),
    } as unknown as PrismaService;
    const service = new FinanceCardFeeRulesService(prisma);
    await expect(
      service.create(tenantId, {
        brand: 'VISA',
        method: PaymentMethod.CREDIT_CARD,
        installments: 1,
        feePercent: '2.50',
        settlementDays: 30,
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('findAll aplica filtro active quando informado', async () => {
    const findMany = jest.fn().mockResolvedValue([]);
    const prisma = {
      financeCardFeeRule: { findMany },
    } as unknown as PrismaService;
    const service = new FinanceCardFeeRulesService(prisma);
    await service.findAll(tenantId, { active: false });
    expect(findMany.mock.calls[0][0].where).toEqual({ tenantId, active: false });
  });
});
