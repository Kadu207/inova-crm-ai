import { Injectable, NotFoundException, Optional } from '@nestjs/common';
import { Conversation, ConversationStatus, Prisma, UserRole } from '../generated/prisma/client';
import { notDeleted } from '../common/soft-delete';
import { resolveChatwootIdentity } from '../common/chatwoot-channel';
import { PrismaService } from '../prisma/prisma.service';
import { EventsService } from '../events/events.service';
import { StorageService } from '../storage/storage.service';
import {
  CreateConversationDto,
  SyncConversationDto,
  UpdateConversationDto,
} from './dto/conversation.dto';
import {
  IdempotencyAttempt,
  IdempotencyService,
  IdempotentResult,
} from '../idempotency/idempotency.service';

const LAG_DEGRADED_MINUTES = 60;

export type BackfillMessageInput = {
  chatwootConversationId: number;
  chatwootMessageId: number;
  channel?: string;
  direction?: string;
  body?: string;
  sentAt?: string;
  isGroup?: boolean;
  title?: string;
  contentType?: string;
  dataBase64?: string;
  fileName?: string;
};

@Injectable()
export class ConversationsService {
  private readonly idempotency: IdempotencyService;
  constructor(
    private readonly prisma: PrismaService,
    private readonly events: EventsService,
    private readonly storage: StorageService,
    @Optional() idempotency?: IdempotencyService,
  ) {
    this.idempotency = idempotency ?? new IdempotencyService(prisma);
  }

  findAll(tenantId: string, channel?: string) {
    const normalized = channel?.trim().toLowerCase();
    const groupOnly = normalized === 'groups' || normalized === 'grupo';
    return this.prisma.conversation.findMany({
      where: {
        tenantId,
        ...(groupOnly ? { isGroup: true } : {}),
        ...(normalized && normalized !== 'all' && !groupOnly ? { channel: normalized } : {}),
      },
      orderBy: { lastMessageAt: 'desc' },
      include: {
        contact: {
          select: {
            id: true,
            name: true,
            phone: true,
            email: true,
            telegramUsername: true,
          },
        },
        lead: { select: { id: true, title: true, status: true } },
      },
    });
  }

  async syncHealth(tenantId: string) {
    const rows = await this.prisma.conversationMessage.groupBy({
      by: ['channel'],
      where: { tenantId },
      _count: { _all: true },
      _max: { sentAt: true },
    });
    const latest = rows.reduce<Date | null>((acc, row) => {
      const sent = row._max.sentAt;
      if (!sent) return acc;
      if (!acc || sent > acc) return sent;
      return acc;
    }, null);
    const lagMinutes = latest ? Math.round((Date.now() - latest.getTime()) / 60000) : null;
    return {
      channels: rows.map((row) => ({
        channel: row.channel ?? 'unknown',
        messages: row._count._all,
        latestAt: row._max.sentAt,
      })),
      lagMinutes,
      degraded: lagMinutes != null && lagMinutes > LAG_DEGRADED_MINUTES,
    };
  }

  async backfill(tenantId: string, messages: BackfillMessageInput[]) {
    let created = 0;
    let skipped = 0;
    for (const msg of messages) {
      const existing = await this.prisma.conversationMessage.findFirst({
        where: { tenantId, chatwootMessageId: msg.chatwootMessageId },
      });
      if (existing) {
        skipped += 1;
        continue;
      }
      const conv = await this.ensureBackfillConversation(tenantId, msg);
      let attachments: Prisma.InputJsonValue | undefined;
      if (msg.dataBase64) {
        const key = `${tenantId}/conversations/${conv.id}/${msg.chatwootMessageId}-${msg.fileName || 'file'}`;
        const body = Buffer.from(msg.dataBase64, 'base64');
        await this.storage.putObject(key, body, msg.contentType || 'application/octet-stream');
        attachments = [{ storageKey: key, fileName: msg.fileName }] as Prisma.InputJsonValue;
      }
      try {
        await this.prisma.conversationMessage.create({
          data: {
            tenantId,
            conversationId: conv.id,
            chatwootMessageId: msg.chatwootMessageId,
            direction: msg.direction === 'outbound' ? 'outbound' : 'inbound',
            channel: msg.channel ?? conv.channel,
            body: msg.body ?? null,
            contentType: msg.contentType ?? 'text',
            attachments,
            sentAt: msg.sentAt ? new Date(msg.sentAt) : new Date(),
          },
        });
      } catch (err) {
        // Corrida com o sync: unique(tenant, chatwootMessageId) = já existe.
        if ((err as { code?: unknown })?.code === 'P2002') {
          skipped += 1;
          continue;
        }
        throw err;
      }
      created += 1;
    }
    return { created, skipped };
  }

