import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CalendarEventStatus, UserRole } from '../generated/prisma/client';
import {
  buildMapsUrl,
  buildRouteUrl,
  dayRangeSaoPaulo,
  FieldRouteRemindersService,
} from './field-route-reminders.service';

/**
 * Spec 044 — rota do dia + lembretes Telegram do app do técnico.
 * Regra só no backend: papel vem do banco, técnico só o próprio,
 * só gestor configura, envio idempotente e auditado.
 */

const TENANT = 'tenant-1';
const TECH = { id: 'tech-1', role: UserRole.SUPPORT, name: 'Técnico Um', isActive: true };
const TECH2 = { id: 'tech-2', role: UserRole.SUPPORT, name: 'Técnico Dois', isActive: true };
const MANAGER = { id: 'mgr-1', role: UserRole.MANAGER, name: 'Gestora', isActive: true };
const SALES = { id: 'sales-1', role: UserRole.SALES, name: 'Vendas', isActive: true };
const VIEWER = { id: 'view-1', role: UserRole.VIEWER, name: 'Leitor', isActive: true };
const USERS = [TECH, TECH2, MANAGER, SALES, VIEWER];

function event(partial: Record<string, unknown>) {
  return {
    id: 'ev-1',
    tenantId: TENANT,
    title: 'Troca de roteador',
    startsAt: new Date('2026-12-28T12:00:00.000Z'), // 09:00 Brasília
    endsAt: new Date('2026-12-28T13:00:00.000Z'),
    status: CalendarEventStatus.CONFIRMED,
    address: 'Rua A, 100 - Conselheiro Lafaiete/MG',
    assignedToId: TECH.id,
    assignedTo: { id: TECH.id, name: TECH.name },
    ...partial,
  };
}

function makeService(overrides: Record<string, unknown> = {}) {
  const tx: Record<string, any> = {
    user: {
      findFirst: jest.fn(async ({ where }: any) => USERS.find((u) => u.id === where.id) ?? null),
      findMany: jest.fn(async () => USERS),
    },
    calendarEvent: { findMany: jest.fn(async () => []) },
    fieldReminderConfig: {
      findMany: jest.fn(async () => []),
      findFirst: jest.fn(async () => null),
      upsert: jest.fn(async ({ create, update }: any) => ({ id: 'cfg-1', ...create, ...update })),
    },
    fieldReminderDelivery: {
      findMany: jest.fn(async () => []),
      findFirst: jest.fn(async () => null),
      create: jest.fn(async ({ data }: any) => ({ id: 'del-1', attempts: 0, ...data })),
      update: jest.fn(async ({ data }: any) => ({ id: 'del-1', ...data })),
    },
    auditLog: { create: jest.fn(async () => ({})) },
    ...overrides,
  };
  const prisma: any = {
    withTenant: jest.fn(async (_tenantId: string, fn: any) => fn(tx)),
    tenant: { findMany: jest.fn(async () => [{ id: TENANT }]) },
  };
  const notifier: any = {
    sendReminder: jest.fn(async () => ({ ok: true })),
  };
  const service = new FieldRouteRemindersService(prisma, notifier);
  return { service, tx, prisma, notifier };
}

const asUser = (u: { id: string; role: UserRole }) => ({ sub: u.id, role: u.role }) as any;

describe('helpers de rota (spec 044)', () => {
  it('mapsUrl codifica o endereço e não leva origem/localização', () => {
    const url = buildMapsUrl('Rua A, 100 - Conselheiro Lafaiete/MG');
    expect(url).toContain('https://www.google.com/maps/dir/?api=1');
    expect(url).toContain(
      `destination=${encodeURIComponent('Rua A, 100 - Conselheiro Lafaiete/MG')}`,
    );
    expect(url).not.toContain('origin=');
  });

  it('routeUrl: destino é a última parada, waypoints as intermediárias na ordem', () => {
    const url = buildRouteUrl(['Rua A, 1', 'Rua B, 2', 'Rua C, 3']);
    expect(url).toContain(`destination=${encodeURIComponent('Rua C, 3')}`);
    expect(url).toContain(
      `waypoints=${encodeURIComponent('Rua A, 1')}%7C${encodeURIComponent('Rua B, 2')}`,
    );
    expect(buildRouteUrl([])).toBeNull();
    expect(buildRouteUrl(['Rua A, 1'])).toContain(`destination=${encodeURIComponent('Rua A, 1')}`);
    expect(buildRouteUrl(['Rua A, 1'])).not.toContain('waypoints=');
  });

  it('dia em America/Sao_Paulo vira janela UTC-3', () => {
    const { from, to } = dayRangeSaoPaulo('2026-12-28');
    expect(from.toISOString()).toBe('2026-12-28T03:00:00.000Z');
    expect(to.toISOString()).toBe('2026-12-29T03:00:00.000Z');
    expect(() => dayRangeSaoPaulo('28/12/2026')).toThrow(BadRequestException);
    expect(() => dayRangeSaoPaulo('2026-02-30')).toThrow(BadRequestException);
  });
});

