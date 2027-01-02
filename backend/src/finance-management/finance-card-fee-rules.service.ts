import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AuditAction, FinanceCardFeeRule, PaymentMethod, Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { parseMoney } from './finance-money';
import { writeFinanceAudit } from './finance-audit';
import {
  CreateCardFeeRuleDto,
  ListCardFeeRulesQueryDto,
  SimulateCardFeeDto,
  UpdateCardFeeRuleDto,
} from './dto/finance-card-fee-rule.dto';

export const CARD_METHODS: PaymentMethod[] = [PaymentMethod.CREDIT_CARD, PaymentMethod.DEBIT_CARD];

/** Arredondamento financeiro (meio-para-cima) em 2 casas, sem float. */
export function roundMoney(value: Prisma.Decimal): Prisma.Decimal {
  return value.toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
}

export interface CardFeeSimulation {
  gross: string;
  feePercent: string;
  feeAmount: string;
  netAmount: string;
  settlementDays: number;
  expectedSettlementDate: string;
}

/**
 * Simulação pura da maquininha (Spec 071 RF-04), calculada no backend:
 * taxa = round(bruto × fee%/100, 2); líquido = bruto − taxa; data prevista =
 * baixa + settlement_days corridos. Sem float, sem persistência.
 */
export function simulateCardFee(
  amount: Prisma.Decimal,
  feePercent: Prisma.Decimal,
  settlementDays: number,
  from: Date,
): { feeAmount: Prisma.Decimal; netAmount: Prisma.Decimal; expectedSettlementDate: Date } {
  const feeAmount = roundMoney(amount.mul(feePercent).div(100));
  const netAmount = amount.minus(feeAmount);
  const expectedSettlementDate = new Date(from.getTime());
  expectedSettlementDate.setUTCDate(expectedSettlementDate.getUTCDate() + settlementDays);
  return { feeAmount, netAmount, expectedSettlementDate };
}

/**
 * Taxas de maquininha por bandeira × método × parcelas (Spec 071 fatia 3a).
 * CRUD gated por FIN_MANAGE_ACCOUNTS (ADMIN); simulação por FIN_VIEW. Regra
 * usada em baixa não se exclui — só inativa. Taxas reais as cadastra Carlos.
 */
@Injectable()
export class FinanceCardFeeRulesService {
  constructor(private readonly prisma: PrismaService) {}

  async findAll(tenantId: string, query: ListCardFeeRulesQueryDto = {}) {
    const where: Prisma.FinanceCardFeeRuleWhereInput = { tenantId };
    if (query.method) where.method = query.method;
    if (query.brand) where.brand = query.brand;
    if (query.active !== undefined) where.active = query.active;
    const rows = await this.prisma.financeCardFeeRule.findMany({
      where,
      orderBy: [{ brand: 'asc' }, { method: 'asc' }, { installments: 'asc' }],
    });
    return rows.map((r) => this.present(r));
  }

  async create(tenantId: string, dto: CreateCardFeeRuleDto, actorId?: string) {
    this.assertCardMethod(dto.method);
    const feePercent = this.parsePercent(dto.feePercent);
    try {
      return await this.prisma.withTenant(tenantId, async (tx) => {
        const rule = await tx.financeCardFeeRule.create({
          data: {
            tenantId,
            brand: dto.brand.trim(),
            method: dto.method,
            installments: dto.installments,
            feePercent,
            settlementDays: dto.settlementDays,
            active: dto.active ?? true,
            createdById: actorId ?? null,
          },
        });
        await writeFinanceAudit(tx, {
          tenantId,
          actorId,
          action: AuditAction.CREATE,
          entityType: 'finance_card_fee_rule',
          entityId: rule.id,
          before: null,
          after: this.snapshot(rule),
        });
        return this.present(rule);
      });
    } catch (e) {
      throw this.mapUnique(e);
    }
  }

  async update(tenantId: string, id: string, dto: UpdateCardFeeRuleDto, actorId?: string) {
    if (dto.method) this.assertCardMethod(dto.method);
    const feePercent = dto.feePercent !== undefined ? this.parsePercent(dto.feePercent) : undefined;
    return this.prisma.withTenant(tenantId, async (tx) => {
      const current = await tx.financeCardFeeRule.findFirst({ where: { id, tenantId } });
      if (!current) throw new NotFoundException(`Regra de taxa ${id} não encontrada`);
      try {
        await tx.financeCardFeeRule.updateMany({
          where: { id, tenantId },
          data: {
            brand: dto.brand?.trim(),
            method: dto.method,
            installments: dto.installments,
            feePercent,
            settlementDays: dto.settlementDays,
            active: dto.active,
          },
        });
      } catch (e) {
        throw this.mapUnique(e);
      }
      const after = await tx.financeCardFeeRule.findFirst({ where: { id, tenantId } });
      await writeFinanceAudit(tx, {
        tenantId,
        actorId,
        action: AuditAction.UPDATE,
        entityType: 'finance_card_fee_rule',
        entityId: id,
        before: this.snapshot(current),
        after: after ? this.snapshot(after) : null,
      });
      return this.present(after as FinanceCardFeeRule);
    });
  }

  async simulate(tenantId: string, dto: SimulateCardFeeDto): Promise<CardFeeSimulation> {
    this.assertCardMethod(dto.method);
    const amount = parseMoney(dto.amount, 'amount');
    const rule = await this.prisma.financeCardFeeRule.findFirst({
      where: {
        tenantId,
        brand: dto.brand.trim(),
        method: dto.method,
        installments: dto.installments,
        active: true,
      },
    });
    if (!rule) {
      throw new NotFoundException('Sem regra de taxa ativa para essa bandeira/método/parcelas');
    }
    const sim = simulateCardFee(amount, rule.feePercent, rule.settlementDays, new Date());
    return {
      gross: amount.toFixed(2),
      feePercent: rule.feePercent.toFixed(2),
      feeAmount: sim.feeAmount.toFixed(2),
      netAmount: sim.netAmount.toFixed(2),
      settlementDays: rule.settlementDays,
      expectedSettlementDate: sim.expectedSettlementDate.toISOString(),
    };
  }

  // ─── regras ───────────────────────────────────────────────────────────────

  private assertCardMethod(method: PaymentMethod): void {
    if (!CARD_METHODS.includes(method)) {
      throw new BadRequestException('Regra de taxa só vale para CREDIT_CARD ou DEBIT_CARD');
    }
  }

  private parsePercent(value: string): Prisma.Decimal {
    const p = new Prisma.Decimal(value);
    if (p.lessThan(0) || p.greaterThan(100)) {
      throw new BadRequestException('feePercent fora do intervalo 0..100');
    }
    return p;
  }

  private mapUnique(e: unknown): unknown {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
      return new ConflictException('Já existe regra para essa bandeira/método/parcelas');
    }
    return e;
  }

  private present(rule: FinanceCardFeeRule) {
    return { ...rule, feePercent: rule.feePercent.toFixed(2) };
  }

  private snapshot(rule: FinanceCardFeeRule): Record<string, unknown> {
    return {
      brand: rule.brand,
      method: rule.method,
      installments: rule.installments,
      feePercent: rule.feePercent.toFixed(2),
      settlementDays: rule.settlementDays,
      active: rule.active,
    };
  }
}