  private async ensureBackfillConversation(tenantId: string, msg: BackfillMessageInput) {
    const existing = await this.prisma.conversation.findFirst({
      where: { tenantId, chatwootId: msg.chatwootConversationId },
    });
    if (existing) {
      if (msg.isGroup && !existing.isGroup) {
        await this.prisma.conversation.update({
          where: { id: existing.id },
          data: { isGroup: true, title: msg.title ?? existing.title },
        });
      }
      return existing;
    }
    return this.prisma.conversation.create({
      data: {
        tenantId,
        chatwootId: msg.chatwootConversationId,
        channel: msg.channel ?? 'chatwoot',
        isGroup: Boolean(msg.isGroup),
        title: msg.title,
        status: 'OPEN',
        lastMessageAt: msg.sentAt ? new Date(msg.sentAt) : new Date(),
      },
    });
  }

  async findOne(tenantId: string, id: string) {
    const conv = await this.prisma.conversation.findFirst({
      where: { id, tenantId },
      include: {
        contact: {
          select: {
            id: true,
            name: true,
            phone: true,
            email: true,
            telegramUsername: true,
          },
        },
        lead: { select: { id: true, title: true, status: true } },
        messages: {
          where: { tenantId },
          orderBy: { sentAt: 'asc' },
          select: {
            id: true,
            direction: true,
            channel: true,
            body: true,
            contentType: true,
            attachments: true,
            sentAt: true,
            chatwootMessageId: true,
          },
        },
      },
    });
    if (!conv) throw new NotFoundException(`Conversation ${id} not found`);
    return conv;
  }

  async create(
    tenantId: string,
    dto: CreateConversationDto,
    attempt: IdempotencyAttempt = {},
  ): Promise<Conversation> {
    return (await this.createIdempotent(tenantId, dto, attempt)).result;
  }

  /** Spec 061 fatia 3 (classe C): claim + conversa + outbox atômicos. */
  async createIdempotent(
    tenantId: string,
    dto: CreateConversationDto,
    attempt: IdempotencyAttempt = {},
  ): Promise<IdempotentResult<Conversation>> {
    const pending: { payload: Record<string, unknown>; eventId: string }[] = [];
    const outcome = await this.idempotency.executeCreate<Conversation>({
      tenantId,
      attempt,
      operationId: 'conversation.create',
      resourceType: 'conversation',
      fingerprintPayload: { dto },
      replayRoles: [UserRole.ADMIN, UserRole.MANAGER, UserRole.SALES],
      create: async (tx) => {
        const conv = await tx.conversation.create({
          data: { tenantId, ...dto },
        });
        const payload = {
          conversationId: conv.id,
          chatwootId: conv.chatwootId,
        };
        const result = await this.events.publishInTx(tx, tenantId, 'conversation.created', payload);
        pending.push({ payload, eventId: result.eventId });
        return conv;
      },
      reload: (tx, id) => tx.conversation.findFirst({ where: { id, tenantId } }),
      snapshot: () =>
        pending.length
          ? {
              events: pending.map((e) => ({
                type: 'conversation.created',
                ...e,
              })),
            }
          : null,
    });
    for (const event of pending) {
      await this.events.dispatchAfterCommit(tenantId, 'conversation.created', event.payload, {
        eventId: event.eventId,
        duplicate: false,
      });
    }
    if (outcome.replayed) {
      const stored = (outcome.snapshot?.events ?? []) as {
        type: string;
        payload: Record<string, unknown>;
        eventId: string;
      }[];
      for (const event of stored) {
        await this.events.dispatchAfterCommit(tenantId, event.type, event.payload, {
          eventId: event.eventId,
          duplicate: false,
        });
      }
    }
    return outcome;
  }

