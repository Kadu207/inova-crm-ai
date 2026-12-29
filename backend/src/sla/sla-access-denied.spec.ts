import { ForbiddenException } from '@nestjs/common';
import { SlaService } from './sla.service';

/**
 * Spec 040 — comportamento e acesso negado direto no serviço/API:
 * protocolo único sequencial, snapshot de política, técnico só o próprio,
 * comercial só o que abriu, viewer não escreve, política só gestor,
 * alertas 50/80/vencimento sem duplicar.
 * Prisma falso em memória (mesma superfície usada pelo serviço).
 */

type Row = Record<string, unknown> & { id: string };

function matches(row: Row, where: Record<string, unknown> = {}): boolean {
  return Object.entries(where).every(([key, cond]) => {
    const value = row[key];
    if (cond && typeof cond === 'object' && !(cond instanceof Date)) {
      const c = cond as Record<string, unknown>;
      if ('in' in c) return (c.in as unknown[]).includes(value);
      if ('not' in c) return value !== c.not;
      if ('gte' in c && !((value as Date) >= (c.gte as Date))) return false;
      if ('lt' in c && !((value as Date) < (c.lt as Date))) return false;
      if ('gt' in c && !((value as Date) > (c.gt as Date))) return false;
      return true;
    }
    return value === cond;
  });
}

function delegate(rows: Row[], uniqueKeys: string[][] = []) {
  let seq = 0;
  return {
    rows,
    async findMany(
      args: {
        where?: Record<string, unknown>;
        orderBy?: Record<string, string>;
      } = {},
    ) {
      const found = rows.filter((r) => matches(r, args.where));
      const order = args.orderBy && Object.entries(args.orderBy)[0];
      if (order) {
        const [field, dir] = order;
        found.sort((a, b) =>
          dir === 'desc'
            ? String(b[field]).localeCompare(String(a[field]))
            : String(a[field]).localeCompare(String(b[field])),
        );
      }
      return found;
    },
    async findFirst(
      args: {
        where?: Record<string, unknown>;
        orderBy?: Record<string, string>;
      } = {},
    ) {
      const found = await this.findMany(args);
      return found[0] ?? null;
    },
    async create(args: { data: Record<string, unknown> }) {
      seq += 1;
      const row = {
        id: `row-${rows.length + 1}-${seq}`,
        createdAt: new Date(),
        updatedAt: new Date(),
        ...args.data,
      } as Row;
      for (const keys of uniqueKeys) {
        if (rows.some((r) => keys.every((k) => r[k] === row[k]))) {
          throw new Error(`Unique constraint failed: ${keys.join(',')}`);
        }
      }
      rows.push(row);
      return row;
    },
    async update(args: { where: { id: string }; data: Record<string, unknown> }) {
      const row = rows.find((r) => r.id === args.where.id);
      if (!row) throw new Error('not found');
      Object.assign(row, args.data, { updatedAt: new Date() });
      return row;
    },
    async updateMany(args: { where?: Record<string, unknown>; data: Record<string, unknown> }) {
      let count = 0;
      for (const row of rows) {
        if (!matches(row, args.where)) continue;
        for (const [k, v] of Object.entries(args.data)) {
          if (v && typeof v === 'object' && 'increment' in (v as Record<string, unknown>)) {
            row[k] = Number(row[k] ?? 0) + Number((v as Record<string, unknown>).increment);
          } else if (v !== undefined) row[k] = v;
        }
        row.updatedAt = new Date();
        count += 1;
      }
      return { count };
    },
    async upsert(args: {
      where: Record<string, Record<string, unknown>>;
      create: Record<string, unknown>;
      update: Record<string, unknown>;
    }) {
      const cond = Object.values(args.where)[0];
      const existing = rows.find((r) => matches(r, cond));
      if (existing) {
        const data = { ...args.update };
        for (const [k, v] of Object.entries(data)) {
          if (v && typeof v === 'object' && 'increment' in (v as Record<string, unknown>)) {
            data[k] = (existing[k] as number) + ((v as Record<string, number>).increment ?? 0);
          }
        }
        Object.assign(existing, data, { updatedAt: new Date() });
        return existing;
      }
      return this.create({ data: args.create });
    },
  };
}

