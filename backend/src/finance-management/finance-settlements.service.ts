import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import {
  AuditAction,
  FinanceEntry,
  FinanceEntryStatus,
  FinanceInstallment,
  FinanceSettlement,
  PaymentMethod,
  Prisma,
  UserRole,
} from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  assertCurrentActorRole,
  IdempotencyAttempt,
  IdempotencyService,
  IdempotentResult,
} from '../idempotency/idempotency.service';
import { ReverseSettlementDto, SettleEntryDto } from './dto/finance-settlement.dto';
import { parseMoney } from './finance-money';
import { writeFinanceAudit } from './finance-audit';
import { CARD_METHODS, simulateCardFee } from './finance-card-fee-rules.service';

const DEST_REQUIRED_METHODS: PaymentMethod[] = [PaymentMethod.PIX, PaymentMethod.BANK_TRANSFER];

type EntryWithRelations = FinanceEntry & {
  installments: FinanceInstallment[];
  settlements: FinanceSettlement[];
};

interface ResolvedFee {
  feeAmount: Prisma.Decimal;
  netAmount: Prisma.Decimal;
  cardFeeRuleId?: string;
  cardBrand?: string;
  cardInstallments?: number;
  expectedSettlementDate?: Date;
}

interface SettlementView {
  settlement: FinanceSettlement;
  entryId: string;
  entryStatus: FinanceEntryStatus;
}

/**
 * Baixas (Spec 071 fatia 3a): baixa total/parcial de lançamento ou parcela,
 * com forma de pagamento e conta/caixa, taxa/líquido de maquininha e estorno
 * que não apaga. Estado do lançamento/parcela é DERIVADO das baixas ativas
 * (OPEN→PARTIAL→SETTLED; OVERDUE nunca é gravado). Idempotência reusa o núcleo
 * (lock da linha + reautorização atual); auditoria antes/depois via
 * metadata.action (SETTLE/REVERSE). NÃO toca invoices/payments: recebível de
 * fatura é baixado pela fatura (integração na fatia 3b).
 */
@Injectable()
export class FinanceSettlementsService {
  private readonly idempotency: IdempotencyService;

  constructor(
    private readonly prisma: PrismaService,
    @Optional() idempotency?: IdempotencyService,
  ) {
    this.idempotency = idempotency ?? new IdempotencyService(prisma);
  }

  async listByEntry(tenantId: string, entryId: string) {
    const entry = await this.prisma.financeEntry.findFirst({
      where: { id: entryId, tenantId },
      select: { id: true },
    });
    if (!entry) throw new NotFoundException(`Lançamento ${entryId} não encontrado`);
    const rows = await this.prisma.financeSettlement.findMany({
      where: { tenantId, entryId },
      orderBy: { settledAt: 'asc' },
    });
    return rows.map((r) => this.present(r));
  }

  async settle(
    tenantId: string,
    entryId: string,
    dto: SettleEntryDto,
    attempt: IdempotencyAttempt = {},
    actorId?: string,
  ): Promise<IdempotentResult<Record<string, unknown>>> {
    const amount = parseMoney(dto.amount, 'amount');
    if (amount.lessThanOrEqualTo(0))
      throw new BadRequestException('Valor da baixa deve ser maior que zero');
    if (DEST_REQUIRED_METHODS.includes(dto.method) && !dto.destinationAccount?.trim())
      throw new BadRequestException('destinationAccount é obrigatório para PIX/transferência');
    if (dto.card && !CARD_METHODS.includes(dto.method))
      throw new BadRequestException('Dados de cartão só se aplicam a CREDIT_CARD/DEBIT_CARD');

    const out = await this.idempotency.execute<SettlementView>({
      tenantId,
      actorType: 'user',
      actorId: attempt.actorId,
      operationId: 'finance.settlement.create',
      key: attempt.idempotencyKey,
      fingerprintPayload: { entryId, dto },
      authorizeReplay: async (tx) => {
        if (attempt.actorId)
          await assertCurrentActorRole(tx, tenantId, attempt.actorId, [
            UserRole.ADMIN,
            UserRole.MANAGER,
          ]);
      },
      replay: (tx, record) => this.reload(tx, tenantId, record.resource_id),
      execute: async (tx) => {
        const view = await this.doSettle(tx, tenantId, entryId, dto, amount, actorId);
        return {
          result: view,
          status: 201,
          resourceType: 'finance_settlement',
          resourceId: view.settlement.id,
        };
      },
    });
    return {
      ...out,
      result: { ...this.present(out.result.settlement), entryStatus: out.result.entryStatus },
    };
  }

