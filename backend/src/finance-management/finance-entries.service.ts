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
  FinanceRecurrence,
  Prisma,
  UserRole,
} from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  IdempotencyAttempt,
  IdempotencyService,
  IdempotentResult,
} from '../idempotency/idempotency.service';
import {
  CreateFinanceEntryDto,
  ListFinanceEntriesQueryDto,
  UpdateFinanceEntryDto,
} from './dto/finance-entry.dto';
import { parseMoney } from './finance-money';
import { entrySnapshot, writeFinanceAudit } from './finance-audit';

export type FinanceEntryState = 'OPEN' | 'PARTIAL' | 'SETTLED' | 'OVERDUE' | 'CANCELLED';

type EntryWithInstallments = FinanceEntry & { installments: FinanceInstallment[] };

/**
 * Lançamentos a pagar/receber (Spec 071 fatia 2) — backbone do financeiro.
 * Dinheiro entra como string decimal e vira Decimal (sem float). Estado
 * OVERDUE é derivado por dueDate (status OPEN/PARTIAL vencido), inclusive
 * no filtro. Referências (plano/centro/conta/company/contact) são
 * validadas por tenant no create E no update; a FK composta
 * (tenant_id, id) no banco é a segunda trava. Baixas/parciais: fatia 3.
 */
@Injectable()
export class FinanceEntriesService {
  private readonly idempotency: IdempotencyService;

  constructor(
    private readonly prisma: PrismaService,
    @Optional() idempotency?: IdempotencyService,
  ) {
    this.idempotency = idempotency ?? new IdempotencyService(prisma);
  }

  async findAll(tenantId: string, query: ListFinanceEntriesQueryDto = {}) {
    const where: Prisma.FinanceEntryWhereInput = { tenantId };
    if (query.direction) where.direction = query.direction;
    if (query.chartAccountId) where.chartAccountId = query.chartAccountId;
    if (query.costCenterId) where.costCenterId = query.costCenterId;
    if (query.companyId) where.companyId = query.companyId;
    const dueDate: Prisma.DateTimeFilter = {
      ...(query.dueFrom ? { gte: new Date(query.dueFrom) } : {}),
      ...(query.dueTo ? { lte: new Date(query.dueTo) } : {}),
    };
    // OVERDUE não é gravado: é derivado (OPEN/PARTIAL com dueDate < agora),
    // igual ao paymentState do enrich. OPEN/PARTIAL no filtro excluem os
    // vencidos, para o filtro bater com o estado exibido.
    if (query.status === FinanceEntryStatus.OVERDUE) {
      where.status = { in: [FinanceEntryStatus.OPEN, FinanceEntryStatus.PARTIAL] };
      dueDate.lt = new Date();
    } else if (
      query.status === FinanceEntryStatus.OPEN ||
      query.status === FinanceEntryStatus.PARTIAL
    ) {
      where.status = query.status;
      dueDate.gte = dueDate.gte && dueDate.gte > new Date() ? dueDate.gte : new Date();
    } else if (query.status) {
      where.status = query.status;
    }
    if (Object.keys(dueDate).length > 0) where.dueDate = dueDate;
    const rows = await this.prisma.financeEntry.findMany({
      where,
      orderBy: { dueDate: 'asc' },
      include: { installments: { orderBy: { number: 'asc' } } },
    });
    return rows.map((r) => this.enrich(r as EntryWithInstallments));
  }

  async findOne(tenantId: string, id: string) {
    const entry = await this.prisma.financeEntry.findFirst({
      where: { id, tenantId },
      include: { installments: { orderBy: { number: 'asc' } } },
    });
    if (!entry) throw new NotFoundException(`Lançamento ${id} não encontrado`);
    return this.enrich(entry as EntryWithInstallments);
  }

