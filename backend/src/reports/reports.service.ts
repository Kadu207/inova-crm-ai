import { BadRequestException, Injectable } from '@nestjs/common';
import {
  CalendarEventStatus,
  ConversationStatus,
  LeadSource,
  LeadStatus,
  OpportunityStatus,
  Prisma,
  ProposalStatus,
  ServiceOrderStatus,
  ServiceOrderType,
} from '../generated/prisma/client';
import {
  CALENDAR_STATUS_LABELS,
  channelSeries,
  CONVERSATION_STATUS_LABELS,
  enumSeries,
  LEAD_SOURCE_LABELS,
  LEAD_STATUS_LABELS,
  monthLabel,
  PROPOSAL_STATUS_LABELS,
  SERVICE_ORDER_STATUS_LABELS,
  SERVICE_ORDER_TYPE_LABELS,
  spDateParts,
  spDayKey,
  spMonthKey,
  topWithOthers,
  type ChartBars,
  type ChartItem,
  type ChartSeries,
} from '../common/chart-series';
import { notDeleted } from '../common/soft-delete';
import { PrismaService } from '../prisma/prisma.service';
import { resolveReportPeriod, type ReportPeriod } from './report-period';

export type PipelineReportRow = {
  stageId: string;
  stageName: string;
  stageOrder: number;
  count: number;
  amountSum: number;
};

export type PipelineReportResponse = {
  data: PipelineReportRow[];
  meta: {
    from: string;
    to: string;
    pipelineId?: string;
  };
};

export type LeadConversionReportResponse = {
  data: {
    createdCount: number;
    convertedCount: number;
    conversionRate: number;
  };
  meta: {
    from: string;
    to: string;
    definition: 'CONVERTED_status_or_linked_opportunity';
  };
};

export type RevenueReportResponse = {
  data: {
    forecast: number;
    realized: number;
  };
  meta: {
    from: string;
    to: string;
    pipelineId?: string;
    realizedDateField: 'updatedAt';
    forecastDateRule: 'expectedCloseDate_else_createdAt';
  };
};

export type SlaReportResponse = {
  data: {
    conversationsOpen: number;
    conversationsTotal: number;
    opportunitiesSlaBreached: number;
  };
  meta: {
    from: string;
    to: string;
    partial: true;
    partialReason: 'first_response_not_modeled';
  };
};

export const REPORT_EXPORT_KINDS = [
  'pipeline',
  'lead-conversion',
  'revenue',
  'sla',
  'overview',
] as const;

export type ReportTrendBar = {
  key: string;
  label: string;
  leads: number;
  conversations: number;
};

export type ReportOverviewResponse = {
  data: {
    totals: {
      leads: number;
      conversations: number;
      proposals: number;
      proposalsValue: number;
      serviceOrders: number;
      serviceOrdersValue: number;
      appointments: number;
    };
    leadsByStatus: ChartSeries;
    leadsBySource: ChartSeries;
    conversationsByChannel: ChartSeries;
    conversationsByStatus: ChartSeries;
    proposalsByStatus: ChartBars;
    serviceOrdersByStatus: ChartBars;
    serviceOrdersByType: ChartSeries;
    appointmentsByStatus: ChartBars;
    appointmentsByTechnician: ChartBars;
    trend: { granularity: 'day' | 'month'; bars: ReportTrendBar[] };
  };
  meta: { from: string; to: string };
};

function series(items: ChartItem[]): ChartSeries {
  return { total: items.reduce((acc, i) => acc + i.value, 0), slices: items };
}

function bars(items: ChartItem[]): ChartBars {
  return { total: items.reduce((acc, i) => acc + i.value, 0), bars: items };
}

export type ReportExportKind = (typeof REPORT_EXPORT_KINDS)[number];

function decimalToNumber(value: Prisma.Decimal | number | null | undefined): number {
  if (value == null) return 0;
  const n = value instanceof Prisma.Decimal ? value.toNumber() : Number(value);
  return Number.isFinite(n) ? n : 0;
}

function periodMeta(period: ReportPeriod, pipelineId?: string) {
  return {
    from: period.from.toISOString(),
    to: period.to.toISOString(),
    ...(pipelineId ? { pipelineId } : {}),
  };
}