  async reverse(
    tenantId: string,
    settlementId: string,
    dto: ReverseSettlementDto,
    attempt: IdempotencyAttempt = {},
    actorId?: string,
  ): Promise<IdempotentResult<Record<string, unknown>>> {
    const out = await this.idempotency.execute<SettlementView>({
      tenantId,
      actorType: 'user',
      actorId: attempt.actorId,
      operationId: 'finance.settlement.reverse',
      key: attempt.idempotencyKey,
      fingerprintPayload: { settlementId },
      authorizeReplay: async (tx) => {
        if (attempt.actorId)
          await assertCurrentActorRole(tx, tenantId, attempt.actorId, [UserRole.ADMIN]);
      },
      replay: (tx, record) => this.reload(tx, tenantId, record.resource_id),
      execute: async (tx) => {
        const view = await this.doReverse(tx, tenantId, settlementId, dto, actorId);
        return {
          result: view,
          status: 200,
          resourceType: 'finance_settlement',
          resourceId: settlementId,
        };
      },
    });
    return {
      ...out,
      result: { ...this.present(out.result.settlement), entryStatus: out.result.entryStatus },
    };
  }

  // ─── operações (dentro da transação do núcleo de idempotência) ──────────────

  private async doSettle(
    tx: Prisma.TransactionClient,
    tenantId: string,
    entryId: string,
    dto: SettleEntryDto,
    amount: Prisma.Decimal,
    actorId?: string,
  ): Promise<SettlementView> {
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM finance_entries WHERE id = ${entryId} AND tenant_id = ${tenantId} FOR UPDATE`;
    if (locked.length === 0) throw new NotFoundException(`Lançamento ${entryId} não encontrado`);

    const entry = (await tx.financeEntry.findFirst({
      where: { id: entryId, tenantId },
      include: { installments: { orderBy: { number: 'asc' } }, settlements: true },
    })) as EntryWithRelations;

    if (entry.status === FinanceEntryStatus.CANCELLED)
      throw new ConflictException('Lançamento cancelado não aceita baixa');
    if (entry.originType === 'INVOICE')
      throw new ConflictException(
        'Recebível de fatura: baixe pela fatura (integração proposta/OS/fatura é a fatia 3b)',
      );

    await this.assertAccount(tx, tenantId, dto.accountId);

    const hasInstallments = entry.installments.length > 0;
    let installment: FinanceInstallment | undefined;
    if (hasInstallments) {
      if (!dto.installmentId)
        throw new BadRequestException('Lançamento parcelado: informe a parcela (installmentId)');
      installment = entry.installments.find((i) => i.id === dto.installmentId);
      if (!installment) throw new BadRequestException('Parcela não pertence a este lançamento');
      if (installment.status === FinanceEntryStatus.CANCELLED)
        throw new ConflictException('Parcela cancelada não aceita baixa');
    } else if (dto.installmentId) {
      throw new BadRequestException('Lançamento sem parcelas não aceita installmentId');
    }

    const owed = installment
      ? installment.amount
      : Prisma.Decimal.max(
          entry.amount.minus(entry.discount).plus(entry.interestFine),
          new Prisma.Decimal(0),
        );
    const settledSum = entry.settlements
      .filter((s) => !s.reversed)
      .filter((s) => (installment ? s.installmentId === installment.id : s.installmentId === null))
      .reduce((acc, s) => acc.plus(s.amount), new Prisma.Decimal(0));
    const remaining = owed.minus(settledSum);
    if (remaining.lessThanOrEqualTo(0)) throw new ConflictException('Alvo já quitado');
    if (amount.greaterThan(remaining))
      throw new BadRequestException(
        `Baixa (${amount.toFixed(2)}) excede o saldo restante (${remaining.toFixed(2)})`,
      );

    const settledAt = dto.settledAt ? new Date(dto.settledAt) : new Date();
    const fee = await this.resolveFee(tx, tenantId, dto, amount, settledAt);

    const settlement = await tx.financeSettlement.create({
      data: {
        tenantId,
        entryId,
        installmentId: installment?.id ?? null,
        accountId: dto.accountId,
        amount,
        method: dto.method,
        destinationAccount: dto.destinationAccount?.trim() || null,
        feeAmount: fee.feeAmount,
        netAmount: fee.netAmount,
        cardFeeRuleId: fee.cardFeeRuleId ?? null,
        cardBrand: fee.cardBrand ?? null,
        cardInstallments: fee.cardInstallments ?? null,
        expectedSettlementDate: fee.expectedSettlementDate ?? null,
        reference: dto.reference ?? null,
        settledAt,
        createdById: actorId ?? null,
      },
    });

    const statuses = await this.recomputeStatuses(tx, tenantId, entry, installment);

    await writeFinanceAudit(tx, {
      tenantId,
      actorId,
      action: AuditAction.UPDATE,
      metaAction: 'SETTLE',
      entityType: 'finance_settlement',
      entityId: settlement.id,
      before: {
        target: installment ? `installment:${installment.number}` : 'entry',
        remainingBefore: remaining.toFixed(2),
      },
      after: {
        ...this.settlementSnapshot(settlement),
        entryStatus: statuses.entryStatus,
        installmentStatus: statuses.installmentStatus ?? null,
      },
    });

    return { settlement, entryId, entryStatus: statuses.entryStatus };
  }

  private async doReverse(
    tx: Prisma.TransactionClient,
    tenantId: string,
    settlementId: string,
    dto: ReverseSettlementDto,
    actorId?: string,
  ): Promise<SettlementView> {
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM finance_settlements WHERE id = ${settlementId} AND tenant_id = ${tenantId} FOR UPDATE`;
    if (locked.length === 0) throw new NotFoundException(`Baixa ${settlementId} não encontrada`);
    const current = await tx.financeSettlement.findFirst({ where: { id: settlementId, tenantId } });
    if (!current) throw new NotFoundException(`Baixa ${settlementId} não encontrada`);

    if (current.reversed) {
      const e = await tx.financeEntry.findFirst({
        where: { id: current.entryId, tenantId },
        select: { status: true },
      });
      return {
        settlement: current,
        entryId: current.entryId,
        entryStatus: e?.status ?? FinanceEntryStatus.OPEN,
      };
    }

    const reversedAt = new Date();
    await tx.financeSettlement.updateMany({
      where: { id: settlementId, tenantId, reversed: false },
      data: { reversed: true, reversedAt, reversedById: actorId ?? null },
    });
    const after = (await tx.financeSettlement.findFirst({
      where: { id: settlementId, tenantId },
    })) as FinanceSettlement;

    const entry = (await tx.financeEntry.findFirst({
      where: { id: current.entryId, tenantId },
      include: { installments: { orderBy: { number: 'asc' } }, settlements: true },
    })) as EntryWithRelations;
    const installment = current.installmentId
      ? entry.installments.find((i) => i.id === current.installmentId)
      : undefined;
    const statuses = await this.recomputeStatuses(tx, tenantId, entry, installment);

    await writeFinanceAudit(tx, {
      tenantId,
      actorId,
      action: AuditAction.UPDATE,
      metaAction: 'REVERSE',
      entityType: 'finance_settlement',
      entityId: settlementId,
      before: this.settlementSnapshot(current),
      after: {
        ...this.settlementSnapshot(after),
        reason: dto.reason ?? null,
        entryStatus: statuses.entryStatus,
      },
    });

    return { settlement: after, entryId: current.entryId, entryStatus: statuses.entryStatus };
  }