  /**
   * Upsert conversation from Chatwoot; link contact/lead when identifiers present (RN-CONV-01/02).
   */
  async syncFromChatwoot(tenantId: string, dto: SyncConversationDto): Promise<Conversation> {
    const chatwootId = dto.conversationId;
    const identity = resolveChatwootIdentity(dto);
    const status = mapChatwootStatus(dto.status);

    let contactId = dto.contactId;
    if (
      !contactId &&
      (dto.phone ||
        dto.email ||
        dto.name ||
        identity.whatsappExternalId ||
        identity.telegramExternalId)
    ) {
      contactId = await this.resolveContactId(tenantId, {
        name: dto.name,
        phone: dto.phone,
        email: dto.email,
        whatsappExternalId: identity.whatsappExternalId,
        telegramExternalId: identity.telegramExternalId,
        telegramUsername: identity.telegramUsername,
      });
    }

    let leadId = dto.leadId;
    if (!leadId && contactId) {
      const openLead = await this.prisma.lead.findFirst({
        where: {
          tenantId,
          contactId,
          ...notDeleted,
          status: { in: ['NEW', 'CONTACTED', 'QUALIFIED'] },
        },
        orderBy: { createdAt: 'desc' },
      });
      leadId = openLead?.id;
    }

    if (chatwootId != null) {
      const existing = await this.prisma.conversation.findFirst({
        where: { tenantId, chatwootId },
      });
      if (existing) {
        await this.prisma.conversation.updateMany({
          where: { id: existing.id, tenantId },
          data: {
            ...(status ? { status } : {}),
            ...(contactId ? { contactId } : {}),
            ...(leadId ? { leadId } : {}),
            ...(dto.channel?.trim() ? { channel: identity.channel } : {}),
            lastMessageAt: new Date(),
            ...(dto.accountId != null ? { chatwootAccountId: dto.accountId } : {}),
          },
        });
        const conv = await this.findOne(tenantId, existing.id);
        // Spec 061 fatia 2b: sync repetido não republica resolved; só a
        // transição para RESOLVED publica.
        if (
          status === ConversationStatus.RESOLVED &&
          existing.status !== ConversationStatus.RESOLVED
        ) {
          await this.events.publish(tenantId, 'conversation.resolved', {
            conversationId: conv.id,
          });
        }
        return conv;
      }
    }

    let conv: Conversation;
    try {
      conv = await this.create(tenantId, {
        chatwootId: chatwootId ?? undefined,
        channel: identity.channel,
        status,
        contactId,
        leadId,
        ...(dto.accountId != null ? { chatwootAccountId: dto.accountId } : {}),
      });
    } catch (err) {
      // Corrida find-then-create: unique(tenant, chatwootId) converge
      // para a conversa vencedora em vez de 500 p/ o provedor retentar.
      const code = (err as { code?: unknown })?.code;
      if (code !== 'P2002' || chatwootId == null) throw err;
      const winner = await this.prisma.conversation.findFirst({
        where: { tenantId, chatwootId },
      });
      if (!winner) throw err;
      conv = winner;
    }
    await this.prisma.conversation.updateMany({
      where: { id: conv.id, tenantId },
      data: { lastMessageAt: new Date() },
    });
    return this.findOne(tenantId, conv.id);
  }

  async update(tenantId: string, id: string, dto: UpdateConversationDto): Promise<Conversation> {
    const current = await this.findOne(tenantId, id);
    const result = await this.prisma.conversation.updateMany({
      where: { id, tenantId },
      data: dto,
    });
    if (result.count === 0) throw new NotFoundException(`Conversation ${id} not found`);
    const conv = await this.findOne(tenantId, id);
    if (dto.status === 'RESOLVED' && current.status !== ConversationStatus.RESOLVED) {
      await this.events.publish(tenantId, 'conversation.resolved', {
        conversationId: conv.id,
      });
    }
    return conv;
  }

