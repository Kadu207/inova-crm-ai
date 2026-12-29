import { Injectable } from '@nestjs/common';
import {
  ConversationStatus,
  LeadStatus,
  OpportunityStatus,
  Prisma,
  ServiceOrderStatus,
} from '../generated/prisma/client';
import {
  channelSeries,
  enumSeries,
  lastMonthKeys,
  LEAD_STATUS_LABELS,
  monthLabel,
  SERVICE_ORDER_STATUS_LABELS,
  spMonthKey,
  type ChartBars,
  type ChartSeries,
} from '../common/chart-series';
import { notDeleted } from '../common/soft-delete';
import { PrismaService } from '../prisma/prisma.service';

export type DashboardSummary = {
  leadsActive: number;
  opportunitiesOpen: number;
  conversationsOpen: number;
  pipelineValue: number;
};

export type ActivityKind = 'lead' | 'opportunity' | 'conversation' | 'company' | 'contact';

export type DashboardActivityItem = {
  id: string;
  kind: ActivityKind;
  label: string;
  href: string;
  occurredAt: string;
};

export type DashboardCharts = {
  leadsByStatus: ChartSeries;
  conversationsByChannel: ChartSeries;
  leadsByMonth: ChartBars;
  serviceOrdersByStatus: ChartBars;
};

@Injectable()
export class DashboardService {
  constructor(private readonly prisma: PrismaService) {}

  async getSummary(tenantId: string): Promise<DashboardSummary> {
    const [leadsActive, opportunitiesOpen, conversationsOpen, pipelineAgg] = await Promise.all([
      this.prisma.lead.count({
        where: {
          tenantId,
          ...notDeleted,
          status: {
            notIn: [LeadStatus.CONVERTED, LeadStatus.LOST, LeadStatus.UNQUALIFIED],
          },
        },
      }),
      this.prisma.opportunity.count({
        where: { tenantId, ...notDeleted, status: OpportunityStatus.OPEN },
      }),
      this.prisma.conversation.count({
        where: {
          tenantId,
          status: { in: [ConversationStatus.OPEN, ConversationStatus.PENDING] },
        },
      }),
      this.prisma.opportunity.aggregate({
        where: { tenantId, ...notDeleted, status: OpportunityStatus.OPEN },
        _sum: { value: true },
      }),
    ]);

    const sum = pipelineAgg._sum.value;
    const pipelineValue =
      sum == null ? 0 : sum instanceof Prisma.Decimal ? sum.toNumber() : Number(sum);

    return {
      leadsActive,
      opportunitiesOpen,
      conversationsOpen,
      pipelineValue: Number.isFinite(pipelineValue) ? pipelineValue : 0,
    };
  }

  async getActivity(tenantId: string, limit = 20): Promise<DashboardActivityItem[]> {
    const take = Math.min(Math.max(limit, 1), 50);
    const perSource = Math.min(take, 20);

    const [leads, opportunities, conversations, companies, contacts] = await Promise.all([
      this.prisma.lead.findMany({
        where: { tenantId, ...notDeleted },
        orderBy: { updatedAt: 'desc' },
        take: perSource,
        select: { id: true, title: true, updatedAt: true },
      }),
      this.prisma.opportunity.findMany({
        where: { tenantId, ...notDeleted },
        orderBy: { updatedAt: 'desc' },
        take: perSource,
        select: { id: true, title: true, updatedAt: true },
      }),
      this.prisma.conversation.findMany({
        where: { tenantId },
        orderBy: { updatedAt: 'desc' },
        take: perSource,
        select: { id: true, channel: true, chatwootId: true, updatedAt: true },
      }),
      this.prisma.company.findMany({
        where: { tenantId, ...notDeleted },
        orderBy: { updatedAt: 'desc' },
        take: perSource,
        select: { id: true, name: true, updatedAt: true },
      }),
      this.prisma.contact.findMany({
        where: { tenantId, ...notDeleted },
        orderBy: { updatedAt: 'desc' },
        take: perSource,
        select: { id: true, name: true, updatedAt: true },
      }),
    ]);

    const items: DashboardActivityItem[] = [
      ...leads.map((row) => ({
        id: `lead:${row.id}`,
        kind: 'lead' as const,
        label: row.title,
        href: `/leads/${row.id}`,
        occurredAt: row.updatedAt.toISOString(),
      })),
      ...opportunities.map((row) => ({
        id: `opportunity:${row.id}`,
        kind: 'opportunity' as const,
        label: row.title,
        href: '/funil',
        occurredAt: row.updatedAt.toISOString(),
      })),
      ...conversations.map((row) => ({
        id: `conversation:${row.id}`,
        kind: 'conversation' as const,
        label: [row.chatwootId != null ? `#${row.chatwootId}` : 'Conversa', row.channel]
          .filter(Boolean)
          .join(' · '),
        href: '/atendimento',
        occurredAt: row.updatedAt.toISOString(),
      })),
      ...companies.map((row) => ({
        id: `company:${row.id}`,
        kind: 'company' as const,
        label: row.name,
        href: `/empresas/${row.id}`,
        occurredAt: row.updatedAt.toISOString(),
      })),
      ...contacts.map((row) => ({
        id: `contact:${row.id}`,
        kind: 'contact' as const,
        label: row.name,
        href: `/contatos/${row.id}`,
        occurredAt: row.updatedAt.toISOString(),
      })),
    ];

    return items
      .sort((a, b) => new Date(b.occurredAt).getTime() - new Date(a.occurredAt).getTime())
      .slice(0, take);
  }

