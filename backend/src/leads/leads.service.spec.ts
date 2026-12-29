import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { LeadStatus, LeadSource } from '../generated/prisma/client';
import { LeadsService } from './leads.service';
import { PrismaService } from '../prisma/prisma.service';
import { EventsService } from '../events/events.service';
import { CustomFieldsService } from '../custom-fields/custom-fields.service';

const tenantId = 'tenant-1';

const mockLead = {
  id: 'lead-1',
  tenantId,
  title: 'Test Lead',
  status: LeadStatus.NEW,
  source: LeadSource.MANUAL,
  contactId: 'contact-1',
  companyId: null,
  assignedToId: null,
  score: 0,
  notes: null,
  createdAt: new Date(),
  updatedAt: new Date(),
};

describe('LeadsService', () => {
  let service: LeadsService;
  let prisma: {
    lead: {
      findMany: jest.Mock;
      findFirst: jest.Mock;
      create: jest.Mock;
      update: jest.Mock;
      updateMany: jest.Mock;
      delete: jest.Mock;
      count: jest.Mock;
    };
    contact: { findFirst: jest.Mock; create: jest.Mock; update: jest.Mock };
    conversation: {
      findFirst: jest.Mock;
      create: jest.Mock;
      update: jest.Mock;
    };
    conversationMessage: { findFirst: jest.Mock; create: jest.Mock };
    pipeline: { findFirst: jest.Mock };
    opportunity: { create: jest.Mock };
  };
  let events: { publish: jest.Mock };

  beforeEach(async () => {
    prisma = {
      lead: {
        findMany: jest.fn(),
        findFirst: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
        updateMany: jest.fn(),
        delete: jest.fn(),
        count: jest.fn().mockResolvedValue(0),
      },
      contact: { findFirst: jest.fn(), create: jest.fn(), update: jest.fn() },
      conversation: {
        findFirst: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
      },
      conversationMessage: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({
          id: 'msg-1',
          chatwootMessageId: 1001,
          direction: 'inbound',
          channel: 'whatsapp',
        }),
      },
      pipeline: { findFirst: jest.fn() },
      opportunity: { create: jest.fn() },
    };
    // Spec 061 fatias 2b/3: criação/convert/inbound rodam na transação do
    // núcleo; o fake executa com ele mesmo como tx e claim sempre novo.
    const p = prisma as Record<string, unknown>;
    p.withTenant = jest.fn((_t: string, fn: (tx: unknown) => Promise<unknown>) => fn(prisma));
    p.$queryRaw = jest.fn().mockResolvedValue([{ id: 'claim-1' }]);
    p.$executeRaw = jest.fn().mockResolvedValue(1);
    (prisma.lead as Record<string, unknown>).findFirstOrThrow = jest.fn(async () => ({
      ...mockLead,
      status: LeadStatus.CONVERTED,
    }));
    events = {
      publish: jest.fn().mockResolvedValue(undefined),
      publishInTx: jest.fn().mockResolvedValue({ eventId: 'ev-1', duplicate: false }),
      dispatchAfterCommit: jest.fn().mockResolvedValue(undefined),
    } as never;

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        LeadsService,
        { provide: PrismaService, useValue: prisma },
        { provide: EventsService, useValue: events },
        {
          provide: CustomFieldsService,
          useValue: {
            validateCustomFields: jest.fn().mockResolvedValue(undefined),
          },
        },
      ],
    }).compile();

    service = module.get(LeadsService);
  });

  it('findAll returns tenant-scoped leads', async () => {
    prisma.lead.findMany.mockResolvedValue([mockLead]);
    prisma.lead.count.mockResolvedValue(1);
    const result = await service.findAll(tenantId);
    expect(result.data).toHaveLength(1);
    expect(result.meta.total).toBe(1);
    expect(prisma.lead.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ tenantId, deletedAt: null }),
      }),
    );
  });

  it('findOne throws when lead not in tenant', async () => {
    prisma.lead.findFirst.mockResolvedValue(null);
    await expect(service.findOne(tenantId, 'missing')).rejects.toThrow(NotFoundException);
  });

  it('create publishes lead.created event', async () => {
    prisma.lead.create.mockResolvedValue(mockLead);
    const result = await service.create(tenantId, { title: 'Test Lead' });
    expect(result.id).toBe('lead-1');
    // Fatia 3: lead.created nasce no outbox na transação do claim.
    expect((events as never as { publishInTx: jest.Mock }).publishInTx).toHaveBeenCalledWith(
      expect.anything(),
      tenantId,
      'lead.created',
      expect.objectContaining({ leadId: 'lead-1' }),
    );
  });

  it('qualify updates status and publishes lead.qualified', async () => {
    const qualified = { ...mockLead, status: LeadStatus.QUALIFIED, score: 80 };
    prisma.lead.findFirst.mockResolvedValueOnce(mockLead).mockResolvedValueOnce(qualified);
    prisma.lead.updateMany.mockResolvedValue({ count: 1 });

    const result = await service.qualify(tenantId, 'lead-1', { score: 80 });
    expect(result.status).toBe(LeadStatus.QUALIFIED);
    // Classe B: só quem reivindica status != QUALIFIED publica.
    expect(prisma.lead.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: 'lead-1',
          tenantId,
          status: { not: LeadStatus.QUALIFIED },
        },
      }),
    );
    expect(events.publish).toHaveBeenCalledWith(
      tenantId,
      'lead.qualified',
      expect.objectContaining({ leadId: 'lead-1' }),
    );
  });

  it('inbound dedupes open lead by phone contact', async () => {
    prisma.contact.findFirst.mockResolvedValue({
      id: 'contact-1',
      name: 'Alice',
      phone: '+5511999',
      email: null,
    });
    prisma.contact.update.mockResolvedValue({
      id: 'contact-1',
      name: 'Alice',
      phone: '+5511999',
      email: null,
    });
    prisma.lead.findFirst
      .mockResolvedValueOnce(mockLead) // findOpenLeadByContact / findOne path
      .mockResolvedValueOnce({ ...mockLead, notes: 'message=oi' });
    prisma.lead.updateMany.mockResolvedValue({ count: 1 });
    prisma.conversation.findFirst.mockResolvedValue(null);
    prisma.conversation.create.mockResolvedValue({ id: 'conv-1' });

    const result = await service.inboundFromChatwoot(tenantId, {
      name: 'Alice',
      phone: '+5511999',
      message: 'oi',
      conversationId: 42,
      event: 'message_created',
    });

    expect(result).not.toBeNull();
    expect(result?.id).toBe('lead-1');
    expect(prisma.lead.create).not.toHaveBeenCalled();
    expect(prisma.lead.updateMany).toHaveBeenCalled();
    expect(events.publish).toHaveBeenCalledWith(
      tenantId,
      'lead.updated',
      expect.objectContaining({ deduped: true }),
      expect.anything(),
    );
  });

  it('inbound upserts by whatsappExternalId when phone missing', async () => {
    prisma.contact.findFirst.mockResolvedValue(null);
    prisma.contact.create.mockResolvedValue({
      id: 'contact-wa',
      name: 'Sem Telefone',
      phone: null,
      email: null,
      whatsappExternalId: '5511999999999',
    });
    prisma.lead.findFirst.mockResolvedValue(null);
    prisma.lead.create.mockResolvedValue({
      ...mockLead,
      id: 'lead-wa',
      contactId: 'contact-wa',
      source: LeadSource.CHATWOOT,
    });
    prisma.conversation.findFirst.mockResolvedValue(null);
    prisma.conversation.create.mockResolvedValue({ id: 'conv-wa' });

    const result = await service.inboundFromChatwoot(tenantId, {
      name: 'Sem Telefone',
      whatsappExternalId: '5511999999999',
      message: 'oi sem phone',
      conversationId: 99,
    });

    expect(result).not.toBeNull();
    expect(result?.id).toBe('lead-wa');
    expect(prisma.contact.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        whatsappExternalId: '5511999999999',
        phone: undefined,
      }),
    });
  });

  it('inbound telegram stores telegram id and does not write whatsappExternalId', async () => {
    prisma.contact.findFirst.mockResolvedValue(null);
    prisma.contact.create.mockResolvedValue({
      id: 'contact-tg',
      name: 'Ada',
      phone: null,
      email: null,
      telegramExternalId: '99887766',
      telegramUsername: 'ada',
    });
    prisma.lead.findFirst.mockResolvedValue(null);
    prisma.lead.create.mockResolvedValue({
      ...mockLead,
      id: 'lead-tg',
      contactId: 'contact-tg',
      source: LeadSource.CHATWOOT,
    });
    prisma.conversation.findFirst.mockResolvedValue(null);
    prisma.conversation.create.mockResolvedValue({
      id: 'conv-tg',
      channel: 'telegram',
    });

    const result = await service.inboundFromChatwoot(tenantId, {
      name: 'Ada',
      channel: 'Channel::Telegram',
      senderIdentifier: '99887766',
      whatsappExternalId: '99887766',
      telegramUsername: '@ada',
      message: 'oi telegram',
      conversationId: 7,
    });

    expect(result).not.toBeNull();
    expect(result?.source).toBe(LeadSource.CHATWOOT);
    expect(prisma.contact.findFirst).toHaveBeenCalledWith({
      where: expect.objectContaining({
        tenantId,
        telegramExternalId: '99887766',
        deletedAt: null,
      }),
    });
    expect(prisma.contact.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        tenantId,
        telegramExternalId: '99887766',
        telegramUsername: 'ada',
        whatsappExternalId: undefined,
      }),
    });
    expect(prisma.conversation.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ channel: 'telegram', tenantId }),
    });
  });

  it('inbound telegram lookup stays inside the tenant', async () => {
    prisma.contact.findFirst.mockResolvedValue({
      id: 'contact-tg',
      name: 'Ada',
      telegramExternalId: '99887766',
    });
    prisma.contact.update.mockResolvedValue({
      id: 'contact-tg',
      name: 'Ada',
      telegramExternalId: '99887766',
    });
    prisma.lead.findFirst.mockResolvedValue(mockLead);
    prisma.lead.updateMany.mockResolvedValue({ count: 1 });
    prisma.conversation.findFirst.mockResolvedValue({ id: 'conv-tg' });
    prisma.conversation.update.mockResolvedValue({ id: 'conv-tg' });

    await service.inboundFromChatwoot('tenant-b', {
      channel: 'Channel::Telegram',
      senderIdentifier: '99887766',
      conversationId: 8,
    });

    expect(prisma.contact.findFirst).toHaveBeenCalledWith({
      where: expect.objectContaining({
        tenantId: 'tenant-b',
        telegramExternalId: '99887766',
      }),
    });
    expect(prisma.conversation.findFirst).toHaveBeenCalledWith({
      where: { tenantId: 'tenant-b', chatwootId: 8 },
    });
  });

  it('inbound persists message and publishes conversation.message.received', async () => {
    prisma.contact.findFirst.mockResolvedValue(null);
    prisma.contact.create.mockResolvedValue({
      id: 'contact-1',
      name: 'Alice',
      phone: '+5511999',
    });
    prisma.lead.findFirst.mockResolvedValue(null);
    prisma.lead.create.mockResolvedValue({
      ...mockLead,
      source: LeadSource.CHATWOOT,
    });
    prisma.conversation.findFirst.mockResolvedValue(null);
    prisma.conversation.create.mockResolvedValue({
      id: 'conv-1',
      channel: 'whatsapp',
    });
    prisma.conversationMessage.create.mockResolvedValue({
      id: 'msg-wa',
      chatwootMessageId: 555,
      direction: 'inbound',
      channel: 'whatsapp',
    });

    await service.inboundFromChatwoot(tenantId, {
      name: 'Alice',
      phone: '+5511999',
      channel: 'Channel::Whatsapp',
      message: 'olá whatsapp',
      messageId: 555,
      messageType: 0,
      conversationId: 42,
    });

    expect(prisma.conversationMessage.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        tenantId,
        conversationId: 'conv-1',
        chatwootMessageId: 555,
        direction: 'inbound',
        channel: 'whatsapp',
        body: 'olá whatsapp',
      }),
    });
    expect(events.publish).toHaveBeenCalledWith(
      tenantId,
      'conversation.message.received',
      expect.objectContaining({
        conversationId: 'conv-1',
        messageId: 'msg-wa',
      }),
    );
    expect(prisma.lead.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        notes: expect.not.stringContaining('message=olá whatsapp'),
      }),
    });
  });

  it('inbound message replay with same chatwootMessageId does not duplicate', async () => {
    prisma.contact.findFirst.mockResolvedValue({
      id: 'contact-1',
      name: 'Alice',
      whatsappExternalId: '5511999999999',
    });
    prisma.contact.update.mockResolvedValue({
      id: 'contact-1',
      name: 'Alice',
      whatsappExternalId: '5511999999999',
    });
    prisma.lead.findFirst.mockResolvedValueOnce(mockLead).mockResolvedValueOnce(mockLead);
    prisma.lead.updateMany.mockResolvedValue({ count: 1 });
    prisma.conversation.findFirst.mockResolvedValue({ id: 'conv-1' });
    prisma.conversation.update.mockResolvedValue({ id: 'conv-1' });
    prisma.conversationMessage.findFirst.mockResolvedValue({
      id: 'msg-existing',
      chatwootMessageId: 555,
    });

    await service.inboundFromChatwoot(tenantId, {
      name: 'Alice',
      whatsappExternalId: '5511999999999',
      message: 'replay',
      messageId: 555,
      messageType: 0,
      conversationId: 42,
      channel: 'Channel::Whatsapp',
    });

    expect(prisma.conversationMessage.create).not.toHaveBeenCalled();
  });

  it('inbound skips private and activity messages', async () => {
    prisma.conversation.findFirst.mockResolvedValue({
      id: 'conv-1',
      contactId: 'contact-1',
      leadId: 'lead-1',
    });
    prisma.lead.findFirst.mockResolvedValue(mockLead);

    const privateResult = await service.inboundFromChatwoot(tenantId, {
      name: 'Alice',
      whatsappExternalId: '5511999999999',
      message: 'nota interna',
      messageId: 9,
      messageType: 0,
      private: true,
      conversationId: 42,
      channel: 'Channel::Whatsapp',
    });
    expect(privateResult?.id).toBe('lead-1');
    expect(prisma.conversationMessage.create).not.toHaveBeenCalled();

    const activityResult = await service.inboundFromChatwoot(tenantId, {
      name: 'Alice',
      whatsappExternalId: '5511999999999',
      message: 'activity',
      messageId: 10,
      messageType: 2,
      conversationId: 42,
      channel: 'Channel::Whatsapp',
    });
    expect(activityResult?.id).toBe('lead-1');
    expect(prisma.conversationMessage.create).not.toHaveBeenCalled();
    expect(prisma.contact.create).not.toHaveBeenCalled();
    expect(prisma.lead.create).not.toHaveBeenCalled();
    expect(prisma.lead.updateMany).not.toHaveBeenCalled();
  });

  it('inbound web second message in same conversation reuses contact and open lead', async () => {
    // Anonymous web visitor: no phone, email or external id. The existing
    // conversation is the only stable identity between messages.
    prisma.conversation.findFirst.mockResolvedValue({
      id: 'conv-web',
      contactId: 'contact-web',
      leadId: 'lead-web',
    });
    prisma.contact.findFirst.mockResolvedValue({
      id: 'contact-web',
      name: 'little-snowflake-964',
      phone: null,
      email: null,
    });
    prisma.contact.update.mockResolvedValue({
      id: 'contact-web',
      name: 'little-snowflake-964',
      phone: null,
      email: null,
    });
    prisma.lead.findFirst
      .mockResolvedValueOnce({
        ...mockLead,
        id: 'lead-web',
        contactId: 'contact-web',
        title: 'Lead Chatwoot: little-snowflake-964 — primeira mensagem',
        source: LeadSource.CHATWOOT,
      })
      .mockResolvedValueOnce({
        ...mockLead,
        id: 'lead-web',
        contactId: 'contact-web',
        title: 'Lead Chatwoot: little-snowflake-964 — segunda mensagem',
        source: LeadSource.CHATWOOT,
      });
    prisma.lead.updateMany.mockResolvedValue({ count: 1 });
    prisma.conversation.update.mockResolvedValue({ id: 'conv-web' });

    const result = await service.inboundFromChatwoot(tenantId, {
      name: 'little-snowflake-964',
      channel: 'Channel::WebWidget',
      message: 'segunda mensagem',
      messageId: 1002,
      messageType: 0,
      event: 'message_created',
      conversationId: 394,
    });

    expect(result?.id).toBe('lead-web');
    expect(prisma.contact.create).not.toHaveBeenCalled();
    expect(prisma.lead.create).not.toHaveBeenCalled();
    expect(prisma.lead.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'lead-web', tenantId } }),
    );
    expect(events.publish).toHaveBeenCalledWith(
      tenantId,
      'lead.updated',
      expect.objectContaining({ leadId: 'lead-web', deduped: true }),
      // Fatia 2b: chave determinística da mensagem no evento.
      { idempotencyKey: 'lead.updated:chatwoot-message:1002' },
    );
  });

  it('inbound automatic widget event without conversation lead creates nothing', async () => {
    prisma.conversation.findFirst.mockResolvedValue(null);

    const result = await service.inboundFromChatwoot(tenantId, {
      name: 'little-snowflake-964',
      channel: 'Channel::WebWidget',
      message: 'Seja notificado por e-mail',
      messageType: 2,
      contentType: 'input_email',
      event: 'message_created',
      conversationId: 394,
    });

    expect(result).toBeNull();
    expect(prisma.contact.create).not.toHaveBeenCalled();
    expect(prisma.lead.create).not.toHaveBeenCalled();
    expect(prisma.conversationMessage.create).not.toHaveBeenCalled();
  });

  it('inbound non-message webhook event creates no lead', async () => {
    prisma.conversation.findFirst.mockResolvedValue(null);

    const result = await service.inboundFromChatwoot(tenantId, {
      name: 'little-snowflake-964',
      channel: 'Channel::WebWidget',
      message: 'primeira mensagem',
      event: 'conversation_created',
      conversationId: 394,
    });

    expect(result).toBeNull();
    expect(prisma.contact.create).not.toHaveBeenCalled();
    expect(prisma.lead.create).not.toHaveBeenCalled();
  });

  it('convert creates opportunity and marks CONVERTED', async () => {
    const converted = { ...mockLead, status: LeadStatus.CONVERTED };
    prisma.lead.findFirst.mockResolvedValueOnce(mockLead).mockResolvedValueOnce(converted);
    prisma.pipeline.findFirst.mockResolvedValue({
      id: 'pipe-1',
      stages: [{ id: 'stage-1', pipelineId: 'pipe-1', order: 1 }],
    });
    prisma.opportunity.create.mockResolvedValue({
      id: 'opp-1',
      leadId: 'lead-1',
      stageId: 'stage-1',
    });
    prisma.lead.updateMany.mockResolvedValue({ count: 1 });

    const result = await service.convert(tenantId, 'lead-1', {});
    expect(result.lead.status).toBe(LeadStatus.CONVERTED);
    expect(result.opportunity.id).toBe('opp-1');
    expect(prisma.lead.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: 'lead-1', tenantId }),
      }),
    );
    // Classe B: eventos da conversão nascem no outbox da mesma transação.
    expect((events as never as { publishInTx: jest.Mock }).publishInTx).toHaveBeenCalledWith(
      expect.anything(),
      tenantId,
      'lead.converted',
      expect.objectContaining({ opportunityId: 'opp-1' }),
    );
  });

  it('convert rejects already converted lead', async () => {
    prisma.lead.findFirst.mockResolvedValue({
      ...mockLead,
      status: LeadStatus.CONVERTED,
    });
    await expect(service.convert(tenantId, 'lead-1', {})).rejects.toThrow(BadRequestException);
  });
});
