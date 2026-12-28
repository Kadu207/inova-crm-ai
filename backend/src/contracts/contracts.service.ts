import { Injectable, NotFoundException, Optional } from '@nestjs/common';
import { Contract, Prisma, UserRole } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CreateContractDto, UpdateContractDto } from './dto/contract.dto';
import {
  IdempotencyAttempt,
  IdempotencyService,
  IdempotentResult,
} from '../idempotency/idempotency.service';

@Injectable()
export class ContractsService {
  private readonly idempotency: IdempotencyService;
  constructor(
    private readonly prisma: PrismaService,
    @Optional() idempotency?: IdempotencyService,
  ) {
    this.idempotency = idempotency ?? new IdempotencyService(prisma);
  }

  findAll(tenantId: string): Promise<Contract[]> {
    return this.prisma.contract.findMany({
      where: { tenantId },
      orderBy: { createdAt: 'desc' },
    });
  }

  async findOne(tenantId: string, id: string): Promise<Contract> {
    const contract = await this.prisma.contract.findFirst({
      where: { id, tenantId },
    });
    if (!contract) throw new NotFoundException(`Contract ${id} not found`);
    return contract;
  }

  async create(
    tenantId: string,
    dto: CreateContractDto,
    attempt: IdempotencyAttempt = {},
  ): Promise<Contract> {
    return (await this.createIdempotent(tenantId, dto, attempt)).result;
  }

  /** Spec 061 fatia 3 (classe C). Vínculos precisam ser do tenant. */
  createIdempotent(
    tenantId: string,
    dto: CreateContractDto,
    attempt: IdempotencyAttempt = {},
  ): Promise<IdempotentResult<Contract>> {
    return this.idempotency.executeCreate<Contract>({
      tenantId,
      attempt,
      operationId: 'contract.create',
      resourceType: 'contract',
      fingerprintPayload: { dto },
      replayRoles: [UserRole.ADMIN, UserRole.MANAGER, UserRole.SALES],
      create: async (tx) => {
        if (dto.proposalId) {
          const proposal = await tx.proposal.findFirst({
            where: { id: dto.proposalId, tenantId },
            select: { id: true },
          });
          if (!proposal) throw new NotFoundException(`Proposal ${dto.proposalId} not found`);
        }
        if (dto.companyId) {
          const company = await tx.company.findFirst({
            where: { id: dto.companyId, tenantId },
            select: { id: true },
          });
          if (!company) throw new NotFoundException(`Company ${dto.companyId} not found`);
        }
        return tx.contract.create({
          data: {
            tenantId,
            title: dto.title,
            proposalId: dto.proposalId,
            companyId: dto.companyId,
            value: dto.value !== undefined ? new Prisma.Decimal(dto.value) : undefined,
            startDate: dto.startDate ? new Date(dto.startDate) : undefined,
            endDate: dto.endDate ? new Date(dto.endDate) : undefined,
          },
        });
      },
      reload: (tx, id) => tx.contract.findFirst({ where: { id, tenantId } }),
    });
  }

  async update(tenantId: string, id: string, dto: UpdateContractDto): Promise<Contract> {
    await this.findOne(tenantId, id);
    const result = await this.prisma.contract.updateMany({
      where: { id, tenantId },
      data: {
        title: dto.title,
        status: dto.status,
        value: dto.value !== undefined ? new Prisma.Decimal(dto.value) : undefined,
      },
    });
    if (result.count === 0) throw new NotFoundException(`Contract ${id} not found`);
    return this.findOne(tenantId, id);
  }
}
