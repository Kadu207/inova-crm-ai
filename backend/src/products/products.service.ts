import { Injectable, NotFoundException, Optional } from '@nestjs/common';
import { Product, Prisma, UserRole } from '../generated/prisma/client';
import { actorCreateFields, actorUpdateFields, detailAuditInclude } from '../common/audit-fields';
import { listResult, ListQueryInput, ListResult, parseListQuery } from '../common/list-query';
import { notDeleted } from '../common/soft-delete';
import { ftsSearchPage, orderByIds } from '../common/full-text-search';
import { PrismaService } from '../prisma/prisma.service';
import { CreateProductDto, UpdateProductDto } from './dto/product.dto';
import {
  IdempotencyAttempt,
  IdempotencyService,
  IdempotentResult,
} from '../idempotency/idempotency.service';

@Injectable()
export class ProductsService {
  private readonly idempotency: IdempotencyService;
  constructor(
    private readonly prisma: PrismaService,
    @Optional() idempotency?: IdempotencyService,
  ) {
    this.idempotency = idempotency ?? new IdempotencyService(prisma);
  }

  async findAll(tenantId: string, query: ListQueryInput = {}): Promise<ListResult<Product>> {
    const q = parseListQuery(query);
    const fts = q.q
      ? await ftsSearchPage(this.prisma, 'product', tenantId, q.q, q.skip, q.pageSize)
      : null;
    if (fts && fts.ids.length === 0) {
      return listResult([], 0, q.page, q.pageSize);
    }
    const where: Prisma.ProductWhereInput = {
      tenantId,
      ...notDeleted,
      ...(fts ? { id: { in: fts.ids } } : {}),
    };
    if (fts) {
      const data = await this.prisma.product.findMany({ where });
      return listResult(orderByIds(data, fts.ids), fts.total, q.page, q.pageSize);
    }
    const [data, total] = await Promise.all([
      this.prisma.product.findMany({
        where,
        orderBy: { [q.sortField]: q.sortDir },
        skip: q.skip,
        take: q.pageSize,
      }),
      this.prisma.product.count({ where }),
    ]);
    return listResult(data, total, q.page, q.pageSize);
  }

  async findOne(tenantId: string, id: string) {
    const product = await this.prisma.product.findFirst({
      where: { id, tenantId, ...notDeleted },
      include: detailAuditInclude,
    });
    if (!product) throw new NotFoundException(`Product ${id} not found`);
    return product;
  }

  async create(
    tenantId: string,
    dto: CreateProductDto,
    actorUserId?: string,
    attempt: IdempotencyAttempt = {},
  ): Promise<Product> {
    return (await this.createIdempotent(tenantId, dto, actorUserId, attempt)).result;
  }

  /** Spec 061 fatia 3 (classe C). */
  createIdempotent(
    tenantId: string,
    dto: CreateProductDto,
    actorUserId?: string,
    attempt: IdempotencyAttempt = {},
  ): Promise<IdempotentResult<Product>> {
    return this.idempotency.executeCreate<Product>({
      tenantId,
      attempt: {
        actorId: attempt.actorId ?? actorUserId,
        idempotencyKey: attempt.idempotencyKey,
      },
      operationId: 'product.create',
      resourceType: 'product',
      fingerprintPayload: { dto },
      replayRoles: [UserRole.ADMIN, UserRole.MANAGER, UserRole.SALES],
      create: (tx) =>
        tx.product.create({
          data: {
            tenantId,
            name: dto.name,
            sku: dto.sku,
            description: dto.description,
            price: dto.price !== undefined ? new Prisma.Decimal(dto.price) : undefined,
            ...actorCreateFields(actorUserId),
          },
        }),
      reload: (tx, id) => tx.product.findFirst({ where: { id, tenantId, ...notDeleted } }),
    });
  }

  async update(
    tenantId: string,
    id: string,
    dto: UpdateProductDto,
    actorUserId?: string,
  ): Promise<Product> {
    await this.findOne(tenantId, id);
    const result = await this.prisma.product.updateMany({
      where: { id, tenantId },
      data: {
        name: dto.name,
        isActive: dto.isActive,
        price: dto.price !== undefined ? new Prisma.Decimal(dto.price) : undefined,
        ...actorUpdateFields(actorUserId),
      },
    });
    if (result.count === 0) throw new NotFoundException(`Product ${id} not found`);
    return this.findOne(tenantId, id);
  }

  async remove(tenantId: string, id: string): Promise<void> {
    await this.findOne(tenantId, id);
    await this.prisma.product.updateMany({
      where: { id, tenantId },
      data: { deletedAt: new Date() },
    });
  }
}
