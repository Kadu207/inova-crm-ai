/**
 * Fake em memória do Prisma para os testes de propostas/OS.
 * Imita só o que os serviços usam: where por igualdade/OR, include de
 * items/entries, create aninhado, update, deleteMany, upsert de sequência
 * e withTenant executando a função com o próprio fake como transação.
 * O isolamento real entre tenants é provado pelo teste de integração RLS.
 */

import {
  FakeIdempotencyRecord,
  fakeIdempotencyRaw,
} from './fake-idempotency-records';

type Row = Record<string, unknown> & { id: string };

let counter = 0;
function nextId(prefix: string): string {
  counter += 1;
  return `${prefix}-${counter}`;
}

function matches(row: Row, where: Record<string, unknown> | undefined): boolean {
  if (!where) return true;
  for (const [key, value] of Object.entries(where)) {
    if (key === 'OR' && Array.isArray(value)) {
      if (!value.some((option) => matches(row, option as Record<string, unknown>))) return false;
      continue;
    }
    if (value && typeof value === 'object' && !(value instanceof Date)) {
      const cond = value as Record<string, unknown>;
      if ('in' in cond) {
        if (!(cond.in as unknown[]).includes(row[key])) return false;
        continue;
      }
      if ('not' in cond) {
        if (row[key] === cond.not) return false;
        continue;
      }
      if ('gt' in cond || 'gte' in cond || 'lt' in cond || 'lte' in cond) {
        const current = row[key] as never;
        if ('gt' in cond && !(current > (cond.gt as never))) return false;
        if ('gte' in cond && !(current >= (cond.gte as never))) return false;
        if ('lt' in cond && !(current < (cond.lt as never))) return false;
        if ('lte' in cond && !(current <= (cond.lte as never))) return false;
        continue;
      }
    }
    if (row[key] !== value) return false;
  }
  return true;
}

export class FakeDocumentPrisma {
  tenants: Row[] = [{ id: 'tenant-a', slug: 'inova', name: 'Inova TI' }];
  leads: Row[] = [{ id: 'lead-1', tenantId: 'tenant-a', title: 'Lead' }];
  contacts: Row[] = [{ id: 'contact-1', tenantId: 'tenant-a', name: 'Cliente' }];
  companies: Row[] = [{ id: 'company-1', tenantId: 'tenant-a', name: 'Empresa' }];
  opportunities: Row[] = [];
  products: Row[] = [];
  services: Row[] = [];
  users: Row[] = [
    {
      id: 'admin-1',
      tenantId: 'tenant-a',
      role: 'ADMIN',
      name: 'Diretor',
      isActive: true,
    },
    {
      id: 'manager-1',
      tenantId: 'tenant-a',
      role: 'MANAGER',
      name: 'Gestor',
      isActive: true,
    },
    {
      id: 'sales-1',
      tenantId: 'tenant-a',
      role: 'SALES',
      name: 'Comercial',
      isActive: true,
    },
    {
      id: 'tech-1',
      tenantId: 'tenant-a',
      role: 'SUPPORT',
      name: 'Técnico 1',
      isActive: true,
    },
    {
      id: 'tech-2',
      tenantId: 'tenant-a',
      role: 'SUPPORT',
      name: 'Técnico 2',
      isActive: true,
    },
  ];
  calendarEvents: Row[] = [{ id: 'event-1', tenantId: 'tenant-a', title: 'Atendimento' }];
  proposals: Row[] = [];
  proposalItems: Row[] = [];
  serviceOrders: Row[] = [];
  serviceOrderItems: Row[] = [];
  serviceOrderEntries: Row[] = [];
  documentSequences: Row[] = [];
  auditLogs: Row[] = [];
  idempotencyRecords: FakeIdempotencyRecord[] = [];

  private delegate(rows: Row[], prefix: string, attach?: (row: Row) => Row) {
    const present = (row: Row) => (attach ? attach({ ...row }) : { ...row });
    return {
      findFirst: async ({ where }: { where?: Record<string, unknown> }) => {
        const row = rows.find((candidate) => matches(candidate, where));
        return row ? present(row) : null;
      },
      findFirstOrThrow: async ({ where }: { where?: Record<string, unknown> }) => {
        const row = rows.find((candidate) => matches(candidate, where));
        if (!row) throw new Error('not found');
        return present(row);
      },
      findMany: async ({ where }: { where?: Record<string, unknown> } = {}) =>
        rows.filter((candidate) => matches(candidate, where)).map(present),
      create: async ({ data }: { data: Record<string, unknown> }) => {
        const { items, ...rest } = data;
        const defaults: Record<string, unknown> =
          prefix === 'proposal'
            ? { status: 'DRAFT' }
            : prefix === 'os'
              ? { status: 'OPEN', areas: [], photoUrls: [], checklist: null }
              : {};
        const row: Row = {
          id: nextId(prefix),
          createdAt: new Date(),
          updatedAt: new Date(),
          ...defaults,
          ...rest,
        };
        rows.push(row);
        this.createNested(row, items as { create?: Record<string, unknown>[] } | undefined);
        return present(row);
      },
      update: async ({
        where,
        data,
      }: {
        where: Record<string, unknown>;
        data: Record<string, unknown>;
      }) => {
        const row = rows.find((candidate) => matches(candidate, where));
        if (!row) throw new Error('not found');
        const { items, ...rest } = data;
        for (const [key, value] of Object.entries(rest)) {
          if (value !== undefined) row[key] = value;
        }
        row.updatedAt = new Date();
        this.createNested(row, items as { create?: Record<string, unknown>[] } | undefined);
        return present(row);
      },
      updateMany: async ({
        where,
        data,
      }: {
        where?: Record<string, unknown>;
        data: Record<string, unknown>;
      }) => {
        let count = 0;
        for (const row of rows) {
          if (!matches(row, where)) continue;
          for (const [key, value] of Object.entries(data)) {
            if (value === undefined) continue;
            if (
              value &&
              typeof value === 'object' &&
              'increment' in (value as Record<string, unknown>)
            ) {
              row[key] =
                Number(row[key] ?? 0) + Number((value as Record<string, unknown>).increment);
            } else {
              row[key] = value;
            }
          }
          row.updatedAt = new Date();
          count += 1;
        }
        return { count };
      },
      deleteMany: async ({ where }: { where?: Record<string, unknown> }) => {
        const before = rows.length;
        const kept = rows.filter((candidate) => !matches(candidate, where));
        rows.length = 0;
        rows.push(...kept);
        return { count: before - kept.length };
      },
    };
  }

