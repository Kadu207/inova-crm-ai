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
import { ContactSearchQueryDto } from './dto/contact-search.dto';
import { normalizeContactIdentity } from './contact-identity';
import { presentContact } from './contact-presenter';
import { SearchContext, assertContextAccess, supportNeedsVinculo } from './contact-search-access';
import {
  ContactSearchField,
  ContactSearchPlan,
  buildContactSearchPlan,
  escapeLike,
  parseSearchFields,
} from './contact-search-query';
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

  /**
   * Spec 076 Fatia 1 — Busca Global de Clientes (autocomplete, §6).
   * GET, leitura pura (sem auditoria). `document` SEMPRE mascarado. Permissão
   * por `context` conferida ANTES da query (403 genérico). SUPPORT em
   * service_orders/support é escopado às OS atribuídas a ele (§6.4.1).
   */
  async searchGlobal(
    tenantId: string,
    query: ContactSearchQueryDto,
    actor?: Actor,
  ): Promise<ContactSearchResponse> {
    const context = query.context as SearchContext;
    assertContextAccess(context, actor ?? null);

    const limit = Math.min(25, Math.max(1, query.limit ?? 10));
    const fields = parseSearchFields(query.fields);
    const plan = buildContactSearchPlan(query.q, fields);
    if (plan.empty) {
      return { data: [], limit, truncated: false };
    }

    const supportSub = actor && supportNeedsVinculo(context, actor.role) ? actor.sub : null;
    const sql = buildContactSearchSql(tenantId, plan, supportSub, limit + 1);
    const rows = await this.prisma.withTenant(tenantId, (tx) =>
      tx.$queryRaw<ContactSearchRow[]>(sql),
    );

    const truncated = rows.length > limit;
    const page = truncated ? rows.slice(0, limit) : rows;
    const data = page.map((row) => {
      const masked = presentContact(row, actor, { list: true });
      return {
        id: masked.id,
        type: masked.type ?? null,
        name: masked.name,
        document: masked.document ?? null,
        phone: masked.phone ?? null,
        whatsapp: masked.whatsapp ?? null,
        email: masked.email ?? null,
        instagram: masked.instagram ?? null,
        matchedField: row.matchedField,
      };
    });
    return { data, limit, truncated };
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

// ─── Spec 076 Fatia 1 — Busca Global (tipos + SQL) ───────────────────────────

export interface ContactSearchItem {
  id: string;
  type: string | null;
  name: string;
  document: string | null;
  phone: string | null;
  whatsapp: string | null;
  email: string | null;
  instagram: string | null;
  matchedField: ContactSearchField;
}

export interface ContactSearchResponse {
  data: ContactSearchItem[];
  limit: number;
  truncated: boolean;
}

/** Linha crua do $queryRaw (documento ainda sem máscara). */
type ContactSearchRow = ContactSearchItem & Record<string, unknown>;

/**
 * Expressões de busca — as MESMAS dos índices de expressão da migration
 * (§6.5). Sem entrada do usuário: `Prisma.raw` confiável.
 */
const SEARCH_EXPR = {
  name: Prisma.raw("lower(immutable_unaccent(coalesce(name, '')))"),
  document: Prisma.raw("regexp_replace(coalesce(document, ''), '[^0-9]', '', 'g')"),
  email: Prisma.raw("lower(coalesce(email, ''))"),
  phone: Prisma.raw(
    "regexp_replace(coalesce(phone, ''), '[^0-9]', '', 'g') || ' ' || " +
      "regexp_replace(coalesce(phone_secondary, ''), '[^0-9]', '', 'g') || ' ' || " +
      "regexp_replace(coalesce(whatsapp, ''), '[^0-9]', '', 'g')",
  ),
  instagram: Prisma.raw("lower(coalesce(instagram, ''))"),
} as const;

/** CASE de ranking de um campo de agulha única: exato(0)/prefixo(1)/parcial(2)/não(99). */
function singleRank(expr: Prisma.Sql, needle: string): { match: Prisma.Sql; rank: Prisma.Sql } {
  const esc = escapeLike(needle);
  const contains = `%${esc}%`;
  const prefix = `${esc}%`;
  return {
    match: Prisma.sql`${expr} LIKE ${contains}`,
    rank: Prisma.sql`CASE WHEN ${expr} = ${needle} THEN 0 WHEN ${expr} LIKE ${prefix} THEN 1 WHEN ${expr} LIKE ${contains} THEN 2 ELSE 99 END`,
  };
}

/**
 * Monta o SQL da Busca Global: WHERE tenant + soft-delete + OR dos campos do
 * plano (+ vínculo SUPPORT), ranking por CASE e LIMIT na própria query. Roda
 * sob `prisma.withTenant` (RLS `app.tenant_id`). Ordenação determinística:
 * rank (exato>prefixo>parcial) → nome → id.
 */
export function buildContactSearchSql(
  tenantId: string,
  plan: ContactSearchPlan,
  supportSub: string | null,
  limitPlus1: number,
): Prisma.Sql {
  const NINETY_NINE = Prisma.raw('99');
  const matches: Prisma.Sql[] = [];
  const ranks: Record<'name' | 'document' | 'phone' | 'email' | 'instagram', Prisma.Sql> = {
    name: NINETY_NINE,
    document: NINETY_NINE,
    phone: NINETY_NINE,
    email: NINETY_NINE,
    instagram: NINETY_NINE,
  };

  if (plan.name) {
    const joined = plan.name.words.join(' ');
    const wordConds = plan.name.words.map(
      (w) => Prisma.sql`${SEARCH_EXPR.name} LIKE ${`%${escapeLike(w)}%`}`,
    );
    const allWords = Prisma.sql`(${Prisma.join(wordConds, ' AND ')})`;
    matches.push(allWords);
    ranks.name = Prisma.sql`CASE WHEN ${SEARCH_EXPR.name} = ${joined} THEN 0 WHEN ${SEARCH_EXPR.name} LIKE ${`${escapeLike(joined)}%`} THEN 1 WHEN ${allWords} THEN 2 ELSE 99 END`;
  }
  if (plan.document) {
    const { match, rank } = singleRank(SEARCH_EXPR.document, plan.document.digits);
    matches.push(match);
    ranks.document = rank;
  }
  if (plan.phone) {
    const { match, rank } = singleRank(SEARCH_EXPR.phone, plan.phone.digits);
    matches.push(match);
    ranks.phone = rank;
  }
  if (plan.email) {
    const { match, rank } = singleRank(SEARCH_EXPR.email, plan.email.needle);
    matches.push(match);
    ranks.email = rank;
  }
  if (plan.instagram) {
    const { match, rank } = singleRank(SEARCH_EXPR.instagram, plan.instagram.needle);
    matches.push(match);
    ranks.instagram = rank;
  }

  const whereMatch = Prisma.join(matches, ' OR ');
  const vinculo =
    supportSub !== null
      ? Prisma.sql` AND id IN (SELECT contact_id FROM service_orders WHERE tenant_id = ${tenantId} AND assigned_to_id = ${supportSub} AND contact_id IS NOT NULL)`
      : Prisma.empty;

  return Prisma.sql`
    WITH base AS (
      SELECT id, person_type AS "type", name, document, phone, whatsapp, email, instagram,
        ${ranks.name} AS r_name,
        ${ranks.document} AS r_document,
        ${ranks.phone} AS r_phone,
        ${ranks.email} AS r_email,
        ${ranks.instagram} AS r_instagram
      FROM contacts
      WHERE tenant_id = ${tenantId}
        AND deleted_at IS NULL
        AND (${whereMatch})${vinculo}
    ),
    ranked AS (
      SELECT *, LEAST(r_name, r_document, r_phone, r_email, r_instagram) AS rank FROM base
    )
    SELECT id, "type", name, document, phone, whatsapp, email, instagram,
      CASE
        WHEN r_name = rank THEN 'name'
        WHEN r_document = rank THEN 'document'
        WHEN r_phone = rank THEN 'phone'
        WHEN r_email = rank THEN 'email'
        WHEN r_instagram = rank THEN 'instagram'
      END AS "matchedField"
    FROM ranked
    ORDER BY rank ASC, name ASC, id ASC
    LIMIT ${limitPlus1}
  `;
}
