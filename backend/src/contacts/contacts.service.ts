import { Injectable, NotFoundException, Optional } from '@nestjs/common';
import { Contact, Prisma, UserRole } from '../generated/prisma/client';
import { actorCreateFields, actorUpdateFields, detailAuditInclude } from '../common/audit-fields';
import { listResult, ListQueryInput, ListResult, parseListQuery } from '../common/list-query';
import { notDeleted } from '../common/soft-delete';
import { compileFilterToPrisma, parseSearchBody } from '../common/filter-engine/filter-engine';
import { AdvancedSearchDto } from '../common/dto/advanced-search.dto';
import { CustomFieldsService } from '../custom-fields/custom-fields.service';
import { ftsSearchPage, orderByIds } from '../common/full-text-search';
import { PrismaService } from '../prisma/prisma.service';
import { CreateContactDto, UpdateContactDto } from './dto/contact.dto';
import {
  IdempotencyAttempt,
  IdempotencyService,
  IdempotentResult,
} from '../idempotency/idempotency.service';

@Injectable()
export class ContactsService {
  private readonly idempotency: IdempotencyService;
  constructor(
    private readonly prisma: PrismaService,
    private readonly customFields: CustomFieldsService,
    @Optional() idempotency?: IdempotencyService,
  ) {
    this.idempotency = idempotency ?? new IdempotencyService(prisma);
  }

  async findAll(tenantId: string, query: ListQueryInput = {}): Promise<ListResult<Contact>> {
    const q = parseListQuery(query);
    const fts = q.q
      ? await ftsSearchPage(this.prisma, 'contact', tenantId, q.q, q.skip, q.pageSize)
      : null;
    if (fts && fts.ids.length === 0) {
      return listResult([], 0, q.page, q.pageSize);
    }
    const where: Prisma.ContactWhereInput = {
      tenantId,
      ...notDeleted,
      ...(fts ? { id: { in: fts.ids } } : {}),
      ...(q.createdFrom || q.createdTo
        ? {
            createdAt: {
              ...(q.createdFrom ? { gte: q.createdFrom } : {}),
              ...(q.createdTo ? { lte: q.createdTo } : {}),
            },
          }
        : {}),
    };
    if (fts) {
      const data = await this.prisma.contact.findMany({ where });
      return listResult(orderByIds(data, fts.ids), fts.total, q.page, q.pageSize);
    }
    const [data, total] = await Promise.all([
      this.prisma.contact.findMany({
        where,
        orderBy: { [q.sortField]: q.sortDir },
        skip: q.skip,
        take: q.pageSize,
      }),
      this.prisma.contact.count({ where }),
    ]);
    return listResult(data, total, q.page, q.pageSize);
  }

  async search(tenantId: string, body: AdvancedSearchDto): Promise<ListResult<Contact>> {
    const q = parseSearchBody(body);
    const where = compileFilterToPrisma('contact', tenantId, q.filter) as Prisma.ContactWhereInput;
    const [data, total] = await Promise.all([
      this.prisma.contact.findMany({
        where,
        orderBy: { [q.sortField]: q.sortDir },
        skip: q.skip,
        take: q.pageSize,
      }),
      this.prisma.contact.count({ where }),
    ]);
    return listResult(data, total, q.page, q.pageSize);
  }

  async findOne(tenantId: string, id: string) {
    const contact = await this.prisma.contact.findFirst({
      where: { id, tenantId, ...notDeleted },
      include: detailAuditInclude,
    });
    if (!contact) throw new NotFoundException(`Contact ${id} not found`);
    return contact;
  }

  async create(
    tenantId: string,
    dto: CreateContactDto,
    actorUserId?: string,
    attempt: IdempotencyAttempt = {},
  ): Promise<Contact> {
    return (await this.createIdempotent(tenantId, dto, actorUserId, attempt)).result;
  }

  /** Spec 061 fatia 3 (classe C): chave por tentativa, replay relê o contato. */
  async createIdempotent(
    tenantId: string,
    dto: CreateContactDto,
    actorUserId?: string,
    attempt: IdempotencyAttempt = {},
  ): Promise<IdempotentResult<Contact>> {
    const customFields = await this.customFields.validateCustomFields(
      tenantId,
      'CONTACT',
      dto.customFields,
    );
    const { customFields: _cf, ...rest } = dto;
    return this.idempotency.executeCreate<Contact>({
      tenantId,
      attempt: {
        actorId: attempt.actorId ?? actorUserId,
        idempotencyKey: attempt.idempotencyKey,
      },
      operationId: 'contact.create',
      resourceType: 'contact',
      fingerprintPayload: { dto },
      replayRoles: [UserRole.ADMIN, UserRole.MANAGER, UserRole.SALES],
      create: (tx) =>
        tx.contact.create({
          data: {
            tenantId,
            ...rest,
            customFields,
            ...actorCreateFields(actorUserId),
          },
        }),
      reload: (tx, id) => tx.contact.findFirst({ where: { id, tenantId, ...notDeleted } }),
    });
  }

  async update(
    tenantId: string,
    id: string,
    dto: UpdateContactDto,
    actorUserId?: string,
  ): Promise<Contact> {
    await this.findOne(tenantId, id);
    const customFields =
      dto.customFields !== undefined
        ? await this.customFields.validateCustomFields(tenantId, 'CONTACT', dto.customFields)
        : undefined;
    const { customFields: _cf, ...rest } = dto;
    const result = await this.prisma.contact.updateMany({
      where: { id, tenantId },
      data: {
        ...rest,
        ...(customFields !== undefined ? { customFields } : {}),
        ...actorUpdateFields(actorUserId),
      },
    });
    if (result.count === 0) throw new NotFoundException(`Contact ${id} not found`);
    return this.findOne(tenantId, id);
  }

  async remove(tenantId: string, id: string): Promise<void> {
    await this.findOne(tenantId, id);
    await this.prisma.contact.updateMany({
      where: { id, tenantId },
      data: { deletedAt: new Date() },
    });
  }

  async listLeads(tenantId: string, contactId: string) {
    await this.findOne(tenantId, contactId);
    return this.prisma.lead.findMany({
      where: { tenantId, contactId, ...notDeleted },
      orderBy: { createdAt: 'desc' },
    });
  }

  async listOpportunities(tenantId: string, contactId: string) {
    await this.findOne(tenantId, contactId);
    return this.prisma.opportunity.findMany({
      where: { tenantId, contactId, ...notDeleted },
      orderBy: { createdAt: 'desc' },
    });
  }

  async listConversations(tenantId: string, contactId: string) {
    await this.findOne(tenantId, contactId);
    return this.prisma.conversation.findMany({
      where: { tenantId, contactId },
      orderBy: { updatedAt: 'desc' },
    });
  }
}