  /** Classe C (spec 061): lançamento (+ parcelas) criado de forma idempotente. */
  async createIdempotent(
    tenantId: string,
    dto: CreateFinanceEntryDto,
    attempt: IdempotencyAttempt = {},
    createdById?: string,
  ): Promise<IdempotentResult<EntryWithInstallments>> {
    const recurrence = dto.installments?.length
      ? FinanceRecurrence.INSTALLMENTS
      : (dto.recurrence ?? FinanceRecurrence.NONE);
    const amount = parseMoney(dto.amount, 'amount');
    const discount = dto.discount !== undefined ? parseMoney(dto.discount, 'discount') : undefined;
    const interestFine =
      dto.interestFine !== undefined ? parseMoney(dto.interestFine, 'interestFine') : undefined;
    this.validateInstallments(dto, recurrence, amount);

    return this.idempotency.executeCreate<EntryWithInstallments>({
      tenantId,
      attempt,
      operationId: 'finance.entry.create',
      resourceType: 'finance_entry',
      fingerprintPayload: { dto },
      replayRoles: [UserRole.ADMIN, UserRole.MANAGER],
      create: async (tx) => {
        await this.assertRefs(tx, tenantId, dto);
        const entry = await tx.financeEntry.create({
          data: {
            tenantId,
            direction: dto.direction,
            description: dto.description,
            chartAccountId: dto.chartAccountId,
            costCenterId: dto.costCenterId ?? null,
            accountId: dto.accountId ?? null,
            companyId: dto.companyId ?? null,
            contactId: dto.contactId ?? null,
            amount,
            discount: discount ?? new Prisma.Decimal(0),
            interestFine: interestFine ?? new Prisma.Decimal(0),
            competenceDate: new Date(dto.competenceDate),
            dueDate: new Date(dto.dueDate),
            status: FinanceEntryStatus.OPEN,
            recurrence,
            createdById: createdById ?? null,
          },
        });
        if (dto.installments?.length) {
          await tx.financeInstallment.createMany({
            data: dto.installments.map((i) => ({
              tenantId,
              entryId: entry.id,
              number: i.number,
              amount: parseMoney(i.amount, 'installments.amount'),
              dueDate: new Date(i.dueDate),
              status: FinanceEntryStatus.OPEN,
            })),
          });
        }
        await writeFinanceAudit(tx, {
          tenantId,
          actorId: createdById,
          action: AuditAction.CREATE,
          entityType: 'finance_entry',
          entityId: entry.id,
          before: null,
          after: {
            ...entrySnapshot(entry),
            installments: (dto.installments ?? []).map((i) => ({
              number: i.number,
              amount: parseMoney(i.amount, 'installments.amount').toFixed(2),
              dueDate: new Date(i.dueDate).toISOString(),
            })),
          },
        });
        const withInstallments = await tx.financeEntry.findFirst({
          where: { id: entry.id, tenantId },
          include: { installments: { orderBy: { number: 'asc' } } },
        });
        return withInstallments as EntryWithInstallments;
      },
      reload: (tx, id) =>
        tx.financeEntry.findFirst({
          where: { id, tenantId },
          include: { installments: { orderBy: { number: 'asc' } } },
        }) as Promise<EntryWithInstallments | null>,
    });
  }

  async update(tenantId: string, id: string, dto: UpdateFinanceEntryDto, actorId?: string) {
    const amount = dto.amount !== undefined ? parseMoney(dto.amount, 'amount') : undefined;
    const discount = dto.discount !== undefined ? parseMoney(dto.discount, 'discount') : undefined;
    const interestFine =
      dto.interestFine !== undefined ? parseMoney(dto.interestFine, 'interestFine') : undefined;

    await this.prisma.withTenant(tenantId, async (tx) => {
      const current = await tx.financeEntry.findFirst({
        where: { id, tenantId },
        include: { installments: { orderBy: { number: 'asc' } } },
      });
      if (!current) throw new NotFoundException(`Lançamento ${id} não encontrado`);
      this.assertEditable(current.status);

      // Toda referência nova é validada por tenant também no update
      // (antes só o create validava company/contact — cross-tenant).
      if (dto.chartAccountId) await this.assertChartAccount(tx, tenantId, dto.chartAccountId);
      if (dto.costCenterId) await this.assertCostCenter(tx, tenantId, dto.costCenterId);
      if (dto.accountId) await this.assertAccount(tx, tenantId, dto.accountId);
      if (dto.companyId) await this.assertCompany(tx, tenantId, dto.companyId);
      if (dto.contactId) await this.assertContact(tx, tenantId, dto.contactId);

      const data: Prisma.FinanceEntryUncheckedUpdateManyInput = {
        description: dto.description,
        chartAccountId: dto.chartAccountId,
        costCenterId: dto.costCenterId === undefined ? undefined : dto.costCenterId,
        accountId: dto.accountId === undefined ? undefined : dto.accountId,
        companyId: dto.companyId === undefined ? undefined : dto.companyId,
        contactId: dto.contactId === undefined ? undefined : dto.contactId,
        amount,
        discount,
        interestFine,
        competenceDate: dto.competenceDate ? new Date(dto.competenceDate) : undefined,
        dueDate: dto.dueDate ? new Date(dto.dueDate) : undefined,
      };
      const result = await tx.financeEntry.updateMany({
        where: { id, tenantId, status: FinanceEntryStatus.OPEN },
        data,
      });
      if (result.count === 0) {
        throw new ConflictException('Lançamento mudou de estado; recarregue e tente de novo');
      }

      // Editar o valor de parcelado reconcilia as parcelas na mesma
      // transação (proporcional em centavos, resto na última), para a
      // soma das parcelas nunca divergir do total.
      let installmentsAfter: { number: number; amount: string }[] | undefined;
      if (
        amount !== undefined &&
        current.installments.length > 0 &&
        !amount.equals(current.amount)
      ) {
        installmentsAfter = await this.reconcileInstallments(tx, tenantId, current, amount);
      }

      const after = await tx.financeEntry.findFirst({ where: { id, tenantId } });
      await writeFinanceAudit(tx, {
        tenantId,
        actorId,
        action: AuditAction.UPDATE,
        entityType: 'finance_entry',
        entityId: id,
        before: {
          ...entrySnapshot(current),
          installments: current.installments.map((i) => ({
            number: i.number,
            amount: i.amount.toFixed(2),
          })),
        },
        after: {
          ...(after ? entrySnapshot(after) : {}),
          ...(installmentsAfter ? { installments: installmentsAfter } : {}),
        },
      });
    });
    return this.findOne(tenantId, id);
  }

