import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Contact, Lead, LeadSource, LeadStatus, Opportunity, Prisma } from '@prisma/client';
import { actorCreateFields, actorUpdateFields, detailOwnerInclude } from '../common/audit-fields';
import { listResult, ListQueryInput, ListResult, parseListQuery } from '../common/list-query';
import { notDeleted } from '../common/soft-delete';
import { compileFilterToPrisma, parseSearchBody } from '../common/filter-engine/filter-engine';
import { AdvancedSearchDto } from '../common/dto/advanced-search.dto';
import { CustomFieldsService } from '../custom-fields/custom-fields.service';
import { PrismaService } from '../prisma/prisma.service';
import { ftsSearchPage, orderByIds } from '../common/full-text-search';
import {
  normalizeChatwootAttachments,
  resolveChatwootIdentity,
  resolveChatwootMessageDirection,
  detectInboundGroup,
} from '../common/chatwoot-channel';
import { EventsService } from '../events/events.service';
import {
  ConvertLeadDto,
  CreateLeadDto,
  InboundLeadDto,
  QualifyLeadDto,
  UpdateLeadDto,
} from './dto/lead.dto';

const OPEN_LEAD_STATUSES: LeadStatus[] = [
  LeadStatus.NEW,
  LeadStatus.CONTACTED,
  LeadStatus.QUALIFIED,
];

function parseChatwootSentAt(raw?: string): Date {
  if (!raw?.trim()) return new Date();
  const trimmed = raw.trim();
  if (/^\d+$/.test(trimmed)) {
    const n = Number(trimmed);
    // Chatwoot may send unix seconds or ms
    const ms = n < 1e12 ? n * 1000 : n;
    const fromUnix = new Date(ms);
    if (!Number.isNaN(fromUnix.getTime())) return fromUnix;
  }
  const parsed = new Date(trimmed);
  return Number.isNaN(parsed.getTime()) ? new Date() : parsed;
}