const TENANT = 'tenant-inova';
const sp = (day: number, hour: number, minute = 0) =>
  new Date(Date.UTC(2026, 11, day, hour + 3, minute));

function makeService() {
  const users: Row[] = [
    {
      id: 'admin',
      tenantId: TENANT,
      role: 'ADMIN',
      name: 'Carlos',
      isActive: true,
    },
    {
      id: 'manager',
      tenantId: TENANT,
      role: 'MANAGER',
      name: 'Gestor',
      isActive: true,
    },
    {
      id: 'tech-a',
      tenantId: TENANT,
      role: 'SUPPORT',
      name: 'Técnico A',
      isActive: true,
    },
    {
      id: 'tech-b',
      tenantId: TENANT,
      role: 'SUPPORT',
      name: 'Técnico B',
      isActive: true,
    },
    {
      id: 'sales',
      tenantId: TENANT,
      role: 'SALES',
      name: 'Comercial',
      isActive: true,
    },
    {
      id: 'viewer',
      tenantId: TENANT,
      role: 'VIEWER',
      name: 'Leitura',
      isActive: true,
    },
  ];
  const tx = {
    user: delegate(users),
    company: delegate([{ id: 'company-1', tenantId: TENANT, name: 'Cliente Contrato' }]),
    contact: delegate([]),
    conversation: delegate([]),
    calendarEvent: delegate([]),
    contract: delegate([
      {
        id: 'contract-1',
        tenantId: TENANT,
        companyId: 'company-1',
        title: 'Contrato mensal',
      },
    ]),
    slaPolicy: delegate([], [['tenantId', 'customerKind', 'priority']]),
    slaTicket: delegate([], [['tenantId', 'protocol']]),
    slaPause: delegate([]),
    slaEvent: delegate([], [['ticketId', 'type', 'milestone']]),
    slaProtocolSequence: delegate([], [['tenantId', 'dayKey']]),
    // Spec 061 fatia 2b: ledger de notificações + lock de linha do ticket.
    notificationDelivery: delegate([], [['tenantId', 'channel', 'dedupKey']]),
    $queryRaw: async () => [],
    $executeRaw: async () => 1,
  };
  const prisma = {
    withTenant: async (_tenantId: string, fn: (t: typeof tx) => Promise<unknown>) => fn(tx),
    tenant: { findMany: async () => [{ id: TENANT }] },
    // Ledger de notificações usa o delegate direto (runWithTenant/ALS).
    notificationDelivery: tx.notificationDelivery,
  };
  const sent: string[] = [];
  const notifier = {
    notifySlaAlert: async (text: string) => {
      sent.push(text);
      return true;
    },
    sendOutcome: async (text: string) => {
      sent.push(text);
      return { outcome: 'sent' as const };
    },
  };
  const service = new SlaService(prisma as never, notifier as never);
  const as = (id: string, role: string) =>
    ({ sub: id, email: `${id}@inova`, tenantId: TENANT, role }) as never;
  return { service, tx, sent, as };
}

