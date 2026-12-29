import { Injectable, NotFoundException, Optional } from '@nestjs/common';
import { Pipeline, PipelineStage, UserRole } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CreatePipelineDto, CreateStageDto } from './dto/pipeline.dto';
import {
  IdempotencyAttempt,
  IdempotencyService,
  IdempotentResult,
} from '../idempotency/idempotency.service';

@Injectable()
export class PipelineService {
  private readonly idempotency: IdempotencyService;
  constructor(
    private readonly prisma: PrismaService,
    @Optional() idempotency?: IdempotencyService,
  ) {
    this.idempotency = idempotency ?? new IdempotencyService(prisma);
  }

  findAll(tenantId: string): Promise<Pipeline[]> {
    return this.prisma.pipeline.findMany({
      where: { tenantId },
      include: { stages: { orderBy: { order: 'asc' } } },
    });
  }

  async findOne(tenantId: string, id: string): Promise<Pipeline & { stages: PipelineStage[] }> {
    const pipeline = await this.prisma.pipeline.findFirst({
      where: { id, tenantId },
      include: { stages: { orderBy: { order: 'asc' } } },
    });
    if (!pipeline) throw new NotFoundException(`Pipeline ${id} not found`);
    return pipeline;
  }

  async create(
    tenantId: string,
    dto: CreatePipelineDto,
    attempt: IdempotencyAttempt = {},
  ): Promise<Pipeline> {
    return (await this.createIdempotent(tenantId, dto, attempt)).result;
  }

  /** Spec 061 fatia 3 (classe C). */
  createIdempotent(
    tenantId: string,
    dto: CreatePipelineDto,
    attempt: IdempotencyAttempt = {},
  ): Promise<IdempotentResult<Pipeline>> {
    return this.idempotency.executeCreate<Pipeline>({
      tenantId,
      attempt,
      operationId: 'pipeline.create',
      resourceType: 'pipeline',
      fingerprintPayload: { dto },
      replayRoles: [UserRole.ADMIN, UserRole.MANAGER],
      create: (tx) => tx.pipeline.create({ data: { tenantId, ...dto } }),
      reload: (tx, id) => tx.pipeline.findFirst({ where: { id, tenantId } }),
    });
  }

  async findDefault(tenantId: string): Promise<(Pipeline & { stages: PipelineStage[] }) | null> {
    return this.prisma.pipeline.findFirst({
      where: { tenantId, isDefault: true },
      include: { stages: { orderBy: { order: 'asc' } } },
    });
  }

  async addStage(
    tenantId: string,
    pipelineId: string,
    dto: CreateStageDto,
    attempt: IdempotencyAttempt = {},
  ): Promise<PipelineStage> {
    return (await this.addStageIdempotent(tenantId, pipelineId, dto, attempt)).result;
  }

  /** Spec 061 fatia 3 (classe C); pipeline precisa ser do tenant. */
  addStageIdempotent(
    tenantId: string,
    pipelineId: string,
    dto: CreateStageDto,
    attempt: IdempotencyAttempt = {},
  ): Promise<IdempotentResult<PipelineStage>> {
    return this.idempotency.executeCreate<PipelineStage>({
      tenantId,
      attempt,
      operationId: 'pipeline.stage.create',
      resourceType: 'pipeline-stage',
      fingerprintPayload: { pipelineId, dto },
      replayRoles: [UserRole.ADMIN, UserRole.MANAGER],
      create: async (tx) => {
        const pipeline = await tx.pipeline.findFirst({
          where: { id: pipelineId, tenantId },
          select: { id: true },
        });
        if (!pipeline) throw new NotFoundException(`Pipeline ${pipelineId} not found`);
        return tx.pipelineStage.create({
          data: { tenantId, pipelineId, ...dto },
        });
      },
      reload: (tx, id) => tx.pipelineStage.findFirst({ where: { id, tenantId } }),
    });
  }
}