describe('rota do dia (spec 044)', () => {
  it('técnico vê só a própria rota, paradas ordenadas com link de mapas', async () => {
    const { service, tx } = makeService();
    tx.calendarEvent.findMany.mockResolvedValue([
      event({ id: 'ev-2', startsAt: new Date('2026-12-28T15:00:00.000Z'), address: 'Rua B, 200' }),
      event({ id: 'ev-1' }),
      event({ id: 'ev-3', startsAt: new Date('2026-12-28T18:00:00.000Z'), address: null }),
    ]);
    const route = await service.getDayRoute(TENANT, asUser(TECH), '2026-12-28');
    const where = tx.calendarEvent.findMany.mock.calls[0][0].where;
    expect(where.tenantId).toBe(TENANT);
    expect(where.assignedToId).toBe(TECH.id);
    expect(where.status.in).toEqual(
      expect.arrayContaining([
        CalendarEventStatus.CONFIRMED,
        CalendarEventStatus.EN_ROUTE,
        CalendarEventStatus.IN_PROGRESS,
      ]),
    );
    expect(route.stops.map((s: any) => s.id)).toEqual(['ev-1', 'ev-2', 'ev-3']);
    expect(route.stops[0].mapsUrl).toContain('destination=');
    expect(route.stops[2].mapsUrl).toBeNull();
    expect(route.routeUrl).toContain(`destination=${encodeURIComponent('Rua B, 200')}`);
    expect(route.technicianId).toBe(TECH.id);
  });

  it('técnico pedindo rota de outro = 403; SALES/VIEWER = 403', async () => {
    const { service } = makeService();
    await expect(service.getDayRoute(TENANT, asUser(TECH), '2026-12-28', TECH2.id)).rejects.toThrow(
      ForbiddenException,
    );
    await expect(service.getDayRoute(TENANT, asUser(SALES), '2026-12-28')).rejects.toThrow(
      ForbiddenException,
    );
    await expect(service.getDayRoute(TENANT, asUser(VIEWER), '2026-12-28')).rejects.toThrow(
      ForbiddenException,
    );
  });

  it('gestor pede rota de técnico do tenant; técnico fora do tenant = 404', async () => {
    const { service, tx } = makeService();
    const route = await service.getDayRoute(TENANT, asUser(MANAGER), '2026-12-28', TECH2.id);
    expect(route.technicianId).toBe(TECH2.id);
    tx.user.findFirst.mockImplementation(async ({ where }: any) =>
      where.id === MANAGER.id ? MANAGER : null,
    );
    await expect(
      service.getDayRoute(TENANT, asUser(MANAGER), '2026-12-28', 'de-outro-tenant'),
    ).rejects.toThrow(NotFoundException);
  });
});

