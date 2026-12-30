import { BadRequestException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { FinanceCostCenter, UserRole } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  IdempotencyAttempt,
  IdempotencyService,
  IdempotentResult,
} from '../idempotency/idempotency.service';
import {
  CreateFinanceCostCenterDto,
  UpdateFinanceCostCenterDto,
} from './dto/finance-cost-center.dto';

/** Centros de custo (Spec 071 fatia 2). Usado não se exclui, só inativa. */
@Injectable()
export class FinanceCostCentersService {
  private readonly idempotency: IdempotencyService;

  constructor(
    private readonly prisma: PrismaService,
    @Optional() idempotency?: IdempotencyService,
  ) {
    this.idempotency = idempotency ?? new IdempotencyService(prisma);
  }

  async findAll(tenantId: string, includeInactive = false): Promise<FinanceCostCenter[]> {
    return this.prisma.financeCostCenter.findMany({
      where: { tenantId, ...(includeInactive ? {} : { active: true }) },
      orderBy: [{ code: 'asc' }],
    });
  }

  async findOne(tenantId: string, id: string): Promise<FinanceCostCenter> {
    const row = await this.prisma.financeCostCenter.findFirst({ where: { id, tenantId } });
    if (!row) throw new NotFoundException(`Centro de custo ${id} não encontrado`);
    return row;
  }

  async createIdempotent(
    tenantId: string,
    dto: CreateFinanceCostCenterDto,
    attempt: IdempotencyAttempt = {},
  ): Promise<IdempotentResult<FinanceCostCenter>> {
    return this.idempotency.executeCreate<FinanceCostCenter>({
      tenantId,
      attempt,
      operationId: 'finance.cost-center.create',
      resourceType: 'finance_cost_center',
      fingerprintPayload: { dto },
      replayRoles: [UserRole.ADMIN, UserRole.MANAGER],
      create: async (tx) => {
        const existing = await tx.financeCostCenter.findFirst({
          where: { tenantId, code: dto.code },
          select: { id: true },
        });
        if (existing) throw new BadRequestException(`Código ${dto.code} já existe`);
        return tx.financeCostCenter.create({
          data: { tenantId, code: dto.code, name: dto.name },
        });
      },
      reload: (tx, id) => tx.financeCostCenter.findFirst({ where: { id, tenantId } }),
    });
  }

  async update(
    tenantId: string,
    id: string,
    dto: UpdateFinanceCostCenterDto,
  ): Promise<FinanceCostCenter> {
    await this.findOne(tenantId, id);
    const result = await this.prisma.financeCostCenter.updateMany({
      where: { id, tenantId },
      data: { name: dto.name, active: dto.active },
    });
    if (result.count === 0) throw new NotFoundException(`Centro de custo ${id} não encontrado`);
    return this.findOne(tenantId, id);
  }
}
