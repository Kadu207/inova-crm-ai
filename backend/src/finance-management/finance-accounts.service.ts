import { BadRequestException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { AuditAction, FinanceAccount, Prisma, UserRole } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  IdempotencyAttempt,
  IdempotencyService,
  IdempotentResult,
} from '../idempotency/idempotency.service';
import { CreateFinanceAccountDto, UpdateFinanceAccountDto } from './dto/finance-account.dto';
import { maskAccountField, parseSignedMoney } from './finance-money';
import { accountSnapshot, writeFinanceAudit } from './finance-audit';

/**
 * Contas e caixas (Spec 071 fatia 2). Backend é a fonte da regra:
 * responsável validado por tenant no create e no update, agência/conta
 * nunca gravadas completas (mascaradas aqui), saldo inicial como string
 * decimal → Decimal, auditoria antes/depois na mesma transação.
 */
@Injectable()
export class FinanceAccountsService {
  private readonly idempotency: IdempotencyService;

  constructor(
    private readonly prisma: PrismaService,
    @Optional() idempotency?: IdempotencyService,
  ) {
    this.idempotency = idempotency ?? new IdempotencyService(prisma);
  }

  async findAll(tenantId: string, includeInactive = false): Promise<FinanceAccount[]> {
    return this.prisma.financeAccount.findMany({
      where: { tenantId, ...(includeInactive ? {} : { active: true }) },
      orderBy: [{ active: 'desc' }, { name: 'asc' }],
    });
  }

  async findOne(tenantId: string, id: string): Promise<FinanceAccount> {
    const account = await this.prisma.financeAccount.findFirst({ where: { id, tenantId } });
    if (!account) throw new NotFoundException(`Conta ${id} não encontrada`);
    return account;
  }

  private async assertResponsible(
    tx: Prisma.TransactionClient,
    tenantId: string,
    responsibleUserId: string,
  ): Promise<void> {
    const user = await tx.user.findFirst({
      where: { id: responsibleUserId, tenantId },
      select: { id: true },
    });
    if (!user) throw new BadRequestException('Responsável inexistente neste tenant');
  }

  /** Classe C (spec 061): criação idempotente por tentativa. */
  async createIdempotent(
    tenantId: string,
    dto: CreateFinanceAccountDto,
    attempt: IdempotencyAttempt = {},
  ): Promise<IdempotentResult<FinanceAccount>> {
    const openingBalance =
      dto.openingBalance !== undefined
        ? parseSignedMoney(dto.openingBalance, 'openingBalance')
        : new Prisma.Decimal(0);
    return this.idempotency.executeCreate<FinanceAccount>({
      tenantId,
      attempt,
      operationId: 'finance.account.create',
      resourceType: 'finance_account',
      fingerprintPayload: { dto },
      replayRoles: [UserRole.ADMIN, UserRole.MANAGER],
      create: async (tx) => {
        if (dto.responsibleUserId) {
          await this.assertResponsible(tx, tenantId, dto.responsibleUserId);
        }
        const account = await tx.financeAccount.create({
          data: {
            tenantId,
            name: dto.name,
            kind: dto.kind,
            bank: dto.bank,
            agencyMasked: maskAccountField(dto.agencyMasked),
            accountMasked: maskAccountField(dto.accountMasked),
            openingBalance,
            openingBalanceDate: dto.openingBalanceDate
              ? new Date(dto.openingBalanceDate)
              : undefined,
            currency: dto.currency ?? 'BRL',
            responsibleUserId: dto.responsibleUserId,
            location: dto.location,
          },
        });
        await writeFinanceAudit(tx, {
          tenantId,
          actorId: attempt.actorId,
          action: AuditAction.CREATE,
          entityType: 'finance_account',
          entityId: account.id,
          before: null,
          after: accountSnapshot(account),
        });
        return account;
      },
      reload: (tx, id) => tx.financeAccount.findFirst({ where: { id, tenantId } }),
    });
  }

  async update(
    tenantId: string,
    id: string,
    dto: UpdateFinanceAccountDto,
    actorId?: string,
  ): Promise<FinanceAccount> {
    const openingBalance =
      dto.openingBalance !== undefined
        ? parseSignedMoney(dto.openingBalance, 'openingBalance')
        : undefined;
    await this.prisma.withTenant(tenantId, async (tx) => {
      const current = await tx.financeAccount.findFirst({ where: { id, tenantId } });
      if (!current) throw new NotFoundException(`Conta ${id} não encontrada`);
      if (dto.responsibleUserId) {
        await this.assertResponsible(tx, tenantId, dto.responsibleUserId);
      }
      const result = await tx.financeAccount.updateMany({
        where: { id, tenantId },
        data: {
          name: dto.name,
          bank: dto.bank,
          agencyMasked:
            dto.agencyMasked === undefined ? undefined : maskAccountField(dto.agencyMasked),
          accountMasked:
            dto.accountMasked === undefined ? undefined : maskAccountField(dto.accountMasked),
          openingBalance,
          openingBalanceDate: dto.openingBalanceDate ? new Date(dto.openingBalanceDate) : undefined,
          responsibleUserId:
            dto.responsibleUserId === undefined ? undefined : dto.responsibleUserId,
          location: dto.location,
          active: dto.active,
        },
      });
      if (result.count === 0) throw new NotFoundException(`Conta ${id} não encontrada`);
      const after = await tx.financeAccount.findFirst({ where: { id, tenantId } });
      await writeFinanceAudit(tx, {
        tenantId,
        actorId,
        action: AuditAction.UPDATE,
        entityType: 'finance_account',
        entityId: id,
        before: accountSnapshot(current),
        after: after ? accountSnapshot(after) : null,
      });
    });
    return this.findOne(tenantId, id);
  }
}
