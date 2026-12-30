import { Test, TestingModule } from '@nestjs/testing';
import { ConversationStatus, LeadStatus, OpportunityStatus } from '../generated/prisma/client';
import { DashboardService } from './dashboard.service';
import { PrismaService } from '../prisma/prisma.service';

describe('DashboardService', () => {
  let service: DashboardService;
  let prisma: {
    lead: { count: jest.Mock; findMany: jest.Mock; groupBy: jest.Mock };
    opportunity: { count: jest.Mock; aggregate: jest.Mock; findMany: jest.Mock };
    conversation: { count: jest.Mock; findMany: jest.Mock; groupBy: jest.Mock };
    serviceOrder: { groupBy: jest.Mock };
    company: { findMany: jest.Mock };
    contact: { findMany: jest.Mock };
  };

  beforeEach(async () => {
    prisma = {
      lead: { count: jest.fn(), findMany: jest.fn(), groupBy: jest.fn() },
      opportunity: { count: jest.fn(), aggregate: jest.fn(), findMany: jest.fn() },
      conversation: { count: jest.fn(), findMany: jest.fn(), groupBy: jest.fn() },
      serviceOrder: { groupBy: jest.fn() },
      company: { findMany: jest.fn() },
      contact: { findMany: jest.fn() },
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [DashboardService, { provide: PrismaService, useValue: prisma }],
    }).compile();

    service = module.get(DashboardService);
  });

  it('getSummary returns tenant-scoped KPI counts and pipeline value', async () => {
    prisma.lead.count.mockResolvedValue(5);
    prisma.opportunity.count.mockResolvedValue(3);
    prisma.conversation.count.mockResolvedValue(2);
    prisma.opportunity.aggregate.mockResolvedValue({ _sum: { value: 15000 } });

    const result = await service.getSummary('t1');

    expect(result).toEqual({
      leadsActive: 5,
      opportunitiesOpen: 3,
      conversationsOpen: 2,
      pipelineValue: 15000,
    });
    expect(prisma.lead.count).toHaveBeenCalledWith({
      where: {
        tenantId: 't1',
        deletedAt: null,
        status: {
          notIn: [LeadStatus.CONVERTED, LeadStatus.LOST, LeadStatus.UNQUALIFIED],
        },
      },
    });
    expect(prisma.opportunity.count).toHaveBeenCalledWith({
      where: { tenantId: 't1', deletedAt: null, status: OpportunityStatus.OPEN },
    });
    expect(prisma.conversation.count).toHaveBeenCalledWith({
      where: {
        tenantId: 't1',
        status: { in: [ConversationStatus.OPEN, ConversationStatus.PENDING] },
      },
    });
  });

  it('getActivity merges tenant-scoped rows newest first and respects limit', async () => {
    const tOlder = new Date('2026-07-01T10:00:00.000Z');
    const tNewer = new Date('2026-07-02T10:00:00.000Z');

    prisma.lead.findMany.mockResolvedValue([{ id: 'l1', title: 'Lead A', updatedAt: tOlder }]);
    prisma.opportunity.findMany.mockResolvedValue([]);
    prisma.conversation.findMany.mockResolvedValue([]);
    prisma.company.findMany.mockResolvedValue([{ id: 'c1', name: 'Acme', updatedAt: tNewer }]);
    prisma.contact.findMany.mockResolvedValue([]);

    const result = await service.getActivity('t1', 10);

    expect(result).toHaveLength(2);
    expect(result[0]).toMatchObject({
      kind: 'company',
      label: 'Acme',
      href: '/empresas/c1',
    });
    expect(result[1]).toMatchObject({
      kind: 'lead',
      label: 'Lead A',
      href: '/leads/l1',
    });
    expect(prisma.lead.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { tenantId: 't1', deletedAt: null } }),
    );
  });

  describe('getCharts (spec 074)', () => {
    const now = new Date('2026-12-29T15:00:00.000Z'); // 12h em America/Sao_Paulo

    function mockCharts() {
      prisma.lead.groupBy.mockResolvedValue([
        { status: 'NEW', _count: { _all: 6 } },
        { status: 'QUALIFIED', _count: { _all: 3 } },
        { status: 'CONVERTED', _count: { _all: 1 } },
      ]);
      prisma.conversation.groupBy.mockResolvedValue([
        { channel: 'whatsapp', _count: { _all: 5 } },
        { channel: 'Channel::Whatsapp', _count: { _all: 3 } },
        { channel: 'Channel::Api', _count: { _all: 2 } },
        { channel: 'telegram', _count: { _all: 4 } },
        { channel: null, _count: { _all: 1 } },
      ]);
      prisma.lead.findMany.mockResolvedValue([
        { createdAt: new Date('2026-12-01T02:30:00.000Z') }, // 30/11 23h30 SP
        { createdAt: new Date('2026-12-10T12:00:00.000Z') },
        { createdAt: new Date('2026-07-15T12:00:00.000Z') },
      ]);
      prisma.serviceOrder.groupBy.mockResolvedValue([
        { status: 'COMPLETED', _count: { _all: 4 } },
        { status: 'OPEN', _count: { _all: 2 } },
      ]);
    }

    it('pizza de leads por status: ordem do funil, zeros e percentual do backend', async () => {
      mockCharts();
      const r = await service.getCharts('t1', now);
      expect(r.leadsByStatus.total).toBe(10);
      expect(r.leadsByStatus.slices.map((s) => [s.key, s.value, s.percent])).toEqual([
        ['NEW', 6, 60],
        ['CONTACTED', 0, 0],
        ['QUALIFIED', 3, 30],
        ['UNQUALIFIED', 0, 0],
        ['CONVERTED', 1, 10],
        ['LOST', 0, 0],
      ]);
      expect(prisma.lead.groupBy).toHaveBeenCalledWith(
        expect.objectContaining({ where: { tenantId: 't1', deletedAt: null } }),
      );
    });

    it('pizza de conversas funde variantes de canal e ordena desc', async () => {
      mockCharts();
      const r = await service.getCharts('t1', now);
      expect(r.conversationsByChannel.total).toBe(15);
      expect(r.conversationsByChannel.slices.map((s) => [s.key, s.label, s.value])).toEqual([
        ['whatsapp', 'WhatsApp', 10],
        ['telegram', 'Telegram', 4],
        ['unknown', 'Não informado', 1],
      ]);
      expect(prisma.conversation.groupBy).toHaveBeenCalledWith(
        expect.objectContaining({ where: { tenantId: 't1' } }),
      );
    });

    it('barras de leads: 6 meses com zero-fill e fronteira America/Sao_Paulo', async () => {
      mockCharts();
      const r = await service.getCharts('t1', now);
      expect(r.leadsByMonth.bars.map((b) => [b.key, b.value])).toEqual([
        ['2026-07', 1],
        ['2026-08', 0],
        ['2026-09', 0],
        ['2026-10', 0],
        ['2026-11', 1],
        ['2026-12', 1],
      ]);
      expect(r.leadsByMonth.bars[5].label).toBe('dez/26');
      const arg = prisma.lead.findMany.mock.calls[0][0];
      expect(arg.where.tenantId).toBe('t1');
      expect(arg.where.deletedAt).toBeNull();
      expect(arg.where.createdAt.gte).toEqual(new Date('2026-07-01T03:00:00.000Z'));
    });

    it('barras de OS por status na ordem operacional com zeros', async () => {
      mockCharts();
      const r = await service.getCharts('t1', now);
      expect(r.serviceOrdersByStatus.total).toBe(6);
      expect(r.serviceOrdersByStatus.bars.map((b) => b.key)).toEqual([
        'OPEN',
        'SCHEDULED',
        'IN_PROGRESS',
        'WAITING_PART',
        'WAITING_APPROVAL',
        'COMPLETED',
        'DELIVERED',
        'CANCELLED',
      ]);
      expect(r.serviceOrdersByStatus.bars[0].value).toBe(2);
      expect(r.serviceOrdersByStatus.bars[5].value).toBe(4);
      expect(prisma.serviceOrder.groupBy).toHaveBeenCalledWith(
        expect.objectContaining({ where: { tenantId: 't1' } }),
      );
    });

    it('tenant vazio: totais zero sem NaN', async () => {
      prisma.lead.groupBy.mockResolvedValue([]);
      prisma.conversation.groupBy.mockResolvedValue([]);
      prisma.lead.findMany.mockResolvedValue([]);
      prisma.serviceOrder.groupBy.mockResolvedValue([]);
      const r = await service.getCharts('t1', now);
      expect(r.leadsByStatus.total).toBe(0);
      expect(r.leadsByStatus.slices.every((s) => s.percent === 0)).toBe(true);
      expect(r.conversationsByChannel.slices).toEqual([]);
      expect(r.leadsByMonth.bars).toHaveLength(6);
    });
  });
});
