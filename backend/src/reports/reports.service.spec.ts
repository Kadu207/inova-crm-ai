import { BadRequestException } from '@nestjs/common';
import { ConversationStatus, LeadStatus, OpportunityStatus } from '../generated/prisma/client';
import { Test, TestingModule } from '@nestjs/testing';
import { PrismaService } from '../prisma/prisma.service';
import { ReportsService } from './reports.service';

describe('ReportsService', () => {
  let service: ReportsService;
  let prisma: {
    opportunity: { groupBy: jest.Mock; aggregate: jest.Mock; count: jest.Mock };
    pipelineStage: { findMany: jest.Mock };
    lead: { count: jest.Mock; groupBy: jest.Mock; findMany: jest.Mock };
    conversation: { count: jest.Mock; groupBy: jest.Mock; findMany: jest.Mock };
    proposal: { groupBy: jest.Mock };
    serviceOrder: { groupBy: jest.Mock };
    calendarEvent: { groupBy: jest.Mock };
    user: { findMany: jest.Mock };
  };

  beforeEach(async () => {
    prisma = {
      opportunity: { groupBy: jest.fn(), aggregate: jest.fn(), count: jest.fn() },
      pipelineStage: { findMany: jest.fn() },
      lead: { count: jest.fn(), groupBy: jest.fn(), findMany: jest.fn() },
      conversation: { count: jest.fn(), groupBy: jest.fn(), findMany: jest.fn() },
      proposal: { groupBy: jest.fn() },
      serviceOrder: { groupBy: jest.fn() },
      calendarEvent: { groupBy: jest.fn() },
      user: { findMany: jest.fn() },
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [ReportsService, { provide: PrismaService, useValue: prisma }],
    }).compile();

    service = module.get(ReportsService);
  });

  describe('pipeline', () => {
    it('returns empty data for tenant with no opportunities', async () => {
      prisma.opportunity.groupBy.mockResolvedValue([]);

      const result = await service.pipeline('tenant-b', {
        from: '2026-07-01T00:00:00.000Z',
        to: '2026-07-31T23:59:59.000Z',
      });

      expect(result.data).toEqual([]);
      expect(result.meta.from).toBe('2026-07-01T00:00:00.000Z');
      expect(result.meta.to).toBe('2026-07-31T23:59:59.000Z');
      expect(prisma.opportunity.groupBy).toHaveBeenCalledWith(
        expect.objectContaining({
          by: ['stageId'],
          where: expect.objectContaining({
            tenantId: 'tenant-b',
            deletedAt: null,
            status: OpportunityStatus.OPEN,
          }),
        }),
      );
      expect(prisma.pipelineStage.findMany).not.toHaveBeenCalled();
    });

    it('aggregates counts and amounts by stage for tenant A', async () => {
      prisma.opportunity.groupBy.mockResolvedValue([
        { stageId: 's2', _count: { _all: 1 }, _sum: { value: 1000 } },
        { stageId: 's1', _count: { _all: 2 }, _sum: { value: 5000 } },
      ]);
      prisma.pipelineStage.findMany.mockResolvedValue([
        { id: 's1', name: 'Qualificação', order: 1 },
        { id: 's2', name: 'Proposta', order: 2 },
      ]);

      const result = await service.pipeline('tenant-a', {
        from: '2026-07-01T00:00:00.000Z',
        to: '2026-07-31T00:00:00.000Z',
        pipelineId: 'pipe-1',
      });

      expect(result.meta.pipelineId).toBe('pipe-1');
      expect(result.data).toEqual([
        {
          stageId: 's1',
          stageName: 'Qualificação',
          stageOrder: 1,
          count: 2,
          amountSum: 5000,
        },
        {
          stageId: 's2',
          stageName: 'Proposta',
          stageOrder: 2,
          count: 1,
          amountSum: 1000,
        },
      ]);
      expect(prisma.opportunity.groupBy).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            tenantId: 'tenant-a',
            pipelineId: 'pipe-1',
            deletedAt: null,
          }),
        }),
      );
      expect(prisma.pipelineStage.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ tenantId: 'tenant-a' }),
        }),
      );
    });

    it('rejects invalid period (from > to)', async () => {
      await expect(
        service.pipeline('tenant-a', {
          from: '2026-08-01T00:00:00.000Z',
          to: '2026-07-01T00:00:00.000Z',
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.opportunity.groupBy).not.toHaveBeenCalled();
    });

    it('never queries without tenantId (isolation contract)', async () => {
      prisma.opportunity.groupBy.mockResolvedValue([]);
      await service.pipeline('tenant-isolated', {
        from: '2026-07-01T00:00:00.000Z',
        to: '2026-07-02T00:00:00.000Z',
      });
      const arg = prisma.opportunity.groupBy.mock.calls[0][0] as {
        where: { tenantId: string };
      };
      expect(arg.where.tenantId).toBe('tenant-isolated');
    });
  });

  describe('leadConversion', () => {
    it('computes rate from created vs converted (CONVERTED or opportunity)', async () => {
      prisma.lead.count.mockResolvedValueOnce(10).mockResolvedValueOnce(4);

      const result = await service.leadConversion('tenant-a', {
        from: '2026-07-01T00:00:00.000Z',
        to: '2026-07-31T00:00:00.000Z',
      });

      expect(result.data).toEqual({
        createdCount: 10,
        convertedCount: 4,
        conversionRate: 0.4,
      });
      expect(result.meta.definition).toBe('CONVERTED_status_or_linked_opportunity');
      expect(prisma.lead.count).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({
          where: expect.objectContaining({
            tenantId: 'tenant-a',
            deletedAt: null,
          }),
        }),
      );
      expect(prisma.lead.count).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          where: expect.objectContaining({
            tenantId: 'tenant-a',
            OR: [
              { status: LeadStatus.CONVERTED },
              { opportunities: { some: { deletedAt: null } } },
            ],
          }),
        }),
      );
    });

    it('returns rate 0 when no leads created in period', async () => {
      prisma.lead.count.mockResolvedValueOnce(0).mockResolvedValueOnce(0);
      const result = await service.leadConversion('tenant-b', {
        from: '2026-07-01T00:00:00.000Z',
        to: '2026-07-31T00:00:00.000Z',
      });
      expect(result.data.conversionRate).toBe(0);
      expect(result.data.createdCount).toBe(0);
    });

    it('scopes both counts by tenantId', async () => {
      prisma.lead.count.mockResolvedValue(0);
      await service.leadConversion('tenant-x', {
        from: '2026-07-01T00:00:00.000Z',
        to: '2026-07-02T00:00:00.000Z',
      });
      for (const call of prisma.lead.count.mock.calls) {
        expect(call[0].where.tenantId).toBe('tenant-x');
      }
    });
  });

  describe('revenue', () => {
    it('returns forecast OPEN and realized WON sums', async () => {
      prisma.opportunity.aggregate
        .mockResolvedValueOnce({ _sum: { value: 12000 } })
        .mockResolvedValueOnce({ _sum: { value: 3000 } });

      const result = await service.revenue('tenant-a', {
        from: '2026-07-01T00:00:00.000Z',
        to: '2026-07-31T00:00:00.000Z',
        pipelineId: 'pipe-1',
      });

      expect(result.data).toEqual({ forecast: 12000, realized: 3000 });
      expect(result.meta.pipelineId).toBe('pipe-1');
      expect(result.meta.realizedDateField).toBe('updatedAt');
      expect(result.meta.forecastDateRule).toBe('expectedCloseDate_else_createdAt');

      expect(prisma.opportunity.aggregate).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({
          where: expect.objectContaining({
            tenantId: 'tenant-a',
            status: OpportunityStatus.OPEN,
            pipelineId: 'pipe-1',
            deletedAt: null,
          }),
        }),
      );
      expect(prisma.opportunity.aggregate).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          where: expect.objectContaining({
            tenantId: 'tenant-a',
            status: OpportunityStatus.WON,
            pipelineId: 'pipe-1',
            deletedAt: null,
          }),
        }),
      );
    });

    it('returns zeros when aggregates are null', async () => {
      prisma.opportunity.aggregate
        .mockResolvedValueOnce({ _sum: { value: null } })
        .mockResolvedValueOnce({ _sum: { value: null } });
      const result = await service.revenue('tenant-b', {
        from: '2026-07-01T00:00:00.000Z',
        to: '2026-07-31T00:00:00.000Z',
      });
      expect(result.data).toEqual({ forecast: 0, realized: 0 });
    });

    it('rejects invalid period before querying', async () => {
      await expect(
        service.revenue('tenant-a', {
          from: '2026-08-01T00:00:00.000Z',
          to: '2026-07-01T00:00:00.000Z',
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.opportunity.aggregate).not.toHaveBeenCalled();
    });
  });

  describe('sla', () => {
    it('returns counts with meta.partial=true', async () => {
      prisma.conversation.count.mockResolvedValueOnce(3).mockResolvedValueOnce(10);
      prisma.opportunity.count.mockResolvedValueOnce(2);

      const result = await service.sla('tenant-a', {
        from: '2026-07-01T00:00:00.000Z',
        to: '2026-07-31T00:00:00.000Z',
      });

      expect(result.data).toEqual({
        conversationsOpen: 3,
        conversationsTotal: 10,
        opportunitiesSlaBreached: 2,
      });
      expect(result.meta.partial).toBe(true);
      expect(result.meta.partialReason).toBe('first_response_not_modeled');
      expect(prisma.conversation.count).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({
          where: expect.objectContaining({
            tenantId: 'tenant-a',
            status: { in: [ConversationStatus.OPEN, ConversationStatus.PENDING] },
          }),
        }),
      );
      expect(prisma.opportunity.count).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            tenantId: 'tenant-a',
            deletedAt: null,
          }),
        }),
      );
    });

    it('returns zeros when empty (still partial)', async () => {
      prisma.conversation.count.mockResolvedValue(0);
      prisma.opportunity.count.mockResolvedValue(0);
      const result = await service.sla('tenant-b', {
        from: '2026-07-01T00:00:00.000Z',
        to: '2026-07-31T00:00:00.000Z',
      });
      expect(result.data.conversationsOpen).toBe(0);
      expect(result.meta.partial).toBe(true);
    });
  });

  describe('exportCsv', () => {
    it('exports lead-conversion CSV with matching headers', async () => {
      prisma.lead.count.mockResolvedValueOnce(5).mockResolvedValueOnce(2);
      const csv = await service.exportCsv('tenant-a', 'lead-conversion', {
        from: '2026-07-01T00:00:00.000Z',
        to: '2026-07-31T00:00:00.000Z',
      });
      expect(csv.split('\n')[0]).toBe(
        'createdCount,convertedCount,conversionRate,from,to,definition',
      );
      expect(csv).toContain('5,2,0.4,');
    });

    it('rejects unknown kind', async () => {
      await expect(service.exportCsv('tenant-a', 'unknown', {})).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });
  });

  describe('overview (spec 074 relatórios completos)', () => {
    const query = { from: '2026-12-01T03:00:00.000Z', to: '2026-12-31T02:59:59.999Z' };

    function mockOverview() {
      prisma.lead.groupBy
        .mockResolvedValueOnce([
          { status: 'NEW', _count: { _all: 6 } },
          { status: 'CONVERTED', _count: { _all: 4 } },
        ])
        .mockResolvedValueOnce([
          { source: 'CHATWOOT', _count: { _all: 7 } },
          { source: 'MANUAL', _count: { _all: 3 } },
        ]);
      prisma.conversation.groupBy
        .mockResolvedValueOnce([
          { channel: 'whatsapp', _count: { _all: 8 } },
          { channel: 'Channel::Api', _count: { _all: 2 } },
          { channel: 'telegram', _count: { _all: 5 } },
        ])
        .mockResolvedValueOnce([
          { status: 'OPEN', _count: { _all: 9 } },
          { status: 'RESOLVED', _count: { _all: 6 } },
        ]);
      prisma.proposal.groupBy.mockResolvedValue([
        { status: 'ACCEPTED', _count: { _all: 2 }, _sum: { totalValue: 5000 } },
        { status: 'SENT', _count: { _all: 3 }, _sum: { totalValue: 9000 } },
      ]);
      prisma.serviceOrder.groupBy
        .mockResolvedValueOnce([
          { status: 'COMPLETED', _count: { _all: 4 }, _sum: { totalValue: 4000 } },
          { status: 'OPEN', _count: { _all: 1 }, _sum: { totalValue: 500 } },
        ])
        .mockResolvedValueOnce([
          { type: 'INSTALLATION', _count: { _all: 3 } },
          { type: 'OTHER', _count: { _all: 2 } },
        ]);
      prisma.calendarEvent.groupBy
        .mockResolvedValueOnce([
          { status: 'COMPLETED', _count: { _all: 7 } },
          { status: 'CONFIRMED', _count: { _all: 2 } },
        ])
        .mockResolvedValueOnce([
          { assignedToId: 'u1', _count: { _all: 6 } },
          { assignedToId: null, _count: { _all: 3 } },
        ]);
      prisma.user.findMany.mockResolvedValue([{ id: 'u1', name: 'Admin Inova TI' }]);
      prisma.lead.findMany.mockResolvedValue([
        { createdAt: new Date('2026-12-02T12:00:00.000Z') },
        { createdAt: new Date('2026-12-02T15:00:00.000Z') },
      ]);
      prisma.conversation.findMany.mockResolvedValue([
        { createdAt: new Date('2026-12-03T12:00:00.000Z') },
      ]);
    }

    it('agrega todas as séries do período com tenant e percentuais do backend', async () => {
      mockOverview();
      const r = await service.overview('tenant-a', query);
      expect(r.meta).toMatchObject({ from: query.from, to: query.to });
      expect(r.data.totals).toMatchObject({
        leads: 10,
        conversations: 15,
        proposals: 5,
        proposalsValue: 14000,
        serviceOrders: 5,
        serviceOrdersValue: 4500,
        appointments: 9,
      });
      expect(r.data.leadsByStatus.slices[0]).toMatchObject({ key: 'NEW', value: 6, percent: 60 });
      expect(r.data.leadsBySource.slices.map((s) => s.key)).toContain('CHATWOOT');
      expect(r.data.conversationsByChannel.slices[0]).toMatchObject({
        key: 'whatsapp',
        value: 10,
      });
      expect(r.data.proposalsByStatus.bars.find((b) => b.key === 'ACCEPTED')).toMatchObject({
        value: 2,
        amount: 5000,
      });
      expect(r.data.serviceOrdersByType.slices[0]).toMatchObject({ key: 'INSTALLATION', value: 3 });
      expect(r.data.appointmentsByTechnician.bars.map((b) => [b.label, b.value])).toEqual([
        ['Admin Inova TI', 6],
        ['Sem técnico', 3],
      ]);
      expect(r.data.trend.granularity).toBe('day');
      expect(r.data.trend.bars).toHaveLength(30);
      expect(r.data.trend.bars[1]).toMatchObject({ key: '2026-12-02', leads: 2, conversations: 0 });
      expect(r.data.trend.bars[2]).toMatchObject({ key: '2026-12-03', leads: 0, conversations: 1 });
      for (const mock of [
        prisma.lead.groupBy,
        prisma.conversation.groupBy,
        prisma.proposal.groupBy,
        prisma.serviceOrder.groupBy,
        prisma.calendarEvent.groupBy,
      ]) {
        for (const call of mock.mock.calls) expect(call[0].where.tenantId).toBe('tenant-a');
      }
      expect(prisma.user.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: expect.objectContaining({ tenantId: 'tenant-a' }) }),
      );
    });

    it('período longo usa tendência mensal e período inválido não consulta', async () => {
      mockOverview();
      const r = await service.overview('tenant-a', {
        from: '2026-07-01T03:00:00.000Z',
        to: '2026-12-31T02:59:59.999Z',
      });
      expect(r.data.trend.granularity).toBe('month');
      expect(r.data.trend.bars.map((b) => b.key)).toEqual([
        '2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12',
      ]);
      prisma.lead.groupBy.mockClear();
      await expect(
        service.overview('tenant-a', { from: query.to, to: query.from }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.lead.groupBy).not.toHaveBeenCalled();
    });

    it('exportCsv overview em formato longo', async () => {
      mockOverview();
      const csv = await service.exportCsv('tenant-a', 'overview', query);
      expect(csv.split('\n')[0]).toBe('section,key,label,value,percent,amount,from,to');
      expect(csv).toContain('leadsByStatus,NEW,');
      expect(csv).toContain('proposalsByStatus,ACCEPTED,');
      expect(csv).toContain(',5000,');
    });
  });
});