describe('Spec 040 SLA — protocolo e snapshot', () => {
  it('gera protocolo INV-AAAAMMDD-NNNN sequencial e nunca reutiliza após cancelar', async () => {
    const { service, as } = makeService();
    const first = await service.openTicket(
      TENANT,
      as('admin', 'ADMIN'),
      { title: 'Sem rede' },
      sp(24, 9),
    );
    const second = await service.openTicket(
      TENANT,
      as('admin', 'ADMIN'),
      { title: 'Impressora' },
      sp(24, 10),
    );
    expect(first.protocol).toBe('INV-20261224-0001');
    expect(second.protocol).toBe('INV-20261224-0002');
    await service.cancel(
      TENANT,
      as('admin', 'ADMIN'),
      second.id,
      { reason: 'duplicado' },
      sp(24, 11),
    );
    const third = await service.openTicket(
      TENANT,
      as('admin', 'ADMIN'),
      { title: 'Outro' },
      sp(24, 12),
    );
    expect(third.protocol).toBe('INV-20261224-0003');
  });

  it('snapshot: mudar a política depois não muda atendimento aberto; novo usa o valor novo', async () => {
    const { service, as } = makeService();
    const opened = await service.openTicket(
      TENANT,
      as('admin', 'ADMIN'),
      {
        title: 'Crítica contrato',
        priority: 'CRITICAL',
        contractId: 'contract-1',
      },
      sp(24, 9),
    );
    expect(opened.customerKind).toBe('CONTRATO');
    expect(opened.resolutionMinutes).toBe(240);
    await service.updatePolicy(TENANT, as('manager', 'MANAGER'), {
      customerKind: 'CONTRATO',
      priority: 'CRITICAL',
      firstResponseMinutes: 15,
      diagnosisMinutes: 60,
      resolutionMinutes: 120,
      afterHours: true,
    });
    const reread = await service.getTicket(TENANT, as('admin', 'ADMIN'), opened.id, sp(24, 10));
    expect(reread.resolutionMinutes).toBe(240);
    const fresh = await service.openTicket(
      TENANT,
      as('admin', 'ADMIN'),
      { title: 'Nova crítica', priority: 'CRITICAL', contractId: 'contract-1' },
      sp(24, 10),
    );
    expect(fresh.resolutionMinutes).toBe(120);
    expect(fresh.afterHours).toBe(true);
  });

  it('marcos têm prazo próprio e estado calculado no backend', async () => {
    const { service, as } = makeService();
    const opened = await service.openTicket(
      TENANT,
      as('admin', 'ADMIN'),
      { title: 'Normal avulso', assignedToId: 'tech-a' },
      sp(24, 8),
    );
    // 4h úteis depois (12h): primeira resposta (4h) em 100% sem cumprir = atenção/risco limítrofe
    const atNoon = await service.getTicket(TENANT, as('tech-a', 'SUPPORT'), opened.id, sp(24, 12));
    const first = atNoon.milestones.find((m) => m.milestone === 'FIRST_RESPONSE');
    expect(first?.elapsedMinutes).toBe(240);
    expect(first?.percent).toBe(100);
    const answered = await service.recordMilestone(
      TENANT,
      as('tech-a', 'SUPPORT'),
      opened.id,
      'FIRST_RESPONSE',
      sp(24, 12),
    );
    expect(answered.milestones[0].state).toBe('CUMPRIDO');
    // diagnóstico continua correndo do mesmo relógio, sem zerar
    expect(answered.milestones[1].elapsedMinutes).toBe(240);
  });
});