  private createNested(
    parent: Row,
    items: { create?: Record<string, unknown>[] } | undefined,
  ): void {
    if (!items?.create) return;
    const isProposal = this.proposals.includes(parent);
    const target = isProposal ? this.proposalItems : this.serviceOrderItems;
    for (const item of items.create) {
      const { tenant, product, service, ...rest } = item as Record<string, unknown> & {
        tenant?: { connect: { id: string } };
        product?: { connect: { id: string } };
        service?: { connect: { id: string } };
      };
      target.push({
        id: nextId('item'),
        createdAt: new Date(),
        updatedAt: new Date(),
        tenantId: tenant?.connect.id ?? parent.tenantId,
        productId: product?.connect.id ?? null,
        serviceId: service?.connect.id ?? null,
        brandModel: null,
        serialNumber: null,
        accessories: null,
        optionalAccepted: false,
        ...rest,
        ...(isProposal ? { proposalId: parent.id } : { serviceOrderId: parent.id }),
      });
    }
  }

  private relation(rows: Row[], id: unknown): Row | null {
    if (!id) return null;
    const found = rows.find((candidate) => candidate.id === id);
    return found ? { ...found } : null;
  }

  private withProposalItems = (row: Row): Row => ({
    ...row,
    items: this.proposalItems
      .filter((item) => item.proposalId === row.id)
      .sort((a, b) => Number(a.sortOrder) - Number(b.sortOrder))
      .map((item) => ({ ...item })),
    lead: this.relation(this.leads, row.leadId),
    company: this.relation(this.companies, row.companyId),
    contact: this.relation(this.contacts, row.contactId),
    createdBy: this.relation(this.users, row.createdById),
    approvedBy: this.relation(this.users, row.approvedById),
    serviceOrder: (() => {
      const order = this.serviceOrders.find((candidate) => candidate.proposalId === row.id);
      return order ? { id: order.id, number: order.number, status: order.status } : null;
    })(),
  });

  private withOrderItems = (row: Row): Row => ({
    ...row,
    items: this.serviceOrderItems
      .filter((item) => item.serviceOrderId === row.id)
      .sort((a, b) => Number(a.sortOrder) - Number(b.sortOrder))
      .map((item) => ({ ...item })),
    entries: this.serviceOrderEntries
      .filter((entry) => entry.serviceOrderId === row.id)
      .map((entry) => ({ ...entry })),
    lead: this.relation(this.leads, row.leadId),
    company: this.relation(this.companies, row.companyId),
    contact: this.relation(this.contacts, row.contactId),
    assignedTo: this.relation(this.users, row.assignedToId),
    proposal: this.relation(this.proposals, row.proposalId),
  });

  tenant = this.delegate(this.tenants, 'tenant');
  lead = this.delegate(this.leads, 'lead');
  contact = this.delegate(this.contacts, 'contact');
  company = this.delegate(this.companies, 'company');
  opportunity = this.delegate(this.opportunities, 'opportunity');
  product = this.delegate(this.products, 'product');
  service = this.delegate(this.services, 'service');
  user = this.delegate(this.users, 'user');
  calendarEvent = this.delegate(this.calendarEvents, 'event');
  proposal = this.delegate(this.proposals, 'proposal', this.withProposalItems);
  proposalItem = this.delegate(this.proposalItems, 'item');
  serviceOrder = this.delegate(this.serviceOrders, 'os', this.withOrderItems);
  serviceOrderItem = this.delegate(this.serviceOrderItems, 'item');
  serviceOrderEntry = this.delegate(this.serviceOrderEntries, 'entry');
  auditLog = this.delegate(this.auditLogs, 'audit');

  documentSequence = {
    upsert: async ({
      where,
      create,
      update,
    }: {
      where: {
        tenantId_kind_year: { tenantId: string; kind: string; year: number };
      };
      create: Record<string, unknown>;
      update: { lastValue: { increment: number } };
    }) => {
      const key = where.tenantId_kind_year;
      const existing = this.documentSequences.find(
        (row) => row.tenantId === key.tenantId && row.kind === key.kind && row.year === key.year,
      );
      if (existing) {
        existing.lastValue = Number(existing.lastValue) + update.lastValue.increment;
        return { ...existing };
      }
      const row: Row = { id: nextId('seq'), ...create };
      this.documentSequences.push(row);
      return { ...row };
    },
  };

  // idempotency_records stateful (spec 061): claim/replay sem Postgres.
  // Lock de linha (SELECT ... FOR UPDATE) é no-op; a serialização real é
  // provada no teste de integração com Postgres.
  private readonly idempotencyRaw = fakeIdempotencyRaw(this.idempotencyRecords);
  $queryRaw = this.idempotencyRaw.$queryRaw;
  $executeRaw = this.idempotencyRaw.$executeRaw;

  withTenant = async <T>(_tenantId: string, fn: (tx: unknown) => Promise<T>): Promise<T> =>
    fn(this);
}
