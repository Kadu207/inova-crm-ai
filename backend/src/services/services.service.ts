import { Injectable, NotFoundException, Optional } from '@nestjs/common';
import { Service, Prisma, UserRole } from '../generated/prisma/client';
import { actorCreateFields, actorUpdateFields, detailAuditInclude } from '../common/audit-fields';
import { listResult, ListQueryInput, ListResult, parseListQuery } from '../common/list-query';
import { notDeleted } from '../common/soft-delete';
import { ftsSearchPage, orderByIds } from '../common/full-text-search';
import { PrismaService } from '../prisma/prisma.service';
import { CreateServiceDto, UpdateServiceDto } from './dto/service.dto';
import {
  IdempotencyAttempt,
  IdempotencyService,
  IdempotentResult,
} from '../idempotency/idempotency.service';

@Injectable()
export class ServicesService {
  private readonly idempotency: IdempotencyService;
  constructor(
    private readonly prisma: PrismaService,
    @Optional() idempotency?: IdempotencyService,
  ) {
    this.idempotency = idempotency ?? new IdempotencyService(prisma);
  }

  async findAll(tenantId: string, query: ListQueryInput = {}): Promise<ListResult<Service>> {
    const q = parseListQuery(query);
    const fts = q.q
      ? await ftsSearchPage(this.prisma, 'service', tenantId, q.q, q.skip, q.pageSize)
      : null;
    if (fts && fts.ids.length === 0) {
      return listResult([], 0, q.page, q.pageSize);
    }
    const where: Prisma.ServiceWhereInput = {
      tenantId,
      ...notDeleted,
      ...(fts ? { id: { in: fts.ids } } : {}),
    };
    if (fts) {
      const data = await this.prisma.service.findMany({ where });
      return listResult(orderByIds(data, fts.ids), fts.total, q.page, q.pageSize);
    }
    const [data, total] = await Promise.all([
      this.prisma.service.findMany({
        where,
        orderBy: { [q.sortField]: q.sortDir },
        skip: q.skip,
        take: q.pageSize,
      }),
      this.prisma.service.count({ where }),
    ]);
    return listResult(data, total, q.page, q.pageSize);
  }

  async findOne(tenantId: string, id: string) {
    const service = await this.prisma.service.findFirst({
      where: { id, tenantId, ...notDeleted },
      include: detailAuditInclude,
    });
    if (!service) throw new NotFoundException(`Service ${id} not found`);
    return service;
  }

  async create(
    tenantId: string,
    dto: CreateServiceDto,
    actorUserId?: string,
    attempt: IdempotencyAttempt = {},
  ): Promise<Service> {
    return (await this.createIdempotent(tenantId, dto, actorUserId, attempt)).result;
  }

  /** Spec 061 fatia 3 (classe C). */
  createIdempotent(
    tenantId: string,
    dto: CreateServiceDto,
    actorUserId?: string,
    attempt: IdempotencyAttempt = {},
  ): Promise<IdempotentResult<Service>> {
    return this.idempotency.executeCreate<Service>({
      tenantId,
      attempt: {
        actorId: attempt.actorId ?? actorUserId,
        idempotencyKey: attempt.idempotencyKey,
      },
      operationId: 'service.create',
      resourceType: 'service',
      fingerprintPayload: { dto },
      replayRoles: [UserRole.ADMIN, UserRole.MANAGER, UserRole.SALES],
      create: (tx) =>
        tx.service.create({
          data: {
            tenantId,
            name: dto.name,
            code: dto.code,
            description: dto.description,
            price: dto.price !== undefined ? new Prisma.Decimal(dto.price) : undefined,
            ...actorCreateFields(actorUserId),
          },
        }),
      reload: (tx, id) => tx.service.findFirst({ where: { id, tenantId, ...notDeleted } }),
    });
  }

  async update(
    tenantId: string,
    id: string,
    dto: UpdateServiceDto,
    actorUserId?: string,
  ): Promise<Service> {
    await this.findOne(tenantId, id);
    const result = await this.prisma.service.updateMany({
      where: { id, tenantId },
      data: {
        name: dto.name,
        isActive: dto.isActive,
        price: dto.price !== undefined ? new Prisma.Decimal(dto.price) : undefined,
        ...actorUpdateFields(actorUserId),
      },
    });
    if (result.count === 0) throw new NotFoundException(`Service ${id} not found`);
    return this.findOne(tenantId, id);
  }

  async remove(tenantId: string, id: string): Promise<void> {
    await this.findOne(tenantId, id);
    await this.prisma.service.updateMany({
      where: { id, tenantId },
      data: { deletedAt: new Date() },
    });
  }
}