  /**
   * Recalcula o estado do lançamento e das parcelas a partir das baixas ATIVAS
   * (estornadas não contam). Nunca grava OVERDUE (derivado por vencimento) nem
   * ressuscita CANCELLED.
   */
  private async recomputeStatuses(
    tx: Prisma.TransactionClient,
    tenantId: string,
    entry: EntryWithRelations,
    installment?: FinanceInstallment,
  ): Promise<{ entryStatus: FinanceEntryStatus; installmentStatus?: FinanceEntryStatus }> {
    const settlements = await tx.financeSettlement.findMany({
      where: { tenantId, entryId: entry.id, reversed: false },
    });
    const sumFor = (installmentId: string | null) =>
      settlements
        .filter((s) => s.installmentId === installmentId)
        .reduce((acc, s) => acc.plus(s.amount), new Prisma.Decimal(0));

    const derive = (paid: Prisma.Decimal, owed: Prisma.Decimal): FinanceEntryStatus => {
      if (owed.greaterThan(0) && paid.greaterThanOrEqualTo(owed)) return FinanceEntryStatus.SETTLED;
      if (paid.greaterThan(0)) return FinanceEntryStatus.PARTIAL;
      return FinanceEntryStatus.OPEN;
    };

    if (entry.installments.length > 0) {
      let installmentStatus: FinanceEntryStatus | undefined;
      const statuses: FinanceEntryStatus[] = [];
      for (const inst of entry.installments) {
        if (inst.status === FinanceEntryStatus.CANCELLED) {
          statuses.push(inst.status);
          continue;
        }
        const st = derive(sumFor(inst.id), inst.amount);
        if (st !== inst.status) {
          await tx.financeInstallment.updateMany({
            where: { id: inst.id, tenantId },
            data: { status: st },
          });
        }
        statuses.push(st);
        if (installment && inst.id === installment.id) installmentStatus = st;
      }
      const considered = statuses.filter((s) => s !== FinanceEntryStatus.CANCELLED);
      const entryStatus =
        considered.length > 0 && considered.every((s) => s === FinanceEntryStatus.SETTLED)
          ? FinanceEntryStatus.SETTLED
          : considered.some(
                (s) => s === FinanceEntryStatus.SETTLED || s === FinanceEntryStatus.PARTIAL,
              )
            ? FinanceEntryStatus.PARTIAL
            : FinanceEntryStatus.OPEN;
      await this.applyEntryStatus(tx, tenantId, entry, entryStatus);
      return { entryStatus, installmentStatus };
    }

    const owed = Prisma.Decimal.max(
      entry.amount.minus(entry.discount).plus(entry.interestFine),
      new Prisma.Decimal(0),
    );
    const entryStatus = derive(sumFor(null), owed);
    await this.applyEntryStatus(tx, tenantId, entry, entryStatus);
    return { entryStatus };
  }