  /** Cancela um lançamento ainda aberto (preserva histórico). */
  async cancel(tenantId: string, id: string, actorId?: string) {
    await this.prisma.withTenant(tenantId, async (tx) => {
      const current = await tx.financeEntry.findFirst({ where: { id, tenantId } });
      if (!current) throw new NotFoundException(`Lançamento ${id} não encontrado`);
      if (current.status === FinanceEntryStatus.CANCELLED) return;
      this.assertEditable(current.status);
      const result = await tx.financeEntry.updateMany({
        where: { id, tenantId, status: FinanceEntryStatus.OPEN },
        data: { status: FinanceEntryStatus.CANCELLED },
      });
      if (result.count === 0) {
        throw new ConflictException('Lançamento mudou de estado; recarregue e tente de novo');
      }
      await writeFinanceAudit(tx, {
        tenantId,
        actorId,
        action: AuditAction.UPDATE,
        entityType: 'finance_entry',
        entityId: id,
        before: entrySnapshot(current),
        after: entrySnapshot({ ...current, status: FinanceEntryStatus.CANCELLED }),
      });
    });
    return this.findOne(tenantId, id);
  }

  // ─── regras ───────────────────────────────────────────────────────────────

  /** PARTIAL/SETTLED/CANCELLED não editam nem cancelam (409). */
  private assertEditable(status: FinanceEntryStatus): void {
    if (status === FinanceEntryStatus.PARTIAL)
      throw new ConflictException(
        'Lançamento com baixa parcial não pode ser editado/cancelado; use estorno (fatia 3)',
      );
    if (status === FinanceEntryStatus.SETTLED)
      throw new ConflictException(
        'Lançamento quitado não pode ser editado/cancelado; use estorno (fatia 3)',
      );
    if (status === FinanceEntryStatus.CANCELLED)
      throw new ConflictException('Lançamento cancelado não pode ser editado/cancelado');
    if (status === FinanceEntryStatus.OVERDUE)
      throw new ConflictException('Estado OVERDUE é derivado e não é gravado');
  }

  /**
   * Reconcilia parcelas abertas ao novo total: proporcional em centavos
   * (floor), resto na última parcela. Parcela não-OPEN bloqueia (409) —
   * valor já baixado não se redistribui em silêncio.
   */
  private async reconcileInstallments(
    tx: Prisma.TransactionClient,
    tenantId: string,
    current: EntryWithInstallments,
    newAmount: Prisma.Decimal,
  ): Promise<{ number: number; amount: string }[]> {
    const installments = current.installments;
    if (installments.some((i) => i.status !== FinanceEntryStatus.OPEN)) {
      throw new ConflictException(
        'Parcelas já baixadas/parciais: valor do lançamento não pode ser redistribuído',
      );
    }
    const oldTotalCents = current.amount.mul(100);
    const newTotalCents = newAmount.mul(100);
    if (newTotalCents.lessThan(installments.length)) {
      throw new BadRequestException(
        'Novo valor é menor que 1 centavo por parcela; cancele e recrie o parcelamento',
      );
    }
    let allocated = new Prisma.Decimal(0);
    const shares = installments.map((installment, index) => {
      if (index === installments.length - 1) {
        return newTotalCents.minus(allocated);
      }
      const share = oldTotalCents.isZero()
        ? newTotalCents.div(installments.length).floor()
        : installment.amount.mul(100).mul(newTotalCents).div(oldTotalCents).floor();
      allocated = allocated.plus(share);
      return share;
    });
    const after: { number: number; amount: string }[] = [];
    for (const [index, installment] of installments.entries()) {
      const value = shares[index].div(100);
      await tx.financeInstallment.updateMany({
        where: { id: installment.id, tenantId, status: FinanceEntryStatus.OPEN },
        data: { amount: value },
      });
      after.push({ number: installment.number, amount: value.toFixed(2) });
    }
    return after;
  }

