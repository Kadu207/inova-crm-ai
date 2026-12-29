import { Injectable, NotFoundException, Optional } from '@nestjs/common';
import { Task, TaskStatus, Prisma, UserRole } from '../generated/prisma/client';
import { actorCreateFields, actorUpdateFields, detailOwnerInclude } from '../common/audit-fields';
import { listResult, ListQueryInput, ListResult, parseListQuery } from '../common/list-query';
import { notDeleted } from '../common/soft-delete';
import { ftsSearchPage, orderByIds } from '../common/full-text-search';
import { PrismaService } from '../prisma/prisma.service';
import { CreateTaskDto, UpdateTaskDto } from './dto/task.dto';
import {
  IdempotencyAttempt,
  IdempotencyService,
  IdempotentResult,
} from '../idempotency/idempotency.service';

export type TaskActor = { sub: string; role: UserRole };

@Injectable()
export class TasksService {
  private readonly idempotency: IdempotencyService;
  constructor(
    private readonly prisma: PrismaService,
    @Optional() idempotency?: IdempotencyService,
  ) {
    this.idempotency = idempotency ?? new IdempotencyService(prisma);
  }

  async findAll(
    tenantId: string,
    query: ListQueryInput = {},
    actor?: TaskActor,
  ): Promise<ListResult<Task>> {
    const q = parseListQuery({ ...query, sort: query.sort ?? 'dueDate' });
    const fts = q.q
      ? await ftsSearchPage(this.prisma, 'task', tenantId, q.q, q.skip, q.pageSize)
      : null;
    if (fts && fts.ids.length === 0) {
      return listResult([], 0, q.page, q.pageSize);
    }
    const where: Prisma.TaskWhereInput = {
      tenantId,
      ...notDeleted,
      ...(q.status ? { status: q.status as TaskStatus } : {}),
      // Spec 048: técnico só enxerga as próprias tarefas, mesmo pedindo
      // outro responsável na query.
      ...(actor?.role === UserRole.SUPPORT
        ? { assignedToId: actor.sub }
        : q.assignedToId
          ? { assignedToId: q.assignedToId }
          : {}),
      ...(fts ? { id: { in: fts.ids } } : {}),
    };
    if (fts) {
      const data = await this.prisma.task.findMany({ where });
      return listResult(orderByIds(data, fts.ids), fts.total, q.page, q.pageSize);
    }
    const [data, total] = await Promise.all([
      this.prisma.task.findMany({
        where,
        orderBy: { [q.sortField]: q.sortDir },
        skip: q.skip,
        take: q.pageSize,
      }),
      this.prisma.task.count({ where }),
    ]);
    return listResult(data, total, q.page, q.pageSize);
  }

  async findOne(tenantId: string, id: string, actor?: TaskActor) {
    const task = await this.prisma.task.findFirst({
      where: {
        id,
        tenantId,
        ...notDeleted,
        // Spec 048: tarefa de outro técnico responde 404 para SUPPORT.
        ...(actor?.role === UserRole.SUPPORT ? { assignedToId: actor.sub } : {}),
      },
      include: detailOwnerInclude,
    });
    if (!task) throw new NotFoundException(`Task ${id} not found`);
    return task;
  }

  async create(
    tenantId: string,
    dto: CreateTaskDto,
    actorUserId?: string,
    attempt: IdempotencyAttempt = {},
  ): Promise<Task> {
    return (await this.createIdempotent(tenantId, dto, actorUserId, attempt)).result;
  }

  /** Spec 061 fatia 3 (classe C). */
  createIdempotent(
    tenantId: string,
    dto: CreateTaskDto,
    actorUserId?: string,
    attempt: IdempotencyAttempt = {},
  ): Promise<IdempotentResult<Task>> {
    return this.idempotency.executeCreate<Task>({
      tenantId,
      attempt: {
        actorId: attempt.actorId ?? actorUserId,
        idempotencyKey: attempt.idempotencyKey,
      },
      operationId: 'task.create',
      resourceType: 'task',
      fingerprintPayload: { dto },
      replayRoles: [UserRole.ADMIN, UserRole.MANAGER, UserRole.SALES],
      create: async (tx) => {
        if (dto.opportunityId) {
          const opportunity = await tx.opportunity.findFirst({
            where: { id: dto.opportunityId, tenantId },
            select: { id: true },
          });
          if (!opportunity) {
            throw new NotFoundException(`Opportunity ${dto.opportunityId} not found`);
          }
        }
        return tx.task.create({
          data: {
            tenantId,
            title: dto.title,
            description: dto.description,
            priority: dto.priority,
            opportunityId: dto.opportunityId,
            dueDate: dto.dueDate ? new Date(dto.dueDate) : undefined,
            ...actorCreateFields(actorUserId),
          },
        });
      },
      reload: (tx, id) => tx.task.findFirst({ where: { id, tenantId, ...notDeleted } }),
    });
  }

  async update(
    tenantId: string,
    id: string,
    dto: UpdateTaskDto,
    actorUserId?: string,
  ): Promise<Task> {
    await this.findOne(tenantId, id);
    const result = await this.prisma.task.updateMany({
      where: { id, tenantId },
      data: { ...dto, ...actorUpdateFields(actorUserId) },
    });
    if (result.count === 0) throw new NotFoundException(`Task ${id} not found`);
    return this.findOne(tenantId, id);
  }

  async remove(tenantId: string, id: string): Promise<void> {
    await this.findOne(tenantId, id);
    await this.prisma.task.updateMany({
      where: { id, tenantId },
      data: { deletedAt: new Date() },
    });
  }
}