  /** Spec 074 — pizza/barras do Dashboard, agregados no backend. */
  async getCharts(tenantId: string, now = new Date()): Promise<DashboardCharts> {
    const monthKeys = lastMonthKeys(now, 6);
    const [firstYear, firstMonth] = monthKeys[0].split('-').map(Number);
    // Início do mês civil em America/Sao_Paulo (UTC-3, sem horário de verão).
    const monthsStart = new Date(Date.UTC(firstYear, firstMonth - 1, 1, 3));

    const [leadStatus, channels, leadDates, orderStatus] = await Promise.all([
      this.prisma.lead.groupBy({
        by: ['status'],
        where: { tenantId, ...notDeleted },
        _count: { _all: true },
      }),
      this.prisma.conversation.groupBy({
        by: ['channel'],
        where: { tenantId },
        _count: { _all: true },
      }),
      this.prisma.lead.findMany({
        where: { tenantId, ...notDeleted, createdAt: { gte: monthsStart } },
        select: { createdAt: true },
      }),
      this.prisma.serviceOrder.groupBy({
        by: ['status'],
        where: { tenantId },
        _count: { _all: true },
      }),
    ]);

    const leadsSlices = enumSeries(
      Object.values(LeadStatus),
      LEAD_STATUS_LABELS,
      leadStatus.map((r) => ({ key: r.status, value: r._count._all })),
    );
    const channelSlices = channelSeries(
      channels.map((r) => ({ channel: r.channel, value: r._count._all })),
    );
    const perMonth = new Map(monthKeys.map((k) => [k, 0]));
    for (const row of leadDates) {
      const key = spMonthKey(row.createdAt);
      if (perMonth.has(key)) perMonth.set(key, (perMonth.get(key) ?? 0) + 1);
    }
    const monthBars = monthKeys.map((key) => {
      const value = perMonth.get(key) ?? 0;
      return { key, label: monthLabel(key), value, percent: 0 };
    });
    const monthTotal = monthBars.reduce((acc, b) => acc + b.value, 0);
    for (const bar of monthBars) {
      bar.percent = monthTotal > 0 ? Math.round((bar.value / monthTotal) * 1000) / 10 : 0;
    }
    const orderBars = enumSeries(
      Object.values(ServiceOrderStatus),
      SERVICE_ORDER_STATUS_LABELS,
      orderStatus.map((r) => ({ key: r.status, value: r._count._all })),
    );

    return {
      leadsByStatus: {
        total: leadsSlices.reduce((acc, i) => acc + i.value, 0),
        slices: leadsSlices,
      },
      conversationsByChannel: {
        total: channelSlices.reduce((acc, i) => acc + i.value, 0),
        slices: channelSlices,
      },
      leadsByMonth: { total: monthTotal, bars: monthBars },
      serviceOrdersByStatus: {
        total: orderBars.reduce((acc, i) => acc + i.value, 0),
        bars: orderBars,
      },
    };
  }
}
