import { BadRequestException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import {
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

export type FinanceEntryState = 'OPEN' | 'PARTIAL' | 'SETTLED' | 'OVERDUE' | 'CANCELLED';

type EntryWithInstallments = FinanceEntry & { installments: FinanceInstallment[] };

/**
 * Lançamentos a pagar/receber (Spec 071 fatia 2) — backbone do financeiro.
 * Dinheiro em Decimal; estado OVERDUE é derivado por dueDate (como o
 * recebível em finance.service.enrich). Baixas/parciais entram na fatia 3.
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
    if (query.status) where.status = query.status;
    if (query.chartAccountId) where.chartAccountId = query.chartAccountId;
    if (query.costCenterId) where.costCenterId = query.costCenterId;
    if (query.companyId) where.companyId = query.companyId;
    if (query.dueFrom || query.dueTo) {
      where.dueDate = {
        ...(query.dueFrom ? { gte: new Date(query.dueFrom) } : {}),
        ...(query.dueTo ? { lte: new Date(query.dueTo) } : {}),
      };
    }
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
    this.validateInstallments(dto, recurrence);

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
            amount: new Prisma.Decimal(dto.amount),
            discount: new Prisma.Decimal(dto.discount ?? 0),
            interestFine: new Prisma.Decimal(dto.interestFine ?? 0),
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
              amount: new Prisma.Decimal(i.amount),
              dueDate: new Date(i.dueDate),
              status: FinanceEntryStatus.OPEN,
            })),
          });
        }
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

  async update(tenantId: string, id: string, dto: UpdateFinanceEntryDto) {
    await this.prisma.withTenant(tenantId, async (tx) => {
      const current = await tx.financeEntry.findFirst({ where: { id, tenantId } });
      if (!current) throw new NotFoundException(`Lançamento ${id} não encontrado`);
      if (current.status === FinanceEntryStatus.SETTLED)
        throw new BadRequestException(
          'Lançamento quitado não pode ser editado; use estorno (fatia 3)',
        );
      if (current.status === FinanceEntryStatus.CANCELLED)
        throw new BadRequestException('Lançamento cancelado não pode ser editado');

      if (dto.chartAccountId) await this.assertChartAccount(tx, tenantId, dto.chartAccountId);
      if (dto.costCenterId) await this.assertCostCenter(tx, tenantId, dto.costCenterId);
      if (dto.accountId) await this.assertAccount(tx, tenantId, dto.accountId);

      await tx.financeEntry.updateMany({
        where: { id, tenantId },
        data: {
          description: dto.description,
          chartAccountId: dto.chartAccountId,
          costCenterId: dto.costCenterId === undefined ? undefined : dto.costCenterId,
          accountId: dto.accountId === undefined ? undefined : dto.accountId,
          companyId: dto.companyId === undefined ? undefined : dto.companyId,
          contactId: dto.contactId === undefined ? undefined : dto.contactId,
          amount: dto.amount !== undefined ? new Prisma.Decimal(dto.amount) : undefined,
          discount: dto.discount !== undefined ? new Prisma.Decimal(dto.discount) : undefined,
          interestFine:
            dto.interestFine !== undefined ? new Prisma.Decimal(dto.interestFine) : undefined,
          competenceDate: dto.competenceDate ? new Date(dto.competenceDate) : undefined,
          dueDate: dto.dueDate ? new Date(dto.dueDate) : undefined,
        },
      });
    });
    return this.findOne(tenantId, id);
  }

  /** Cancela um lançamento ainda não quitado (preserva histórico). */
  async cancel(tenantId: string, id: string) {
    await this.prisma.withTenant(tenantId, async (tx) => {
      const current = await tx.financeEntry.findFirst({ where: { id, tenantId } });
      if (!current) throw new NotFoundException(`Lançamento ${id} não encontrado`);
      if (current.status === FinanceEntryStatus.SETTLED)
        throw new BadRequestException(
          'Lançamento quitado não pode ser cancelado; use estorno (fatia 3)',
        );
      if (current.status === FinanceEntryStatus.CANCELLED) return;
      await tx.financeEntry.updateMany({
        where: { id, tenantId, status: { not: FinanceEntryStatus.SETTLED } },
        data: { status: FinanceEntryStatus.CANCELLED },
      });
    });
    return this.findOne(tenantId, id);
  }

  // ─── regras ───────────────────────────────────────────────────────────────

  private validateInstallments(dto: CreateFinanceEntryDto, recurrence: FinanceRecurrence): void {
    if (recurrence === FinanceRecurrence.INSTALLMENTS) {
      if (!dto.installments?.length)
        throw new BadRequestException('Parcelamento exige a lista de parcelas');
      const numbers = dto.installments.map((i) => i.number);
      if (new Set(numbers).size !== numbers.length)
        throw new BadRequestException('Números de parcela duplicados');
      const sum = dto.installments.reduce(
        (acc, i) => acc.plus(new Prisma.Decimal(i.amount)),
        new Prisma.Decimal(0),
      );
      if (!sum.equals(new Prisma.Decimal(dto.amount)))
        throw new BadRequestException(
          `Soma das parcelas (${sum.toFixed(2)}) difere do valor do lançamento (${new Prisma.Decimal(dto.amount).toFixed(2)})`,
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
    if (dto.companyId) {
      const company = await tx.company.findFirst({
        where: { id: dto.companyId, tenantId },
        select: { id: true },
      });
      if (!company) throw new BadRequestException('Cliente/fornecedor (company) inexistente');
    }
    if (dto.contactId) {
      const contact = await tx.contact.findFirst({
        where: { id: dto.contactId, tenantId },
        select: { id: true },
      });
      if (!contact) throw new BadRequestException('Contato inexistente');
    }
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
    else if (entry.status === FinanceEntryStatus.PARTIAL) state = 'PARTIAL';
    else if (entry.dueDate.getTime() < Date.now()) state = 'OVERDUE';
    else state = 'OPEN';
    return { ...entry, netAmount: net.toFixed(2), paymentState: state };
  }
}