function csvEscape(value: string | number | boolean): string {
  const s = String(value);
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function toCsv(headers: string[], rows: Array<Array<string | number | boolean>>): string {
  const lines = [headers.map(csvEscape).join(',')];
  for (const row of rows) {
    lines.push(row.map(csvEscape).join(','));
  }
  return `${lines.join('\n')}\n`;
}

@Injectable()
export class ReportsService {
  constructor(private readonly prisma: PrismaService) {}

  async pipeline(
    tenantId: string,
    query: { from?: string; to?: string; pipelineId?: string },
  ): Promise<PipelineReportResponse> {
    const period = resolveReportPeriod(query.from, query.to);
    const pipelineId = query.pipelineId?.trim() || undefined;

    const where: Prisma.OpportunityWhereInput = {
      tenantId,
      ...notDeleted,
      status: OpportunityStatus.OPEN,
      createdAt: { gte: period.from, lte: period.to },
      ...(pipelineId ? { pipelineId } : {}),
    };

    const grouped = await this.prisma.opportunity.groupBy({
      by: ['stageId'],
      where,
      _count: { _all: true },
      _sum: { value: true },
    });

    if (grouped.length === 0) {
      return {
        data: [],
        meta: periodMeta(period, pipelineId),
      };
    }

    const stageIds = grouped.map((g) => g.stageId);
    const stages = await this.prisma.pipelineStage.findMany({
      where: { tenantId, id: { in: stageIds } },
      select: { id: true, name: true, order: true },
    });
    const stageMap = new Map(stages.map((s) => [s.id, s]));

    const data: PipelineReportRow[] = grouped
      .map((g) => {
        const stage = stageMap.get(g.stageId);
        return {
          stageId: g.stageId,
          stageName: stage?.name ?? g.stageId,
          stageOrder: stage?.order ?? 0,
          count: g._count._all,
          amountSum: decimalToNumber(g._sum.value),
        };
      })
      .sort((a, b) => a.stageOrder - b.stageOrder || a.stageName.localeCompare(b.stageName));

    return {
      data,
      meta: periodMeta(period, pipelineId),
    };
  }

  async leadConversion(
    tenantId: string,
    query: { from?: string; to?: string },
  ): Promise<LeadConversionReportResponse> {
    const period = resolveReportPeriod(query.from, query.to);
    const createdInPeriod: Prisma.LeadWhereInput = {
      tenantId,
      ...notDeleted,
      createdAt: { gte: period.from, lte: period.to },
    };

    const [createdCount, convertedCount] = await Promise.all([
      this.prisma.lead.count({ where: createdInPeriod }),
      this.prisma.lead.count({
        where: {
          ...createdInPeriod,
          OR: [
            { status: LeadStatus.CONVERTED },
            { opportunities: { some: { ...notDeleted } } },
          ],
        },
      }),
    ]);

    const conversionRate = createdCount === 0 ? 0 : convertedCount / createdCount;

    return {
      data: {
        createdCount,
        convertedCount,
        conversionRate,
      },
      meta: {
        from: period.from.toISOString(),
        to: period.to.toISOString(),
        definition: 'CONVERTED_status_or_linked_opportunity',
      },
    };
  }

  async revenue(
    tenantId: string,
    query: { from?: string; to?: string; pipelineId?: string },
  ): Promise<RevenueReportResponse> {
    const period = resolveReportPeriod(query.from, query.to);
    const pipelineId = query.pipelineId?.trim() || undefined;
    const pipelineFilter = pipelineId ? { pipelineId } : {};

    const forecastDateFilter: Prisma.OpportunityWhereInput = {
      OR: [
        { expectedCloseDate: { gte: period.from, lte: period.to } },
        {
          AND: [{ expectedCloseDate: null }, { createdAt: { gte: period.from, lte: period.to } }],
        },
      ],
    };

    const [forecastAgg, realizedAgg] = await Promise.all([
      this.prisma.opportunity.aggregate({
        where: {
          tenantId,
          ...notDeleted,
          status: OpportunityStatus.OPEN,
          ...pipelineFilter,
          ...forecastDateFilter,
        },
        _sum: { value: true },
      }),
      this.prisma.opportunity.aggregate({
        where: {
          tenantId,
          ...notDeleted,
          status: OpportunityStatus.WON,
          updatedAt: { gte: period.from, lte: period.to },
          ...pipelineFilter,
        },
        _sum: { value: true },
      }),
    ]);

    return {
      data: {
        forecast: decimalToNumber(forecastAgg._sum.value),
        realized: decimalToNumber(realizedAgg._sum.value),
      },
      meta: {
        ...periodMeta(period, pipelineId),
        realizedDateField: 'updatedAt',
        forecastDateRule: 'expectedCloseDate_else_createdAt',
      },
    };
  }

  async sla(
    tenantId: string,
    query: { from?: string; to?: string },
  ): Promise<SlaReportResponse> {
    const period = resolveReportPeriod(query.from, query.to);

    const [conversationsOpen, conversationsTotal, opportunitiesSlaBreached] = await Promise.all([
      this.prisma.conversation.count({
        where: {
          tenantId,
          status: { in: [ConversationStatus.OPEN, ConversationStatus.PENDING] },
          createdAt: { gte: period.from, lte: period.to },
        },
      }),
      this.prisma.conversation.count({
        where: {
          tenantId,
          createdAt: { gte: period.from, lte: period.to },
        },
      }),
      this.prisma.opportunity.count({
        where: {
          tenantId,
          ...notDeleted,
          slaBreachedAt: { not: null, gte: period.from, lte: period.to },
        },
      }),
    ]);

    return {
      data: {
        conversationsOpen,
        conversationsTotal,
        opportunitiesSlaBreached,
      },
      meta: {
        from: period.from.toISOString(),
        to: period.to.toISOString(),
        partial: true,
        partialReason: 'first_response_not_modeled',
      },
    };
  }

  /** Spec 074 — relatórios completos do período, agregados no backend. */
  async overview(
    tenantId: string,
    query: { from?: string; to?: string },
  ): Promise<ReportOverviewResponse> {
    const period = resolveReportPeriod(query.from, query.to);
    const inPeriod = { gte: period.from, lte: period.to };

    const [
      leadStatus,
      leadSource,
      channels,
      conversationStatus,
      proposalStatus,
      orderStatus,
      orderType,
      appointmentStatus,
      appointmentTech,
      leadDates,
      conversationDates,
    ] = await Promise.all([
      this.prisma.lead.groupBy({
        by: ['status'],
        where: { tenantId, ...notDeleted, createdAt: inPeriod },
        _count: { _all: true },
      }),
      this.prisma.lead.groupBy({
        by: ['source'],
        where: { tenantId, ...notDeleted, createdAt: inPeriod },
        _count: { _all: true },
      }),
      this.prisma.conversation.groupBy({
        by: ['channel'],
        where: { tenantId, createdAt: inPeriod },
        _count: { _all: true },
      }),
      this.prisma.conversation.groupBy({
        by: ['status'],
        where: { tenantId, createdAt: inPeriod },
        _count: { _all: true },
      }),
      this.prisma.proposal.groupBy({
        by: ['status'],
        where: { tenantId, createdAt: inPeriod },
        _count: { _all: true },
        _sum: { totalValue: true },
      }),
      this.prisma.serviceOrder.groupBy({
        by: ['status'],
        where: { tenantId, createdAt: inPeriod },
        _count: { _all: true },
        _sum: { totalValue: true },
      }),
      this.prisma.serviceOrder.groupBy({
        by: ['type'],
        where: { tenantId, createdAt: inPeriod },
        _count: { _all: true },
      }),
      this.prisma.calendarEvent.groupBy({
        by: ['status'],
        where: { tenantId, startsAt: inPeriod },
        _count: { _all: true },
      }),
      this.prisma.calendarEvent.groupBy({
        by: ['assignedToId'],
        where: { tenantId, startsAt: inPeriod },
        _count: { _all: true },
      }),
      this.prisma.lead.findMany({
        where: { tenantId, ...notDeleted, createdAt: inPeriod },
        select: { createdAt: true },
      }),
      this.prisma.conversation.findMany({
        where: { tenantId, createdAt: inPeriod },
        select: { createdAt: true },
      }),
    ]);

    const techIds = appointmentTech
      .map((r) => r.assignedToId)
      .filter((id): id is string => id != null);
    const techs =
      techIds.length > 0
        ? await this.prisma.user.findMany({
            where: { tenantId, id: { in: techIds } },
            select: { id: true, name: true },
          })
        : [];
    const techName = new Map(techs.map((u) => [u.id, u.name]));

    const leadsByStatus = series(
      enumSeries(
        Object.values(LeadStatus),
        LEAD_STATUS_LABELS,
        leadStatus.map((r) => ({ key: r.status, value: r._count._all })),
      ),
    );
    const conversationsByChannel = series(
      channelSeries(channels.map((r) => ({ channel: r.channel, value: r._count._all }))),
    );
    const proposalsByStatus = bars(
      enumSeries(
        Object.values(ProposalStatus),
        PROPOSAL_STATUS_LABELS,
        proposalStatus.map((r) => ({
          key: r.status,
          value: r._count._all,
          amount: decimalToNumber(r._sum.totalValue),
        })),
      ),
    );
    const serviceOrdersByStatus = bars(
      enumSeries(
        Object.values(ServiceOrderStatus),
        SERVICE_ORDER_STATUS_LABELS,
        orderStatus.map((r) => ({
          key: r.status,
          value: r._count._all,
          amount: decimalToNumber(r._sum.totalValue),
        })),
      ),
    );
    const appointmentsByStatus = bars(
      enumSeries(
        Object.values(CalendarEventStatus),
        CALENDAR_STATUS_LABELS,
        appointmentStatus.map((r) => ({ key: r.status, value: r._count._all })),
      ),
    );

    // Tendência leads × conversas: dia até 62 dias, mês acima (fuso SP).
    const rangeDays = (period.to.getTime() - period.from.getTime()) / 86_400_000;
    const granularity: 'day' | 'month' = rangeDays <= 62 ? 'day' : 'month';
    const buckets = new Map<string, ReportTrendBar>();
    const fromParts = spDateParts(period.from);
    const toParts = spDateParts(period.to);
    if (granularity === 'day') {
      const cursor = Date.UTC(fromParts.year, fromParts.month - 1, fromParts.day);
      const end = Date.UTC(toParts.year, toParts.month - 1, toParts.day);
      for (let t = cursor; t <= end; t += 86_400_000) {
        const d = new Date(t);
        const key = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
        buckets.set(key, {
          key,
          label: `${String(d.getUTCDate()).padStart(2, '0')}/${String(d.getUTCMonth() + 1).padStart(2, '0')}`,
          leads: 0,
          conversations: 0,
        });
      }
    } else {
      let year = fromParts.year;
      let month = fromParts.month;
      while (year < toParts.year || (year === toParts.year && month <= toParts.month)) {
        const key = `${year}-${String(month).padStart(2, '0')}`;
        buckets.set(key, { key, label: monthLabel(key), leads: 0, conversations: 0 });
        month += 1;
        if (month > 12) {
          month = 1;
          year += 1;
        }
      }
    }
    const bucketKey = (d: Date) => (granularity === 'day' ? spDayKey(d) : spMonthKey(d));
    for (const row of leadDates) {
      const bucket = buckets.get(bucketKey(row.createdAt));
      if (bucket) bucket.leads += 1;
    }
    for (const row of conversationDates) {
      const bucket = buckets.get(bucketKey(row.createdAt));
      if (bucket) bucket.conversations += 1;
    }

    return {
      data: {
        totals: {
          leads: leadsByStatus.total,
          conversations: conversationsByChannel.total,
          proposals: proposalsByStatus.total,
          proposalsValue: proposalsByStatus.bars.reduce((acc, b) => acc + (b.amount ?? 0), 0),
          serviceOrders: serviceOrdersByStatus.total,
          serviceOrdersValue: serviceOrdersByStatus.bars.reduce(
            (acc, b) => acc + (b.amount ?? 0),
            0,
          ),
          appointments: appointmentsByStatus.total,
        },
        leadsByStatus,
        leadsBySource: series(
          enumSeries(
            Object.values(LeadSource),
            LEAD_SOURCE_LABELS,
            leadSource.map((r) => ({ key: r.source, value: r._count._all })),
          ),
        ),
        conversationsByChannel,
        conversationsByStatus: series(
          enumSeries(
            Object.values(ConversationStatus),
            CONVERSATION_STATUS_LABELS,
            conversationStatus.map((r) => ({ key: r.status, value: r._count._all })),
          ),
        ),
        proposalsByStatus,
        serviceOrdersByStatus,
        serviceOrdersByType: series(
          enumSeries(
            Object.values(ServiceOrderType),
            SERVICE_ORDER_TYPE_LABELS,
            orderType.map((r) => ({ key: r.type, value: r._count._all })),
          ),
        ),
        appointmentsByStatus,
        appointmentsByTechnician: bars(
          topWithOthers(
            appointmentTech.map((r) => ({
              key: r.assignedToId ?? 'unassigned',
              label:
                r.assignedToId == null
                  ? 'Sem técnico'
                  : (techName.get(r.assignedToId) ?? 'Técnico'),
              value: r._count._all,
            })),
          ),
        ),
        trend: { granularity, bars: [...buckets.values()] },
      },
      meta: { from: period.from.toISOString(), to: period.to.toISOString() },
    };
  }

  async exportCsv(
    tenantId: string,
    kind: string,
    query: { from?: string; to?: string; pipelineId?: string },
  ): Promise<string> {
    if (!REPORT_EXPORT_KINDS.includes(kind as ReportExportKind)) {
      throw new BadRequestException(
        `Invalid report kind. Allowed: ${REPORT_EXPORT_KINDS.join(', ')}`,
      );
    }

    switch (kind as ReportExportKind) {
      case 'pipeline': {
        const report = await this.pipeline(tenantId, query);
        return toCsv(
          ['stageId', 'stageName', 'stageOrder', 'count', 'amountSum', 'from', 'to'],
          report.data.map((row) => [
            row.stageId,
            row.stageName,
            row.stageOrder,
            row.count,
            row.amountSum,
            report.meta.from,
            report.meta.to,
          ]),
        );
      }
      case 'lead-conversion': {
        const report = await this.leadConversion(tenantId, query);
        return toCsv(
          ['createdCount', 'convertedCount', 'conversionRate', 'from', 'to', 'definition'],
          [
            [
              report.data.createdCount,
              report.data.convertedCount,
              report.data.conversionRate,
              report.meta.from,
              report.meta.to,
              report.meta.definition,
            ],
          ],
        );
      }
      case 'revenue': {
        const report = await this.revenue(tenantId, query);
        return toCsv(
          ['forecast', 'realized', 'from', 'to', 'realizedDateField', 'forecastDateRule'],
          [
            [
              report.data.forecast,
              report.data.realized,
              report.meta.from,
              report.meta.to,
              report.meta.realizedDateField,
              report.meta.forecastDateRule,
            ],
          ],
        );
      }
      case 'sla': {
        const report = await this.sla(tenantId, query);
        return toCsv(
          [
            'conversationsOpen',
            'conversationsTotal',
            'opportunitiesSlaBreached',
            'from',
            'to',
            'partial',
            'partialReason',
          ],
          [
            [
              report.data.conversationsOpen,
              report.data.conversationsTotal,
              report.data.opportunitiesSlaBreached,
              report.meta.from,
              report.meta.to,
              report.meta.partial,
              report.meta.partialReason,
            ],
          ],
        );
      }
      case 'overview': {
        const report = await this.overview(tenantId, query);
        const rows: Array<Array<string | number>> = [];
        const pushSeries = (section: string, items: ChartItem[]) => {
          for (const item of items) {
            rows.push([
              section,
              item.key,
              item.label,
              item.value,
              item.percent,
              item.amount ?? '',
              report.meta.from,
              report.meta.to,
            ]);
          }
        };
        const d = report.data;
        pushSeries('leadsByStatus', d.leadsByStatus.slices);
        pushSeries('leadsBySource', d.leadsBySource.slices);
        pushSeries('conversationsByChannel', d.conversationsByChannel.slices);
        pushSeries('conversationsByStatus', d.conversationsByStatus.slices);
        pushSeries('proposalsByStatus', d.proposalsByStatus.bars);
        pushSeries('serviceOrdersByStatus', d.serviceOrdersByStatus.bars);
        pushSeries('serviceOrdersByType', d.serviceOrdersByType.slices);
        pushSeries('appointmentsByStatus', d.appointmentsByStatus.bars);
        pushSeries('appointmentsByTechnician', d.appointmentsByTechnician.bars);
        for (const bar of d.trend.bars) {
          rows.push(['trendLeads', bar.key, bar.label, bar.leads, '', '', report.meta.from, report.meta.to]);
          rows.push([
            'trendConversations',
            bar.key,
            bar.label,
            bar.conversations,
            '',
            '',
            report.meta.from,
            report.meta.to,
          ]);
        }
        return toCsv(['section', 'key', 'label', 'value', 'percent', 'amount', 'from', 'to'], rows);
      }
      default: {
        const _exhaustive: never = kind as never;
        throw new BadRequestException(`Unhandled kind: ${_exhaustive}`);
      }
    }
  }
}