@Injectable()
export class LeadsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly events: EventsService,
    private readonly customFields: CustomFieldsService,
  ) {}

  async findAll(tenantId: string, query: ListQueryInput = {}): Promise<ListResult<Lead>> {
    const q = parseListQuery(query);
    const fts = q.q
      ? await ftsSearchPage(this.prisma, 'lead', tenantId, q.q, q.skip, q.pageSize)
      : null;
    if (fts && fts.ids.length === 0) {
      return listResult([], 0, q.page, q.pageSize);
    }
    const where: Prisma.LeadWhereInput = {
      tenantId,
      ...notDeleted,
      ...(q.status ? { status: q.status as LeadStatus } : {}),
      ...(q.assignedToId ? { assignedToId: q.assignedToId } : {}),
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
      const data = await this.prisma.lead.findMany({ where });
      return listResult(orderByIds(data, fts.ids), fts.total, q.page, q.pageSize);
    }
    const [data, total] = await Promise.all([
      this.prisma.lead.findMany({
        where,
        orderBy: { [q.sortField]: q.sortDir },
        skip: q.skip,
        take: q.pageSize,
      }),
      this.prisma.lead.count({ where }),
    ]);
    return listResult(data, total, q.page, q.pageSize);
  }

  async search(tenantId: string, body: AdvancedSearchDto): Promise<ListResult<Lead>> {
    const q = parseSearchBody(body);
    const where = compileFilterToPrisma('lead', tenantId, q.filter) as Prisma.LeadWhereInput;
    const [data, total] = await Promise.all([
      this.prisma.lead.findMany({
        where,
        orderBy: { [q.sortField]: q.sortDir },
        skip: q.skip,
        take: q.pageSize,
      }),
      this.prisma.lead.count({ where }),
    ]);
    return listResult(data, total, q.page, q.pageSize);
  }

  async findOne(tenantId: string, id: string) {
    const lead = await this.prisma.lead.findFirst({
      where: { id, tenantId, ...notDeleted },
      include: detailOwnerInclude,
    });
    if (!lead) {
      throw new NotFoundException(`Lead ${id} not found`);
    }
    return lead;
  }

  async create(tenantId: string, dto: CreateLeadDto, actorUserId?: string): Promise<Lead> {
    if (dto.contactId) {
      const dup = await this.findOpenLeadByContact(tenantId, dto.contactId);
      if (dup) {
        throw new BadRequestException(
          `Duplicate open lead for contact ${dto.contactId}: ${dup.id}`,
        );
      }
    }

    const customFields = await this.customFields.validateCustomFields(
      tenantId,
      'LEAD',
      dto.customFields,
    );

    const lead = await this.prisma.lead.create({
      data: {
        tenantId,
        title: dto.title,
        status: dto.status,
        source: dto.source,
        contactId: dto.contactId,
        companyId: dto.companyId,
        notes: dto.notes,
        customFields,
        ...actorCreateFields(actorUserId),
      },
    });

    await this.events.publish(tenantId, 'lead.created', {
      leadId: lead.id,
      source: lead.source,
      status: lead.status,
    });

    return lead;
  }

  /**
   * Chatwoot inbound: upsert Contact by phone/email, dedupe open Lead,
   * upsert Conversation linked to lead, persist message when applicable (Spec 033).
   */
  async inboundFromChatwoot(tenantId: string, dto: InboundLeadDto): Promise<Lead> {
    const identity = resolveChatwootIdentity(dto);
    const who =
      dto.name?.trim() ||
      dto.phone?.trim() ||
      dto.email?.trim() ||
      (identity.telegramUsername ? `@${identity.telegramUsername}` : undefined) ||
      identity.telegramExternalId ||
      identity.whatsappExternalId ||
      'Chatwoot contact';
    const snippet = dto.message?.trim().slice(0, 80);
    const title = snippet ? `Lead Chatwoot: ${who} — ${snippet}` : `Lead Chatwoot: ${who}`;
    // Short pointer only — full body lives in conversation_messages
    const noteLine = [
      dto.event ? `event=${dto.event}` : null,
      dto.accountId != null ? `accountId=${dto.accountId}` : null,
      dto.conversationId != null ? `conversationId=${dto.conversationId}` : null,
      identity.channel ? `channel=${identity.channel}` : null,
      dto.messageId != null ? `messageId=${dto.messageId}` : null,
      dto.phone ? `phone=${dto.phone}` : null,
      dto.email ? `email=${dto.email}` : null,
      identity.telegramExternalId ? `telegramExternalId=${identity.telegramExternalId}` : null,
      identity.whatsappExternalId ? `whatsappExternalId=${identity.whatsappExternalId}` : null,
    ]
      .filter(Boolean)
      .join('\n');

    const contact = await this.findOrCreateContact(tenantId, {
      name: dto.name?.trim() || who,
      phone: dto.phone?.trim() || undefined,
      email: dto.email?.trim() || undefined,
      whatsappExternalId: identity.whatsappExternalId,
      telegramExternalId: identity.telegramExternalId,
      telegramUsername: identity.telegramUsername,
    });

    const existing = await this.findOpenLeadByContact(tenantId, contact.id);
    let lead: Lead;

    if (existing) {
      const notes = [existing.notes, noteLine].filter(Boolean).join('\n---\n');
      await this.prisma.lead.updateMany({
        where: { id: existing.id, tenantId },
        data: {
          notes: notes || existing.notes,
          title: existing.title.startsWith('Lead Chatwoot:') ? title : existing.title,
        },
      });
      lead = await this.findOne(tenantId, existing.id);
      await this.events.publish(tenantId, 'lead.updated', {
        leadId: lead.id,
        status: lead.status,
        deduped: true,
      });
    } else {
      lead = await this.prisma.lead.create({
        data: {
          tenantId,
          title,
          source: LeadSource.CHATWOOT,
          contactId: contact.id,
          notes: noteLine || undefined,
          status: LeadStatus.NEW,
        },
      });
      await this.events.publish(tenantId, 'lead.created', {
        leadId: lead.id,
        source: lead.source,
        status: lead.status,
      });
    }

    if (dto.conversationId != null) {
      const conversationId = await this.upsertConversationForLead(tenantId, {
        chatwootId: dto.conversationId,
        accountId: dto.accountId,
        contactId: contact.id,
        leadId: lead.id,
        channel: identity.channel,
        channelProvided: Boolean(dto.channel?.trim()),
        isGroup: detectInboundGroup(dto),
        title: dto.name?.trim() || undefined,
      });
      await this.persistInboundMessage(tenantId, conversationId, identity.channel, dto);
    }

    return lead;
  }

  async update(
    tenantId: string,
    id: string,
    dto: UpdateLeadDto,
    actorUserId?: string,
  ): Promise<Lead> {
    await this.findOne(tenantId, id);
    const customFields =
      dto.customFields !== undefined
        ? await this.customFields.validateCustomFields(tenantId, 'LEAD', dto.customFields)
        : undefined;
    const { customFields: _cf, ...rest } = dto;
    const result = await this.prisma.lead.updateMany({
      where: { id, tenantId },
      data: {
        ...rest,
        ...(customFields !== undefined ? { customFields } : {}),
        ...actorUpdateFields(actorUserId),
      },
    });
    if (result.count === 0) throw new NotFoundException(`Lead ${id} not found`);
    const lead = await this.findOne(tenantId, id);

    await this.events.publish(tenantId, 'lead.updated', {
      leadId: lead.id,
      status: lead.status,
    });

    return lead;
  }

  async qualify(
    tenantId: string,
    id: string,
    dto: QualifyLeadDto = {},
    actorUserId?: string,
  ): Promise<Lead> {
    await this.findOne(tenantId, id);
    const score = dto.score ?? 80;
    const result = await this.prisma.lead.updateMany({
      where: { id, tenantId },
      data: { status: LeadStatus.QUALIFIED, score, ...actorUpdateFields(actorUserId) },
    });
    if (result.count === 0) throw new NotFoundException(`Lead ${id} not found`);
    const lead = await this.findOne(tenantId, id);

    await this.events.publish(tenantId, 'lead.qualified', {
      leadId: lead.id,
      score: lead.score,
    });

    return lead;
  }

  /**
   * Convert qualified/open lead into Opportunity on default (or given) pipeline stage.
   * RN-LEAD convert + opportunity.created + lead.converted.
   */
  async convert(
    tenantId: string,
    id: string,
    dto: ConvertLeadDto = {},
    actorUserId?: string,
  ): Promise<{ lead: Lead; opportunity: Opportunity }> {
    const lead = await this.findOne(tenantId, id);
    if (lead.status === LeadStatus.CONVERTED) {
      throw new BadRequestException(`Lead ${id} already converted`);
    }
    if (lead.status === LeadStatus.LOST || lead.status === LeadStatus.UNQUALIFIED) {
      throw new BadRequestException(`Lead ${id} cannot be converted from status ${lead.status}`);
    }

    const pipeline =
      dto.pipelineId != null
        ? await this.prisma.pipeline.findFirst({
            where: { id: dto.pipelineId, tenantId },
            include: { stages: { orderBy: { order: 'asc' } } },
          })
        : await this.prisma.pipeline.findFirst({
            where: { tenantId, isDefault: true },
            include: { stages: { orderBy: { order: 'asc' } } },
          });

    if (!pipeline) {
      throw new BadRequestException('No default pipeline for tenant — create a funil first');
    }

    const stage =
      dto.stageId != null ? pipeline.stages.find((s) => s.id === dto.stageId) : pipeline.stages[0];

    if (!stage || stage.pipelineId !== pipeline.id) {
      throw new BadRequestException('Stage does not belong to the selected pipeline');
    }

    const opportunity = await this.prisma.opportunity.create({
      data: {
        tenantId,
        pipelineId: pipeline.id,
        stageId: stage.id,
        leadId: lead.id,
        contactId: lead.contactId ?? undefined,
        title: dto.title?.trim() || lead.title,
        value: dto.value !== undefined ? new Prisma.Decimal(dto.value) : undefined,
        status: 'OPEN',
        ...actorCreateFields(actorUserId),
      },
    });

    const convertedResult = await this.prisma.lead.updateMany({
      where: { id: lead.id, tenantId },
      data: { status: LeadStatus.CONVERTED, ...actorUpdateFields(actorUserId) },
    });
    if (convertedResult.count === 0) throw new NotFoundException(`Lead ${id} not found`);
    const converted = await this.findOne(tenantId, id);

    await this.events.publish(tenantId, 'lead.converted', {
      leadId: converted.id,
      opportunityId: opportunity.id,
    });
    await this.events.publish(tenantId, 'opportunity.created', {
      opportunityId: opportunity.id,
      leadId: lead.id,
    });

    return { lead: converted, opportunity };
  }

  async remove(tenantId: string, id: string): Promise<void> {
    await this.findOne(tenantId, id);
    await this.prisma.lead.updateMany({
      where: { id, tenantId },
      data: { deletedAt: new Date() },
    });

    await this.events.publish(tenantId, 'lead.deleted', { leadId: id });
  }

  async listOpportunities(tenantId: string, leadId: string) {
    await this.findOne(tenantId, leadId);
    return this.prisma.opportunity.findMany({
      where: { tenantId, leadId, ...notDeleted },
      orderBy: { createdAt: 'desc' },
    });
  }

  async listConversations(tenantId: string, leadId: string) {
    await this.findOne(tenantId, leadId);
    return this.prisma.conversation.findMany({
      where: { tenantId, leadId },
      orderBy: { updatedAt: 'desc' },
    });
  }

  private async findOpenLeadByContact(tenantId: string, contactId: string): Promise<Lead | null> {
    return this.prisma.lead.findFirst({
      where: {
        tenantId,
        contactId,
        ...notDeleted,
        status: { in: OPEN_LEAD_STATUSES },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  private async findOrCreateContact(
    tenantId: string,
    input: {
      name: string;
      phone?: string;
      email?: string;
      whatsappExternalId?: string;
      telegramExternalId?: string;
      telegramUsername?: string;
    },
  ): Promise<Contact> {
    const telegramPatch = {
      ...(input.telegramExternalId ? { telegramExternalId: input.telegramExternalId } : {}),
      ...(input.telegramUsername ? { telegramUsername: input.telegramUsername } : {}),
    };

    if (input.telegramExternalId) {
      const byTg = await this.prisma.contact.findFirst({
        where: { tenantId, telegramExternalId: input.telegramExternalId, ...notDeleted },
      });
      if (byTg) {
        return this.prisma.contact.update({
          where: { id: byTg.id },
          data: {
            name: input.name || byTg.name,
            phone: input.phone ?? byTg.phone,
            email: input.email ?? byTg.email,
            ...telegramPatch,
          },
        });
      }
    }

    if (input.whatsappExternalId) {
      const byWa = await this.prisma.contact.findFirst({
        where: { tenantId, whatsappExternalId: input.whatsappExternalId, ...notDeleted },
      });
      if (byWa) {
        return this.prisma.contact.update({
          where: { id: byWa.id },
          data: {
            name: input.name || byWa.name,
            phone: input.phone ?? byWa.phone,
            email: input.email ?? byWa.email,
            ...telegramPatch,
          },
        });
      }
    }

    if (input.email) {
      const byEmail = await this.prisma.contact.findFirst({
        where: { tenantId, email: input.email, ...notDeleted },
      });
      if (byEmail) {
        return this.prisma.contact.update({
          where: { id: byEmail.id },
          data: {
            name: input.name || byEmail.name,
            phone: input.phone ?? byEmail.phone,
            whatsappExternalId: input.whatsappExternalId ?? byEmail.whatsappExternalId,
            ...telegramPatch,
          },
        });
      }
    }

    if (input.phone) {
      const byPhone = await this.prisma.contact.findFirst({
        where: { tenantId, phone: input.phone, ...notDeleted },
      });
      if (byPhone) {
        return this.prisma.contact.update({
          where: { id: byPhone.id },
          data: {
            name: input.name || byPhone.name,
            email: input.email ?? byPhone.email,
            whatsappExternalId: input.whatsappExternalId ?? byPhone.whatsappExternalId,
            ...telegramPatch,
          },
        });
      }
    }

    return this.prisma.contact.create({
      data: {
        tenantId,
        name: input.name,
        phone: input.phone,
        email: input.email,
        whatsappExternalId: input.whatsappExternalId,
        telegramExternalId: input.telegramExternalId,
        telegramUsername: input.telegramUsername,
      },
    });
  }

  private async upsertConversationForLead(
    tenantId: string,
    input: {
      chatwootId: number;
      accountId?: number;
      contactId: string;
      leadId: string;
      channel: string;
      channelProvided: boolean;
      isGroup?: boolean;
      title?: string;
    },
  ): Promise<string> {
    const existing = await this.prisma.conversation.findFirst({
      where: { tenantId, chatwootId: input.chatwootId },
    });

    if (existing) {
      await this.prisma.conversation.update({
        where: { id: existing.id },
        data: {
          contactId: input.contactId,
          leadId: input.leadId,
          lastMessageAt: new Date(),
          ...(input.accountId != null ? { chatwootAccountId: input.accountId } : {}),
          ...(input.channelProvided ? { channel: input.channel } : {}),
          ...(input.isGroup ? { isGroup: true, title: input.title } : {}),
        },
      });
      return existing.id;
    }

    const conv = await this.prisma.conversation.create({
      data: {
        tenantId,
        chatwootId: input.chatwootId,
        chatwootAccountId: input.accountId,
        contactId: input.contactId,
        leadId: input.leadId,
        channel: input.channel,
        isGroup: Boolean(input.isGroup),
        title: input.title,
        status: 'OPEN',
        lastMessageAt: new Date(),
      },
    });
    await this.events.publish(tenantId, 'conversation.created', {
      conversationId: conv.id,
      chatwootId: conv.chatwootId,
      leadId: input.leadId,
    });
    return conv.id;
  }

  /**
   * Persist Chatwoot message_created as ConversationMessage (idempotent by chatwootMessageId).
   * Skips activity / private notes.
   */
  private async persistInboundMessage(
    tenantId: string,
    conversationId: string,
    channel: string,
    dto: InboundLeadDto,
  ): Promise<void> {
    const direction = resolveChatwootMessageDirection({
      messageType: dto.messageType,
      private: dto.private,
    });
    if (!direction) return;

    // Without message payload and without messageId there is nothing durable to store
    const body = dto.message?.trim() || null;
    const attachments = normalizeChatwootAttachments(dto.attachments);
    if (!body && !attachments && dto.messageId == null) return;

    if (dto.messageId != null) {
      const existing = await this.prisma.conversationMessage.findFirst({
        where: { tenantId, chatwootMessageId: dto.messageId },
      });
      if (existing) return;
    }

    const safeSentAt = parseChatwootSentAt(dto.sentAt);

    let message;
    try {
      message = await this.prisma.conversationMessage.create({
        data: {
          tenantId,
          conversationId,
          chatwootMessageId: dto.messageId ?? null,
          direction,
          channel,
          body,
          contentType: dto.contentType?.trim() || 'text',
          attachments: attachments ? (attachments as unknown as Prisma.InputJsonValue) : undefined,
          sentAt: safeSentAt,
        },
      });
    } catch (err) {
      // Unique (tenantId, chatwootMessageId) race → treat as idempotent replay
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002' &&
        dto.messageId != null
      ) {
        return;
      }
      throw err;
    }

    const eventType =
      direction === 'outbound' ? 'conversation.message.sent' : 'conversation.message.received';
    await this.events.publish(tenantId, eventType, {
      conversationId,
      messageId: message.id,
      chatwootMessageId: message.chatwootMessageId,
      channel,
      direction,
    });
  }
}