describe('Spec 040 SLA — acesso negado direto na API/serviço', () => {
  it('técnico não lê nem opera atendimento de outro técnico', async () => {
    const { service, as } = makeService();
    const opened = await service.openTicket(
      TENANT,
      as('admin', 'ADMIN'),
      { title: 'Do técnico A', assignedToId: 'tech-a' },
      sp(24, 9),
    );
    await expect(
      service.getTicket(TENANT, as('tech-b', 'SUPPORT'), opened.id),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.pause(TENANT, as('tech-b', 'SUPPORT'), opened.id, {
        reason: 'WAITING_CLIENT',
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.recordMilestone(TENANT, as('tech-b', 'SUPPORT'), opened.id, 'FIRST_RESPONSE'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    const mine = await service.myTickets(TENANT, as('tech-b', 'SUPPORT'), sp(24, 10));
    expect(mine.counts.total).toBe(0);
  });

  it('comercial só lê o que abriu; viewer não escreve; técnico não edita política nem vê painel', async () => {
    const { service, as } = makeService();
    const opened = await service.openTicket(
      TENANT,
      as('admin', 'ADMIN'),
      { title: 'Interno' },
      sp(24, 9),
    );
    await expect(service.getTicket(TENANT, as('sales', 'SALES'), opened.id)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(
      service.openTicket(TENANT, as('viewer', 'VIEWER'), { title: 'Não pode' }, sp(24, 9)),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.updatePolicy(TENANT, as('tech-a', 'SUPPORT'), {
        customerKind: 'AVULSO',
        priority: 'NORMAL',
        firstResponseMinutes: 60,
        resolutionMinutes: 600,
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.panel(TENANT, as('tech-a', 'SUPPORT'))).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    // papel da claim mentindo não adianta: papel vem do banco
    await expect(service.panel(TENANT, as('tech-a', 'ADMIN'))).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('busca por protocolo respeita o mesmo escopo', async () => {
    const { service, as } = makeService();
    const opened = await service.openTicket(
      TENANT,
      as('sales', 'SALES'),
      { title: 'Cliente ligou', channel: 'WHATSAPP' },
      sp(24, 9),
    );
    const found = await service.getByProtocol(
      TENANT,
      as('sales', 'SALES'),
      opened.protocol.toLowerCase(),
    );
    expect(found.id).toBe(opened.id);
    await expect(
      service.getByProtocol(TENANT, as('tech-a', 'SUPPORT'), opened.protocol),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});

describe('Spec 040 SLA — alertas e relatório', () => {
  it('alerta 50%, depois 80%, depois vencimento — sem duplicar', async () => {
    const { service, as, sent } = makeService();
    // crítica avulso: primeira resposta 60min úteis a partir das 8h
    await service.openTicket(
      TENANT,
      as('admin', 'ADMIN'),
      { title: 'Empresa parada', priority: 'CRITICAL', assignedToId: 'tech-a' },
      sp(24, 8),
    );
    const at50 = await service.checkAlerts(TENANT, sp(24, 8, 30));
    expect(at50.alerts).toBe(1);
    expect(sent[0]).toContain('INV-20261224-0001');
    const again = await service.checkAlerts(TENANT, sp(24, 8, 35));
    expect(again.alerts).toBe(0);
    const at80 = await service.checkAlerts(TENANT, sp(24, 8, 50));
    expect(at80.alerts).toBe(1);
    const breached = await service.checkAlerts(TENANT, sp(24, 9, 30));
    expect(breached.alerts).toBe(1);
    expect(sent[sent.length - 1]).toContain('vencido');
  });

  it('pausa aguardando cliente congela o relógio e o estado vira PAUSADO', async () => {
    const { service, as } = makeService();
    const opened = await service.openTicket(
      TENANT,
      as('admin', 'ADMIN'),
      { title: 'Aguardando peça', assignedToId: 'tech-a' },
      sp(24, 8),
    );
    await service.pause(
      TENANT,
      as('tech-a', 'SUPPORT'),
      opened.id,
      { reason: 'WAITING_PART' },
      sp(24, 9),
    );
    const paused = await service.getTicket(TENANT, as('admin', 'ADMIN'), opened.id, sp(24, 17));
    expect(paused.state).toBe('PAUSADO');
    expect(paused.milestones[0].elapsedMinutes).toBe(60);
    expect(paused.milestones[0].deadlineAt).toBeNull();
    await service.resume(TENANT, as('tech-a', 'SUPPORT'), opened.id, sp(24, 17));
    const resumed = await service.getTicket(TENANT, as('admin', 'ADMIN'), opened.id, sp(24, 18));
    expect(resumed.milestones[0].elapsedMinutes).toBe(120);
  });

  it('relatório mensal agrupa contrato por empresa com cumprimento por marco', async () => {
    const { service, as } = makeService();
    const opened = await service.openTicket(
      TENANT,
      as('admin', 'ADMIN'),
      {
        title: 'Contrato normal',
        contractId: 'contract-1',
        assignedToId: 'tech-a',
      },
      sp(24, 8),
    );
    await service.recordMilestone(
      TENANT,
      as('tech-a', 'SUPPORT'),
      opened.id,
      'FIRST_RESPONSE',
      sp(24, 9),
    );
    const report = await service.monthlyReport(
      TENANT,
      as('manager', 'MANAGER'),
      '2026-12',
      undefined,
      sp(24, 12),
    );
    expect(report.companies).toHaveLength(1);
    expect(report.companies[0].companyName).toBe('Cliente Contrato');
    expect(report.companies[0].milestones.FIRST_RESPONSE.met).toBe(1);
    expect(report.companies[0].milestones.FIRST_RESPONSE.avgMinutes).toBe(60);
  });
});
