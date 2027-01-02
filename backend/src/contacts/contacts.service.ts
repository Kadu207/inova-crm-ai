import { ConflictException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { Contact, Prisma, UserRole } from '../generated/prisma/client';
import { actorCreateFields, actorUpdateFields, detailAuditInclude } from '../common/audit-fields';
import { listResult, ListQueryInput, ListResult, parseListQuery } from '../common/list-query';
import { notDeleted } from '../common/soft-delete';
import { compileFilterToPrisma, parseSearchBody } from '../common/filter-engine/filter-engine';
import { AdvancedSearchDto } from '../common/dto/advanced-search.dto';
import { CustomFieldsService } from '../custom-fields/custom-fields.service';
import { ftsSearchPage, orderByIds } from '../common/full-text-search';
import { Actor } from '../common/document-access';
import { PrismaService } from '../prisma/prisma.service';
import { CreateContactDto, UpdateContactDto } from './dto/contact.dto';
import { normalizeContactIdentity } from './contact-identity';
import { presentContact } from './contact-presenter';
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

  async findAll(
    tenantId: string,
    query: ListQueryInput = {},
    actor?: Actor,
  ): Promise<ListResult<Contact>> {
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
      return listResult(
        this.maskList(orderByIds(data, fts.ids), actor),
        fts.total,
        q.page,
        q.pageSize,
      );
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
    return listResult(this.maskList(data, actor), total, q.page, q.pageSize);
  }

  async search(
    tenantId: string,
    body: AdvancedSearchDto,
    actor?: Actor,
  ): Promise<ListResult<Contact>> {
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
    return listResult(this.maskList(data, actor), total, q.page, q.pageSize);
  }

  /** Listagem/busca: documento SEMPRE mascarado, qualquer papel (Spec 076). */
  private maskList<T extends { document?: string | null }>(rows: T[], actor?: Actor): T[] {
    return rows.map((row) => presentContact(row, actor, { list: true }));
  }

  /** Busca crua (sem máscara) para uso interno: existência, update, relações. */
  private async getOrThrow(tenantId: string, id: string) {
    const contact = await this.prisma.contact.findFirst({
      where: { id, tenantId, ...notDeleted },
      include: detailAuditInclude,
    });
    if (!contact) throw new NotFoundException(`Contact ${id} not found`);
    return contact;
  }

  async findOne(tenantId: string, id: string, actor?: Actor) {
    return presentContact(await this.getOrThrow(tenantId, id), actor);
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
    const {
      customFields: _cf,
      personType,
      document,
      instagram,
      phoneSecondary,
      whatsapp,
      ...rest
    } = dto;
    // Spec 076: valida/normaliza identidade PF/PJ no backend (reusa client-data).
    const identity = normalizeContactIdentity({
      personType,
      document,
      instagram,
      phoneSecondary,
      whatsapp,
    });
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
            ...identity,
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
    actor?: Actor,
  ): Promise<Contact> {
    const current = await this.getOrThrow(tenantId, id);
    const customFields =
      dto.customFields !== undefined
        ? await this.customFields.validateCustomFields(tenantId, 'CONTACT', dto.customFields)
        : undefined;
    const {
      customFields: _cf,
      personType,
      document,
      instagram,
      phoneSecondary,
      whatsapp,
      ...rest
    } = dto;
    const identity = normalizeContactIdentity(
      { personType, document, instagram, phoneSecondary, whatsapp },
      { personType: current.personType, document: current.document },
    );
    // Optimistic concurrency (Spec 076, CodeRabbit #106 item 2): a identidade foi
    // validada contra o estado lido (current). Condicionar a escrita a esse mesmo
    // estado (personType/document, inclusive null) impede que dois PATCHes
    // concorrentes gravem uma combinação PF+CNPJ que a criação recusaria.
    // Re-review: só guardamos a identidade quando o PATCH a toca (personType ou
    // document no dto — o caso de troca de tipo sem reenviar documento cai em
    // personType !== undefined). Um PATCH só de name/customFields não passa a
    // depender da identidade e não sofre 409 por mudança concorrente alheia.
    const touchesIdentity = personType !== undefined || document !== undefined;
    const result = await this.prisma.contact.updateMany({
      where: {
        id,
        tenantId,
        ...(touchesIdentity ? { personType: current.personType, document: current.document } : {}),
      },
      data: {
        ...rest,
        ...identity,
        ...(customFields !== undefined ? { customFields } : {}),
        ...actorUpdateFields(actorUserId),
      },
    });
    if (result.count === 0) {
      // 0 linhas: ou o contato sumiu (404) ou mudou entre leitura e escrita (409).
      const stillExists = await this.prisma.contact.findFirst({
        where: { id, tenantId, ...notDeleted },
        select: { id: true },
      });
      if (stillExists) {
        throw new ConflictException(
          'O cadastro do cliente mudou durante a edição (tipo/documento). Recarregue e tente novamente.',
        );
      }
      throw new NotFoundException(`Contact ${id} not found`);
    }
    return presentContact(await this.getOrThrow(tenantId, id), actor);
  }

  async remove(tenantId: string, id: string): Promise<void> {
    await this.getOrThrow(tenantId, id);
    await this.prisma.contact.updateMany({
      where: { id, tenantId },
      data: { deletedAt: new Date() },
    });
  }

  async listLeads(tenantId: string, contactId: string) {
    await this.getOrThrow(tenantId, contactId);
    return this.prisma.lead.findMany({
      where: { tenantId, contactId, ...notDeleted },
      orderBy: { createdAt: 'desc' },
    });
  }

  async listOpportunities(tenantId: string, contactId: string) {
    await this.getOrThrow(tenantId, contactId);
    return this.prisma.opportunity.findMany({
      where: { tenantId, contactId, ...notDeleted },
      orderBy: { createdAt: 'desc' },
    });
  }

  async listConversations(tenantId: string, contactId: string) {
    await this.getOrThrow(tenantId, contactId);
    return this.prisma.conversation.findMany({
      where: { tenantId, contactId },
      orderBy: { updatedAt: 'desc' },
    });
  }
}