describe('configuração de lembretes (spec 044)', () => {
  it('só gestor configura: técnico (a si ou a outro), SALES e VIEWER = 403', async () => {
    const { service } = makeService();
    for (const actor of [TECH, SALES, VIEWER]) {
      await expect(
        service.upsertReminderConfig(TENANT, asUser(actor), TECH.id, { enabled: true }),
      ).rejects.toThrow(ForbiddenException);
    }
    await expect(
      service.upsertReminderConfig(TENANT, asUser(TECH), TECH2.id, { enabled: true }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('gestor configura antecedência e chat id, com auditoria', async () => {
    const { service, tx } = makeService();
    const config = await service.upsertReminderConfig(TENANT, asUser(MANAGER), TECH.id, {
      enabled: true,
      leadMinutes: 90,
      telegramChatId: '123456789',
    });
    expect(config.leadMinutes).toBe(90);
    expect(tx.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ entityType: 'field_reminder_config', userId: MANAGER.id }),
      }),
    );
  });

  it('valida antecedência 5–1440 e formato do chat id; alvo fora do tenant = 404', async () => {
    const { service, tx } = makeService();
    await expect(
      service.upsertReminderConfig(TENANT, asUser(MANAGER), TECH.id, { leadMinutes: 2 }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      service.upsertReminderConfig(TENANT, asUser(MANAGER), TECH.id, { leadMinutes: 5000 }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      service.upsertReminderConfig(TENANT, asUser(MANAGER), TECH.id, {
        telegramChatId: 'não-é-id',
      }),
    ).rejects.toThrow(BadRequestException);
    tx.user.findFirst.mockImplementation(async ({ where }: any) =>
      where.id === MANAGER.id ? MANAGER : null,
    );
    await expect(
      service.upsertReminderConfig(TENANT, asUser(MANAGER), 'de-outro-tenant', { enabled: true }),
    ).rejects.toThrow(NotFoundException);
  });

  it('técnico lista só a própria config e só as próprias entregas', async () => {
    const { service, tx } = makeService();
    await service.listReminderConfigs(TENANT, asUser(TECH));
    expect(tx.fieldReminderConfig.findMany.mock.calls[0][0].where).toEqual(
      expect.objectContaining({ tenantId: TENANT, userId: TECH.id }),
    );
    await service.listReminderDeliveries(TENANT, asUser(TECH), TECH2.id);
    expect(tx.fieldReminderDelivery.findMany.mock.calls[0][0].where).toEqual(
      expect.objectContaining({ tenantId: TENANT, userId: TECH.id }),
    );
    await expect(service.listReminderConfigs(TENANT, asUser(SALES))).rejects.toThrow(
      ForbiddenException,
    );
  });
});

describe('envio de lembretes (spec 044)', () => {
  const now = new Date('2026-12-28T11:05:00.000Z'); // 55 min antes das 12:00Z
  const config = {
    id: 'cfg-1',
    tenantId: TENANT,
    userId: TECH.id,
    enabled: true,
    leadMinutes: 60,
    telegramChatId: '123456789',
  };

  function dispatchSetup() {
    const ctx = makeService();
    ctx.tx.fieldReminderConfig.findMany.mockResolvedValue([config]);
    ctx.tx.calendarEvent.findMany.mockResolvedValue([event({})]);
    return ctx;
  }

  it('envia uma vez, grava SENT e audita; segunda passada não duplica', async () => {
    const { service, tx, notifier } = dispatchSetup();
    const first = await service.dispatchDueRemindersForTenant(TENANT, now);
    expect(first.sent).toBe(1);
    expect(notifier.sendReminder).toHaveBeenCalledTimes(1);
    expect(notifier.sendReminder.mock.calls[0][0]).toBe('123456789');
    expect(notifier.sendReminder.mock.calls[0][1]).toContain('Troca de roteador');
    expect(tx.fieldReminderDelivery.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          tenantId: TENANT,
          calendarEventId: 'ev-1',
          userId: TECH.id,
          leadMinutes: 60,
          eventStartsAt: new Date('2026-12-28T12:00:00.000Z'),
        }),
      }),
    );
    expect(tx.auditLog.create).toHaveBeenCalled();

    // Segunda passada: entrega já existe como SENT -> nada é reenviado.
    tx.fieldReminderDelivery.findFirst.mockResolvedValue({
      id: 'del-1',
      status: 'SENT',
      attempts: 1,
    });
    notifier.sendReminder.mockClear();
    const second = await service.dispatchDueRemindersForTenant(TENANT, now);
    expect(second.sent).toBe(0);
    expect(notifier.sendReminder).not.toHaveBeenCalled();
  });

  it('sem chat id configurado = SKIPPED auditado, sem enviar para destino errado', async () => {
    const { service, tx, notifier } = dispatchSetup();
    tx.fieldReminderConfig.findMany.mockResolvedValue([{ ...config, telegramChatId: null }]);
    const result = await service.dispatchDueRemindersForTenant(TENANT, now);
    expect(result.skipped).toBe(1);
    expect(notifier.sendReminder).not.toHaveBeenCalled();
    expect(tx.fieldReminderDelivery.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'SKIPPED' }) }),
    );
  });

  it('sem token (notifier skipped) = SKIPPED; falha = FAILED e tenta de novo na mesma linha', async () => {
    const a = dispatchSetup();
    a.notifier.sendReminder.mockResolvedValue({ ok: false, skipped: 'no-token' });
    const skipped = await a.service.dispatchDueRemindersForTenant(TENANT, now);
    expect(skipped.skipped).toBe(1);

    const b = dispatchSetup();
    b.notifier.sendReminder.mockResolvedValue({ ok: false, error: 'HTTP 500' });
    const failed = await b.service.dispatchDueRemindersForTenant(TENANT, now);
    expect(failed.failed).toBe(1);
    expect(b.tx.fieldReminderDelivery.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'FAILED', attempts: 1 }),
      }),
    );

    // Próxima passada com a linha FAILED (attempts=1): reenvia na mesma linha.
    b.tx.fieldReminderDelivery.findFirst.mockResolvedValue({
      id: 'del-1',
      status: 'FAILED',
      attempts: 1,
    });
    b.notifier.sendReminder.mockResolvedValue({ ok: true });
    const retry = await b.service.dispatchDueRemindersForTenant(TENANT, now);
    expect(retry.sent).toBe(1);
    expect(b.tx.fieldReminderDelivery.create).toHaveBeenCalledTimes(1);
  });

  it('fora da janela de antecedência não envia; reagendado gera lembrete novo', async () => {
    const { service, tx, notifier } = dispatchSetup();
    const early = await service.dispatchDueRemindersForTenant(
      TENANT,
      new Date('2026-12-28T09:00:00.000Z'),
    );
    expect(early.sent).toBe(0);
    expect(notifier.sendReminder).not.toHaveBeenCalled();

    // Mesmo evento, novo horário: a chave de dedup inclui eventStartsAt.
    tx.calendarEvent.findMany.mockResolvedValue([
      event({ startsAt: new Date('2026-12-28T14:00:00.000Z') }),
    ]);
    const rescheduled = await service.dispatchDueRemindersForTenant(
      TENANT,
      new Date('2026-12-28T13:05:00.000Z'),
    );
    expect(rescheduled.sent).toBe(1);
    expect(tx.fieldReminderDelivery.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          eventStartsAt: new Date('2026-12-28T14:00:00.000Z'),
        }),
      }),
    );
  });
});

