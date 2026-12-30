import { BadRequestException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { FinanceChartAccount, UserRole } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  IdempotencyAttempt,
  IdempotencyService,
  IdempotentResult,
} from '../idempotency/idempotency.service';
import {
  CreateFinanceChartAccountDto,
  UpdateFinanceChartAccountDto,
} from './dto/finance-chart-account.dto';

/** Plano de contas hierárquico (Spec 071 fatia 2). Usado não se exclui. */
@Injectable()
export class FinanceChartAccountsService {
  private readonly idempotency: IdempotencyService;

  constructor(
    private readonly prisma: PrismaService,
    @Optional() idempotency?: IdempotencyService,
  ) {
    this.idempotency = idempotency ?? new IdempotencyService(prisma);
  }

  async findAll(tenantId: string, includeInactive = false): Promise<FinanceChartAccount[]> {
    return this.prisma.financeChartAccount.findMany({
      where: { tenantId, ...(includeInactive ? {} : { active: true }) },
      orderBy: [{ code: 'asc' }],
    });
  }

  async findOne(tenantId: string, id: string): Promise<FinanceChartAccount> {
    const row = await this.prisma.financeChartAccount.findFirst({ where: { id, tenantId } });
    if (!row) throw new NotFoundException(`Categoria ${id} não encontrada`);
    return row;
  }

  private async assertParent(tenantId: string, parentId: string): Promise<void> {
    const parent = await this.prisma.financeChartAccount.findFirst({
      where: { id: parentId, tenantId },
      select: { id: true },
    });
    if (!parent) throw new BadRequestException('Conta-pai inexistente neste tenant');
  }

  /** Impede ciclo: o novo pai não pode ser o próprio nó nem descendente dele. */
  private async assertNoCycle(tenantId: string, id: string, parentId: string): Promise<void> {
    if (parentId === id) throw new BadRequestException('Categoria não pode ser pai de si mesma');
    let cursor: string | null = parentId;
    const seen = new Set<string>();
    while (cursor) {
      const currentId: string = cursor;
      if (currentId === id) throw new BadRequestException('Reparentação criaria um ciclo');
      if (seen.has(currentId)) break;
      seen.add(currentId);
      const node = await this.prisma.financeChartAccount.findFirst({
        where: { id: currentId, tenantId },
        select: { parentId: true },
      });
      cursor = node?.parentId ?? null;
    }
  }

  async createIdempotent(
    tenantId: string,
    dto: CreateFinanceChartAccountDto,
    attempt: IdempotencyAttempt = {},
  ): Promise<IdempotentResult<FinanceChartAccount>> {
    if (dto.parentId) await this.assertParent(tenantId, dto.parentId);
    return this.idempotency.executeCreate<FinanceChartAccount>({
      tenantId,
      attempt,
      operationId: 'finance.chart-account.create',
      resourceType: 'finance_chart_account',
      fingerprintPayload: { dto },
      replayRoles: [UserRole.ADMIN, UserRole.MANAGER],
      create: async (tx) => {
        const existing = await tx.financeChartAccount.findFirst({
          where: { tenantId, code: dto.code },
          select: { id: true },
        });
        if (existing)
          throw new BadRequestException(`Código ${dto.code} já existe no plano de contas`);
        return tx.financeChartAccount.create({
          data: {
            tenantId,
            code: dto.code,
            name: dto.name,
            type: dto.type,
            parentId: dto.parentId,
          },
        });
      },
      reload: (tx, id) => tx.financeChartAccount.findFirst({ where: { id, tenantId } }),
    });
  }

  async update(
    tenantId: string,
    id: string,
    dto: UpdateFinanceChartAccountDto,
  ): Promise<FinanceChartAccount> {
    await this.findOne(tenantId, id);
    if (dto.parentId) {
      await this.assertParent(tenantId, dto.parentId);
      await this.assertNoCycle(tenantId, id, dto.parentId);
    }
    const result = await this.prisma.financeChartAccount.updateMany({
      where: { id, tenantId },
      data: {
        name: dto.name,
        // null limpa o pai (vira raiz); undefined mantém.
        parentId: dto.parentId === undefined ? undefined : dto.parentId,
        active: dto.active,
      },
    });
    if (result.count === 0) throw new NotFoundException(`Categoria ${id} não encontrada`);
    return this.findOne(tenantId, id);
  }
}