  private async applyEntryStatus(
    tx: Prisma.TransactionClient,
    tenantId: string,
    entry: EntryWithRelations,
    status: FinanceEntryStatus,
  ): Promise<void> {
    if (entry.status === FinanceEntryStatus.CANCELLED) return;
    if (entry.status === status) return;
    await tx.financeEntry.updateMany({ where: { id: entry.id, tenantId }, data: { status } });
  }

  private async resolveFee(
    tx: Prisma.TransactionClient,
    tenantId: string,
    dto: SettleEntryDto,
    amount: Prisma.Decimal,
    settledAt: Date,
  ): Promise<ResolvedFee> {
    if (dto.card) {
      const rule = await tx.financeCardFeeRule.findFirst({
        where: {
          tenantId,
          brand: dto.card.brand.trim(),
          method: dto.method,
          installments: dto.card.installments,
          active: true,
        },
      });
      if (!rule)
        throw new BadRequestException('Sem regra de taxa ativa para essa bandeira/método/parcelas');
      const sim = simulateCardFee(amount, rule.feePercent, rule.settlementDays, settledAt);
      return {
        feeAmount: sim.feeAmount,
        netAmount: sim.netAmount,
        cardFeeRuleId: rule.id,
        cardBrand: rule.brand,
        cardInstallments: rule.installments,
        expectedSettlementDate: sim.expectedSettlementDate,
      };
    }
    if (dto.feeAmount !== undefined) {
      const fee = parseMoney(dto.feeAmount, 'feeAmount');
      if (fee.greaterThan(amount))
        throw new BadRequestException('Taxa não pode exceder o valor da baixa');
      return { feeAmount: fee, netAmount: amount.minus(fee) };
    }
    return { feeAmount: new Prisma.Decimal(0), netAmount: amount };
  }

  private async assertAccount(
    tx: Prisma.TransactionClient,
    tenantId: string,
    accountId: string,
  ): Promise<void> {
    const row = await tx.financeAccount.findFirst({
      where: { id: accountId, tenantId },
      select: { active: true },
    });
    if (!row) throw new BadRequestException('Conta/caixa inexistente');
    if (!row.active) throw new BadRequestException('Conta/caixa inativa');
  }

  private async reload(
    tx: Prisma.TransactionClient,
    tenantId: string,
    settlementId: string | null,
  ): Promise<SettlementView> {
    if (!settlementId) throw new NotFoundException('Baixa não encontrada no replay');
    const s = await tx.financeSettlement.findFirst({ where: { id: settlementId, tenantId } });
    if (!s) throw new NotFoundException('Baixa criada nesta tentativa não existe mais');
    const entry = await tx.financeEntry.findFirst({
      where: { id: s.entryId, tenantId },
      select: { status: true },
    });
    return {
      settlement: s,
      entryId: s.entryId,
      entryStatus: entry?.status ?? FinanceEntryStatus.OPEN,
    };
  }

  private present(s: FinanceSettlement) {
    return {
      ...s,
      amount: s.amount.toFixed(2),
      feeAmount: s.feeAmount.toFixed(2),
      netAmount: s.netAmount.toFixed(2),
    };
  }

  private settlementSnapshot(s: FinanceSettlement): Record<string, unknown> {
    return {
      entryId: s.entryId,
      installmentId: s.installmentId,
      accountId: s.accountId,
      amount: s.amount.toFixed(2),
      method: s.method,
      feeAmount: s.feeAmount.toFixed(2),
      netAmount: s.netAmount.toFixed(2),
      cardBrand: s.cardBrand,
      cardInstallments: s.cardInstallments,
      reversed: s.reversed,
    };
  }
}