describe('migration de lembretes com RLS (spec 044)', () => {
  const sql = readFileSync(
    join(__dirname, '../../prisma/migrations/20261224180000_field_reminders_rls/migration.sql'),
    'utf8',
  );

  it.each(['field_reminder_configs', 'field_reminder_deliveries'])(
    '%s nasce com RLS forçada, política tenant_isolation e grant mínimo a crm_app',
    (table) => {
      expect(sql).toContain(`'${table}'`);
      expect(sql).toContain('ENABLE ROW LEVEL SECURITY');
      expect(sql).toContain('FORCE ROW LEVEL SECURITY');
      expect(sql).toContain('CREATE POLICY tenant_isolation');
      expect(sql).toContain("current_setting(''app.tenant_id'', true)");
      expect(sql).toContain('GRANT SELECT, INSERT, UPDATE, DELETE');
      expect(sql).toContain('crm_app');
    },
  );

  it('unicidade de idempotência e de config por técnico estão no banco', () => {
    expect(sql).toContain('"tenant_id", "user_id"');
    expect(sql).toContain(
      '"tenant_id", "calendar_event_id", "user_id", "lead_minutes", "event_starts_at"',
    );
  });
});

describe('técnicos selecionáveis do slatec (spec 068)', () => {
  it('gestor lista técnicos ativos de campo do tenant, sem depender de atendimento', async () => {
    const { service, tx } = makeService();
    const rows = await service.listFieldTechnicians(TENANT, asUser(MANAGER));
    expect(rows).toBe(USERS);
    const args = tx.user.findMany.mock.calls[0][0];
    expect(args.where.tenantId).toBe(TENANT);
    expect(args.where.isActive).toBe(true);
    expect(args.where.role.in).toEqual(
      expect.arrayContaining([UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.SUPPORT]),
    );
    expect(args.where.role.in).not.toContain(UserRole.SALES);
    expect(args.where.role.in).not.toContain(UserRole.VIEWER);
    expect(args.where.role.in).not.toContain(UserRole.MANAGER);
    expect(args.select).toEqual({ id: true, name: true, role: true });
    expect(args.orderBy).toEqual({ name: 'asc' });
  });

  it.each([
    ['técnico', TECH],
    ['comercial', SALES],
    ['viewer', VIEWER],
  ])('%s é negado direto no serviço (403)', async (_name, user) => {
    const { service } = makeService();
    await expect(service.listFieldTechnicians(TENANT, asUser(user))).rejects.toThrow(
      ForbiddenException,
    );
  });

  it('papel vem do banco: claim de gestor com usuário comercial no banco é negada', async () => {
    const { service } = makeService();
    await expect(
      service.listFieldTechnicians(TENANT, { sub: SALES.id, role: UserRole.ADMIN } as never),
    ).rejects.toThrow(ForbiddenException);
  });
});
