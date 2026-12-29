import { Injectable, NotFoundException, Optional } from '@nestjs/common';
import { FinanceAccount, Prisma, UserRole } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  IdempotencyAttempt,
  IdempotencyService,
  IdempotentResult,
} from '../idempotency/idempotency.service';
import { CreateFinanceAccountDto, UpdateFinanceAccountDto } from './dto/finance-account.dto';

/** Contas e caixas (Spec 071 fatia 2). Backend é a fonte da regra. */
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

  /** Classe C (spec 061): criação idempotente por tentativa. */
  async createIdempotent(
    tenantId: string,
    dto: CreateFinanceAccountDto,
    attempt: IdempotencyAttempt = {},
  ): Promise<IdempotentResult<FinanceAccount>> {
    return this.idempotency.executeCreate<FinanceAccount>({
      tenantId,
      attempt,
      operationId: 'finance.account.create',
      resourceType: 'finance_account',
      fingerprintPayload: { dto },
      replayRoles: [UserRole.ADMIN],
      create: (tx) =>
        tx.financeAccount.create({
          data: {
            tenantId,
            name: dto.name,
            kind: dto.kind,
            bank: dto.bank,
            agencyMasked: dto.agencyMasked,
            accountMasked: dto.accountMasked,
            openingBalance: new Prisma.Decimal(dto.openingBalance ?? 0),
            openingBalanceDate: dto.openingBalanceDate
              ? new Date(dto.openingBalanceDate)
              : undefined,
            currency: dto.currency ?? 'BRL',
            responsibleUserId: dto.responsibleUserId,
            location: dto.location,
          },
        }),
      reload: (tx, id) => tx.financeAccount.findFirst({ where: { id, tenantId } }),
    });
  }

  async update(
    tenantId: string,
    id: string,
    dto: UpdateFinanceAccountDto,
  ): Promise<FinanceAccount> {
    await this.findOne(tenantId, id);
    const result = await this.prisma.financeAccount.updateMany({
      where: { id, tenantId },
      data: {
        name: dto.name,
        bank: dto.bank,
        agencyMasked: dto.agencyMasked,
        accountMasked: dto.accountMasked,
        openingBalance:
          dto.openingBalance !== undefined ? new Prisma.Decimal(dto.openingBalance) : undefined,
        openingBalanceDate: dto.openingBalanceDate ? new Date(dto.openingBalanceDate) : undefined,
        responsibleUserId: dto.responsibleUserId,
        location: dto.location,
        active: dto.active,
      },
    });
    if (result.count === 0) throw new NotFoundException(`Conta ${id} não encontrada`);
    return this.findOne(tenantId, id);
  }
}