  private validateInstallments(
    dto: CreateFinanceEntryDto,
    recurrence: FinanceRecurrence,
    amount: Prisma.Decimal,
  ): void {
    if (recurrence === FinanceRecurrence.INSTALLMENTS) {
      if (!dto.installments?.length)
        throw new BadRequestException('Parcelamento exige a lista de parcelas');
      const numbers = dto.installments.map((i) => i.number);
      if (new Set(numbers).size !== numbers.length)
        throw new BadRequestException('Números de parcela duplicados');
      const sum = dto.installments.reduce((acc, i) => {
        const value = parseMoney(i.amount, 'installments.amount');
        if (value.lessThanOrEqualTo(0))
          throw new BadRequestException('Valor de parcela deve ser maior que zero');
        return acc.plus(value);
      }, new Prisma.Decimal(0));
      if (!sum.equals(amount))
        throw new BadRequestException(
          `Soma das parcelas (${sum.toFixed(2)}) difere do valor do lançamento (${amount.toFixed(2)})`,
        );
    } else if (dto.installments?.length) {
      throw new BadRequestException('Parcelas só são aceitas quando recurrence=INSTALLMENTS');
    }
  }

  private async assertRefs(
    tx: Prisma.TransactionClient,
    tenantId: string,
    dto: CreateFinanceEntryDto,
  ): Promise<void> {
    await this.assertChartAccount(tx, tenantId, dto.chartAccountId);
    if (dto.costCenterId) await this.assertCostCenter(tx, tenantId, dto.costCenterId);
    if (dto.accountId) await this.assertAccount(tx, tenantId, dto.accountId);
    if (dto.companyId) await this.assertCompany(tx, tenantId, dto.companyId);
    if (dto.contactId) await this.assertContact(tx, tenantId, dto.contactId);
  }

  private async assertCompany(
    tx: Prisma.TransactionClient,
    tenantId: string,
    companyId: string,
  ): Promise<void> {
    const company = await tx.company.findFirst({
      where: { id: companyId, tenantId },
      select: { id: true },
    });
    if (!company)
      throw new BadRequestException('Cliente/fornecedor (company) inexistente neste tenant');
  }

  private async assertContact(
    tx: Prisma.TransactionClient,
    tenantId: string,
    contactId: string,
  ): Promise<void> {
    const contact = await tx.contact.findFirst({
      where: { id: contactId, tenantId },
      select: { id: true },
    });
    if (!contact) throw new BadRequestException('Contato inexistente neste tenant');
  }

  private async assertChartAccount(
    tx: Prisma.TransactionClient,
    tenantId: string,
    chartAccountId: string,
  ): Promise<void> {
    const row = await tx.financeChartAccount.findFirst({
      where: { id: chartAccountId, tenantId },
      select: { active: true },
    });
    if (!row) throw new BadRequestException('Categoria do plano de contas inexistente');
    if (!row.active) throw new BadRequestException('Categoria inativa não aceita lançamento');
  }

  private async assertCostCenter(
    tx: Prisma.TransactionClient,
    tenantId: string,
    costCenterId: string,
  ): Promise<void> {
    const row = await tx.financeCostCenter.findFirst({
      where: { id: costCenterId, tenantId },
      select: { active: true },
    });
    if (!row) throw new BadRequestException('Centro de custo inexistente');
    if (!row.active) throw new BadRequestException('Centro de custo inativo');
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

  /** Estado derivado (OVERDUE por vencimento); valor líquido previsto. */
  enrich(entry: EntryWithInstallments) {
    const net = Prisma.Decimal.max(
      entry.amount.minus(entry.discount).plus(entry.interestFine),
      new Prisma.Decimal(0),
    );
    let state: FinanceEntryState;
    if (entry.status === FinanceEntryStatus.CANCELLED) state = 'CANCELLED';
    else if (entry.status === FinanceEntryStatus.SETTLED) state = 'SETTLED';
    else if (entry.dueDate.getTime() < Date.now()) state = 'OVERDUE';
    else if (entry.status === FinanceEntryStatus.PARTIAL) state = 'PARTIAL';
    else state = 'OPEN';
    return { ...entry, netAmount: net.toFixed(2), paymentState: state };
  }
}