  private async resolveContactId(
    tenantId: string,
    input: {
      name?: string;
      phone?: string;
      email?: string;
      whatsappExternalId?: string;
      telegramExternalId?: string;
      telegramUsername?: string;
    },
  ): Promise<string | undefined> {
    const telegramPatch = {
      ...(input.telegramExternalId ? { telegramExternalId: input.telegramExternalId } : {}),
      ...(input.telegramUsername ? { telegramUsername: input.telegramUsername } : {}),
    };

    if (input.telegramExternalId) {
      const byTg = await this.prisma.contact.findFirst({
        where: {
          tenantId,
          telegramExternalId: input.telegramExternalId,
          ...notDeleted,
        },
      });
      if (byTg) {
        await this.prisma.contact.update({
          where: { id: byTg.id },
          data: {
            name: input.name?.trim() || byTg.name,
            phone: input.phone ?? byTg.phone,
            email: input.email ?? byTg.email,
            ...telegramPatch,
          },
        });
        return byTg.id;
      }
    }

    if (input.whatsappExternalId) {
      const byWa = await this.prisma.contact.findFirst({
        where: {
          tenantId,
          whatsappExternalId: input.whatsappExternalId,
          ...notDeleted,
        },
      });
      if (byWa) {
        await this.prisma.contact.update({
          where: { id: byWa.id },
          data: {
            name: input.name?.trim() || byWa.name,
            phone: input.phone ?? byWa.phone,
            email: input.email ?? byWa.email,
            ...telegramPatch,
          },
        });
        return byWa.id;
      }
    }
    if (input.email) {
      const byEmail = await this.prisma.contact.findFirst({
        where: { tenantId, email: input.email, ...notDeleted },
      });
      if (byEmail) {
        await this.prisma.contact.update({
          where: { id: byEmail.id },
          data: {
            whatsappExternalId: input.whatsappExternalId ?? byEmail.whatsappExternalId,
            phone: input.phone ?? byEmail.phone,
            name: input.name?.trim() || byEmail.name,
            ...telegramPatch,
          },
        });
        return byEmail.id;
      }
    }
    if (input.phone) {
      const byPhone = await this.prisma.contact.findFirst({
        where: { tenantId, phone: input.phone, ...notDeleted },
      });
      if (byPhone) {
        await this.prisma.contact.update({
          where: { id: byPhone.id },
          data: {
            whatsappExternalId: input.whatsappExternalId ?? byPhone.whatsappExternalId,
            email: input.email ?? byPhone.email,
            name: input.name?.trim() || byPhone.name,
            ...telegramPatch,
          },
        });
        return byPhone.id;
      }
    }
    if (
      !input.name &&
      !input.phone &&
      !input.email &&
      !input.whatsappExternalId &&
      !input.telegramExternalId
    ) {
      return undefined;
    }

    const created = await this.prisma.contact.create({
      data: {
        tenantId,
        name:
          input.name?.trim() ||
          input.phone ||
          input.email ||
          (input.telegramUsername ? `@${input.telegramUsername}` : undefined) ||
          input.telegramExternalId ||
          input.whatsappExternalId ||
          'Chatwoot contact',
        phone: input.phone,
        email: input.email,
        whatsappExternalId: input.whatsappExternalId,
        telegramExternalId: input.telegramExternalId,
        telegramUsername: input.telegramUsername,
      },
    });
    return created.id;
  }
}

function mapChatwootStatus(status?: string): ConversationStatus | undefined {
  if (!status) return undefined;
  switch (status.toLowerCase()) {
    case 'open':
      return ConversationStatus.OPEN;
    case 'resolved':
      return ConversationStatus.RESOLVED;
    case 'pending':
      return ConversationStatus.PENDING;
    case 'snoozed':
      return ConversationStatus.SNOOZED;
    default:
      return undefined;
  }
}
