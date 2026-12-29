import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { CalendarService } from './calendar.service';

describe('CalendarService', () => {
  // Spec 061 fatia 1: create/confirm/reject/booking rodam dentro da
  // transação do núcleo de idempotência (tx), com locks e updateMany
  // condicional. O mock de tx simula esse caminho.
  const txState: { current: Record<string, unknown> | null } = {
    current: null,
  };
  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([{ id: 'locked-1' }]),
    $executeRaw: jest.fn().mockResolvedValue(1),
    tenantConfig: {
      findUnique: jest.fn().mockResolvedValue({ value: { technicianIds: ['user-1', 'user-2'] } }),
    },
    user: {
      findMany: jest.fn().mockResolvedValue([{ id: 'user-1' }, { id: 'user-2' }]),
      findFirst: jest.fn().mockResolvedValue({ id: 'user-1' }),
    },
    conversation: { findFirst: jest.fn().mockResolvedValue({ id: 'conv-1' }) },
    task: { findFirst: jest.fn().mockResolvedValue({ id: 'task-1' }) },
    calendarEvent: {
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn().mockImplementation(() => Promise.resolve(txState.current)),
      update: jest
        .fn()
        .mockImplementation(({ where, data }) => Promise.resolve({ id: where.id, ...data })),
      updateMany: jest.fn().mockImplementation(({ where, data }) => {
        txState.current = { ...(txState.current ?? {}), id: where.id, ...data };
        return Promise.resolve({ count: 1 });
      }),
      create: jest
        .fn()
        .mockImplementation(({ data }) => Promise.resolve({ id: 'ev-public-1', ...data })),
    },
    contact: {
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest
        .fn()
        .mockImplementation(({ data }) => Promise.resolve({ id: 'contact-1', ...data })),
    },
    lead: {
      create: jest
        .fn()
        .mockImplementation(({ data }) => Promise.resolve({ id: 'lead-public-1', ...data })),
      findFirst: jest.fn().mockResolvedValue({
        id: 'lead-1',
        notes: 'Solicitação pela página pública de horários.',
        customFields: { origin: 'public-booking' },
      }),
      update: jest.fn().mockResolvedValue({ id: 'lead-1' }),
    },
  };
  const prisma = {
    calendarEvent: {
      findMany: jest.fn().mockResolvedValue([]),
      create: jest.fn().mockImplementation(({ data }) => Promise.resolve({ id: 'ev-1', ...data })),
      findFirst: jest.fn(),
      update: jest
        .fn()
        .mockImplementation(({ where, data }) => Promise.resolve({ id: where.id, ...data })),
      delete: jest.fn(),
      upsert: jest.fn(),
    },
    task: { findMany: jest.fn().mockResolvedValue([]), findFirst: jest.fn() },
    user: {
      findFirst: jest.fn().mockResolvedValue({ id: 'user-1' }),
      findMany: jest.fn().mockResolvedValue([{ id: 'user-1', name: 'Carlos', role: 'ADMIN' }]),
    },
    lead: {
      findFirst: jest.fn().mockResolvedValue({
        id: 'lead-1',
        notes: 'Solicitação pela página pública de horários.',
        customFields: {
          origin: 'public-booking',
          retentionExpiresAt: '2026-12-22T11:00:00.000Z',
        },
      }),
      update: jest.fn().mockResolvedValue({ id: 'lead-1' }),
    },
    conversation: { findFirst: jest.fn().mockResolvedValue({ id: 'conv-1' }) },
    calendarAccount: { findMany: jest.fn(), upsert: jest.fn() },
    tenantConfig: {
      findUnique: jest.fn().mockResolvedValue(null),
      upsert: jest.fn().mockResolvedValue({}),
    },
    tenant: {
      findFirst: jest.fn().mockResolvedValue({ id: 'tenant-a' }),
      findMany: jest.fn().mockResolvedValue([{ id: 'tenant-a' }]),
    },
    // Public flow: reads must go through the withTenant transaction client,
    // never the tenant-scoped delegates (they require ALS tenant context,
    // which @Public routes never get — production 500 regression).
    withTenant: jest.fn((_tenantId: string, fn: (tx: unknown) => Promise<unknown>) => fn(tx)),
    // Spec 061 fatia 2b: ledger de notificações do booking.
    notificationDelivery: {
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({
        id: 'nd-1',
        ...data,
      })),
      findFirst: jest.fn(async () => null),
      findMany: jest.fn(async () => []),
      updateMany: jest.fn(async () => ({ count: 1 })),
    },
  };
  const config = { get: jest.fn().mockReturnValue(undefined) };
  const telegramNotifier = {
    notifyNewBookingRequest: jest.fn().mockResolvedValue(undefined),
    buildText: jest.fn((input: unknown) => JSON.stringify(input)),
    sendOutcome: jest.fn().mockResolvedValue({ outcome: 'sent' }),
  };
  const service = new CalendarService(prisma as never, config as never, telegramNotifier as never);

  beforeEach(() => {
    jest.clearAllMocks();
    txState.current = null;
    tx.$queryRaw.mockResolvedValue([{ id: 'locked-1' }]);
    tx.$executeRaw.mockResolvedValue(1);
    tx.calendarEvent.findFirst.mockImplementation(() => Promise.resolve(txState.current));
    tx.calendarEvent.updateMany.mockImplementation(({ where, data }) => {
      txState.current = { ...(txState.current ?? {}), id: where.id, ...data };
      return Promise.resolve({ count: 1 });
    });
    tx.user.findFirst.mockResolvedValue({ id: 'user-1' });
    tx.conversation.findFirst.mockResolvedValue({ id: 'conv-1' });
    tx.task.findFirst.mockResolvedValue({ id: 'task-1' });
  });

  it('creates a CRM event scoped by tenant', async () => {
    const row = await service.create('tenant-a', {
      title: 'Follow-up',
      startsAt: '2026-11-27T10:00:00.000Z',
      endsAt: '2026-11-27T10:30:00.000Z',
      conversationId: 'conv-1',
    });
    expect(row.tenantId).toBe('tenant-a');
    expect(tx.calendarEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          tenantId: 'tenant-a',
          conversationId: 'conv-1',
        }),
      }),
    );
  });

  it('creates a technical appointment with the new fields and audit actor', async () => {
    const row = await service.create(
      'tenant-a',
      {
        title: 'Instalar câmeras',
        startsAt: '2026-11-27T13:00:00.000Z',
        endsAt: '2026-11-27T15:00:00.000Z',
        status: 'REQUESTED',
        serviceType: 'INSTALLATION',
        priority: 'HIGH',
        address: 'Rua A, 100',
        travelMinutes: 30,
        assignedToId: 'user-1',
        leadId: 'lead-1',
      } as never,
      'user-1',
    );
    expect(row).toMatchObject({
      status: 'REQUESTED',
      serviceType: 'INSTALLATION',
      priority: 'HIGH',
      address: 'Rua A, 100',
      travelMinutes: 30,
      assignedToId: 'user-1',
      createdById: 'user-1',
      updatedById: 'user-1',
    });
  });

  it('rejects endsAt before startsAt', async () => {
    await expect(
      service.create('tenant-a', {
        title: 'X',
        startsAt: '2026-11-27T11:00:00.000Z',
        endsAt: '2026-11-27T10:00:00.000Z',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects a technician from another tenant', async () => {
    tx.user.findFirst.mockResolvedValueOnce(null);
    await expect(
      service.create('tenant-a', {
        title: 'X',
        startsAt: '2026-11-27T10:00:00.000Z',
        endsAt: '2026-11-27T11:00:00.000Z',
        assignedToId: 'user-other-tenant',
      } as never),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(tx.calendarEvent.create).not.toHaveBeenCalled();
  });

  it('rejects a lead from another tenant', async () => {
    tx.lead.findFirst.mockResolvedValueOnce(null);
    await expect(
      service.create('tenant-a', {
        title: 'X',
        startsAt: '2026-11-27T10:00:00.000Z',
        endsAt: '2026-11-27T11:00:00.000Z',
        leadId: 'lead-other-tenant',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('blocks overlapping appointments for the same technician, counting travel', async () => {
    // Existing 10:00-11:00; candidate 11:15-12:00 with 30min travel
    // occupies from 10:45, overlapping the existing appointment.
    tx.calendarEvent.findMany.mockResolvedValueOnce([
      {
        id: 'ev-existing',
        title: 'Visita anterior',
        startsAt: new Date('2026-11-27T10:00:00.000Z'),
        endsAt: new Date('2026-11-27T11:00:00.000Z'),
        travelMinutes: 0,
      },
    ]);
    await expect(
      service.create('tenant-a', {
        title: 'Nova visita',
        startsAt: '2026-11-27T11:15:00.000Z',
        endsAt: '2026-11-27T12:00:00.000Z',
        travelMinutes: 30,
        assignedToId: 'user-1',
      } as never),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(tx.calendarEvent.create).not.toHaveBeenCalled();
  });

  it('allows back-to-back appointments when travel fits', async () => {
    tx.calendarEvent.findMany.mockResolvedValueOnce([
      {
        id: 'ev-existing',
        title: 'Visita anterior',
        startsAt: new Date('2026-11-27T10:00:00.000Z'),
        endsAt: new Date('2026-11-27T11:00:00.000Z'),
        travelMinutes: 0,
      },
    ]);
    const row = await service.create('tenant-a', {
      title: 'Nova visita',
      startsAt: '2026-11-27T11:30:00.000Z',
      endsAt: '2026-11-27T12:00:00.000Z',
      travelMinutes: 30,
      assignedToId: 'user-1',
    } as never);
    expect(row.title).toBe('Nova visita');
  });

  it('lists tasks with due dates in the same window', async () => {
    prisma.task.findMany.mockResolvedValueOnce([
      {
        id: 't1',
        title: 'Ligar',
        dueDate: new Date('2026-11-27T15:00:00.000Z'),
        status: 'PENDING',
      },
    ]);
    const result = await service.list(
      'tenant-a',
      '2026-11-23T00:00:00.000Z',
      '2026-11-30T00:00:00.000Z',
    );
    expect(result.tasks).toHaveLength(1);
    expect(result.tasks[0]?.type).toBe('task');
  });

  it('filters the list by technician and status', async () => {
    await service.list('tenant-a', '2026-11-23T00:00:00.000Z', '2026-11-30T00:00:00.000Z', {
      assignedToId: 'user-1',
      status: 'CONFIRMED' as never,
    });
    expect(prisma.calendarEvent.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          assignedToId: 'user-1',
          status: 'CONFIRMED',
        }),
      }),
    );
  });

  it('rejects an invalid status transition', async () => {
    prisma.calendarEvent.findFirst.mockResolvedValueOnce({
      id: 'ev-1',
      tenantId: 'tenant-a',
      status: 'COMPLETED',
      startsAt: new Date('2026-11-27T10:00:00.000Z'),
      endsAt: new Date('2026-11-27T11:00:00.000Z'),
      travelMinutes: 0,
      assignedToId: null,
      cancelledAt: null,
    });
    await expect(
      service.update('tenant-a', 'ev-1', { status: 'CONFIRMED' } as never),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('cancels preserving history instead of hard delete', async () => {
    prisma.calendarEvent.findFirst.mockResolvedValueOnce({
      id: 'ev-1',
      tenantId: 'tenant-a',
      status: 'CONFIRMED',
    });
    const row = await service.remove('tenant-a', 'ev-1', 'user-1');
    expect(prisma.calendarEvent.delete).not.toHaveBeenCalled();
    expect(row.status).toBe('CANCELLED');
    expect(row.cancelledAt).toBeInstanceOf(Date);
    expect(row.updatedById).toBe('user-1');
  });

  it('exports appointments as pt-BR CSV with BOM, escaping and filters', async () => {
    prisma.calendarEvent.findMany.mockResolvedValueOnce([
      {
        title: 'Instalação; "câmeras"',
        startsAt: new Date('2026-12-22T16:00:00.000Z'),
        endsAt: new Date('2026-12-22T18:00:00.000Z'),
        status: 'CONFIRMED',
        serviceType: 'INSTALLATION',
        priority: 'HIGH',
        address: 'Rua A, 100\nSala 2',
        travelMinutes: 30,
        notes: '=2+2 não é fórmula',
        assignedTo: { id: 'user-1', name: 'Carlos' },
        lead: {
          id: 'lead-1',
          title: 'Lead',
          contact: { id: 'c1', name: 'Ana', phone: '319999' },
        },
        conversation: null,
      },
    ]);
    const csv = await service.exportCsv(
      'tenant-a',
      '2026-12-21T00:00:00.000Z',
      '2026-12-28T00:00:00.000Z',
      { assignedToId: 'user-1', status: 'CONFIRMED' as never },
    );
    expect(csv.startsWith('\uFEFFInício;Fim;Título;Cliente;Técnico;Status')).toBe(true);
    // 16:00Z = 13:00 em America/Sao_Paulo
    expect(csv).toContain('22/12/2026 13:00;22/12/2026 15:00');
    expect(csv).toContain('"Instalação; ""câmeras"""');
    expect(csv).toContain('Ana · 319999;Carlos;Confirmado;Instalação;Alta');
    expect(csv).toContain('"Rua A, 100\nSala 2";30;\'=2+2 não é fórmula');
    expect(prisma.calendarEvent.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          tenantId: 'tenant-a',
          assignedToId: 'user-1',
          status: 'CONFIRMED',
        }),
      }),
    );
    expect(prisma.task.findMany).not.toHaveBeenCalled();
  });

  it('rejects an invalid export period', async () => {
    await expect(
      service.exportCsv('tenant-a', '2026-12-28T00:00:00.000Z', '2026-12-21T00:00:00.000Z'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('lists technicians of the tenant with id, name and role only', async () => {
    const rows = await service.technicians('tenant-a');
    expect(rows).toEqual([{ id: 'user-1', name: 'Carlos', role: 'ADMIN' }]);
    expect(prisma.user.findMany).toHaveBeenCalledWith({
      where: { tenantId: 'tenant-a' },
      select: { id: true, name: true, role: true },
      orderBy: { name: 'asc' },
    });
  });

  describe('spec 050 — agenda SUPPORT/VIEWER: escopo, janela e PII', () => {
    const support = { sub: 'tech-1', role: 'SUPPORT' } as never;
    const viewer = { sub: 'viewer-1', role: 'VIEWER' } as never;
    const eventRow = (assignedToId: string) => ({
      id: `ev-${assignedToId}`,
      title: 'Instalação',
      assignedToId,
      address: 'Rua A, 100',
      notes: 'portão azul',
      assignedTo: { id: assignedToId, name: 'Técnico' },
      lead: {
        id: 'lead-1',
        title: 'Lead',
        contact: { id: 'c1', name: 'Ana', phone: '319999' },
      },
      conversation: {
        id: 'conv-1',
        contact: { id: 'c1', name: 'Ana', phone: '319999' },
      },
    });

    it('SUPPORT só lista os próprios eventos, mesmo pedindo outro técnico', async () => {
      await service.list(
        'tenant-a',
        '2026-12-21T00:00:00.000Z',
        '2026-12-28T00:00:00.000Z',
        { assignedToId: 'tech-2' },
        support,
      );
      expect(prisma.calendarEvent.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            tenantId: 'tenant-a',
            assignedToId: 'tech-1',
          }),
        }),
      );
      expect(prisma.task.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ assignedToId: 'tech-1' }),
        }),
      );
    });

    it('SUPPORT e VIEWER têm janela máxima de 31 dias na agenda', async () => {
      for (const actor of [support, viewer]) {
        await expect(
          service.list(
            'tenant-a',
            '2026-01-01T00:00:00.000Z',
            '2026-03-01T00:00:00.000Z',
            {},
            actor,
          ),
        ).rejects.toBeInstanceOf(BadRequestException);
      }
      expect(prisma.calendarEvent.findMany).not.toHaveBeenCalled();
    });

    it('VIEWER vê a grade sem PII de evento de outro; o dele mantém detalhe', async () => {
      prisma.calendarEvent.findMany.mockResolvedValueOnce([
        eventRow('tech-1'),
        eventRow('viewer-1'),
      ]);
      const result = await service.list(
        'tenant-a',
        '2026-12-21T00:00:00.000Z',
        '2026-12-28T00:00:00.000Z',
        {},
        viewer,
      );
      const [other, own] = result.events as Record<string, unknown>[];
      expect(other).toMatchObject({
        address: null,
        notes: null,
        lead: null,
        conversation: null,
      });
      expect(JSON.stringify(other)).not.toContain('319999');
      expect(own).toMatchObject({
        address: 'Rua A, 100',
        notes: 'portão azul',
      });
    });

    it('ADMIN mantém janela longa e detalhe completo', async () => {
      prisma.calendarEvent.findMany.mockResolvedValueOnce([eventRow('tech-1')]);
      const result = await service.list(
        'tenant-a',
        '2026-01-01T00:00:00.000Z',
        '2026-06-01T00:00:00.000Z',
        {},
        { sub: 'admin-1', role: 'ADMIN' } as never,
      );
      expect((result.events[0] as Record<string, unknown>).address).toBe('Rua A, 100');
    });

    it('technicians: SUPPORT recebe só o próprio registro', async () => {
      await service.technicians('tenant-a', support);
      expect(prisma.user.findMany).toHaveBeenCalledWith({
        where: { tenantId: 'tenant-a', id: 'tech-1' },
        select: { id: true, name: true, role: true },
        orderBy: { name: 'asc' },
      });
    });
  });

  describe('availability config (phase 2)', () => {
    it('returns Carlos defaults when never configured', async () => {
      const config = await service.getAvailabilityConfig('tenant-a');
      expect(config).toMatchObject({
        timezone: 'America/Sao_Paulo',
        durationMinutes: 60,
        travelMinutes: 20,
        minNoticeHours: 4,
        horizonDays: 14,
        retentionHours: 24,
        bookingMode: 'REQUEST',
        technicianIds: [],
      });
      expect(config.windows).toContainEqual({
        weekday: 1,
        start: '08:00',
        end: '18:30',
      });
      expect(config.windows).toContainEqual({
        weekday: 6,
        start: '08:30',
        end: '12:30',
      });
      expect(config.windows.some((w) => w.weekday === 0)).toBe(false);
    });

    it('saves a partial update merged over defaults, scoped by tenant', async () => {
      prisma.user.findMany.mockResolvedValue([{ id: 'user-1' }, { id: 'user-2' }]);
      const config = await service.updateAvailabilityConfig('tenant-a', {
        travelMinutes: 30,
        technicianIds: ['user-1', 'user-2'],
      });
      expect(config.travelMinutes).toBe(30);
      expect(config.durationMinutes).toBe(60);
      expect(prisma.tenantConfig.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            tenantId_key: { tenantId: 'tenant-a', key: 'agendaAvailability' },
          },
        }),
      );
    });

    it('rejects invalid window and out-of-range values', async () => {
      await expect(
        service.updateAvailabilityConfig('tenant-a', {
          windows: [{ weekday: 1, start: '18:30', end: '08:00' }],
        }),
      ).rejects.toThrow(BadRequestException);
      await expect(
        service.updateAvailabilityConfig('tenant-a', { travelMinutes: 999 }),
      ).rejects.toThrow(BadRequestException);
      await expect(
        service.updateAvailabilityConfig('tenant-a', {
          bookingMode: 'AUTO' as never,
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('rejects technician from another tenant', async () => {
      prisma.user.findMany.mockResolvedValue([{ id: 'user-1' }]);
      await expect(
        service.updateAvailabilityConfig('tenant-a', {
          technicianIds: ['user-1', 'outsider'],
        }),
      ).rejects.toThrow(BadRequestException);
      expect(prisma.tenantConfig.upsert).not.toHaveBeenCalled();
    });
  });

  describe('public availability (phase 2, unauthenticated)', () => {
    it('reads config and events inside withTenant, not via ALS delegates', async () => {
      const result = await service.publicAvailability('inova');

      expect(prisma.tenant.findFirst).toHaveBeenCalledWith({
        where: { OR: [{ slug: 'inova' }, { id: 'inova' }] },
        select: { id: true },
      });
      expect(prisma.withTenant).toHaveBeenCalledWith('tenant-a', expect.any(Function));
      expect(tx.tenantConfig.findUnique).toHaveBeenCalledWith({
        where: {
          tenantId_key: { tenantId: 'tenant-a', key: 'agendaAvailability' },
        },
      });
      // Capacity comes from the configured participants only.
      expect(tx.user.findMany).not.toHaveBeenCalled();
      expect(tx.calendarEvent.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ tenantId: 'tenant-a' }),
          select: {
            startsAt: true,
            endsAt: true,
            travelMinutes: true,
            assignedToId: true,
            provider: true,
            serviceType: true,
          },
        }),
      );
      // Regression: tenant-scoped delegates throw without ALS tenant context.
      expect(prisma.tenantConfig.findUnique).not.toHaveBeenCalled();
      expect(prisma.user.findMany).not.toHaveBeenCalled();
      expect(prisma.calendarEvent.findMany).not.toHaveBeenCalled();

      expect(result.timezone).toBe('America/Sao_Paulo');
      expect(result.durationMinutes).toBe(60);
      expect(result.days).toHaveLength(14);
      expect(result.days.every((day) => Array.isArray(day.slots))).toBe(true);
    });

    it('offers no slots when no participating technician is configured (fail-closed)', async () => {
      tx.tenantConfig.findUnique.mockResolvedValueOnce(null);
      const result = await service.publicAvailability('inova');
      expect(result.days).toHaveLength(14);
      expect(result.days.every((day) => day.slots.length === 0)).toBe(true);
      // Capacity must come only from configured participants: never fall
      // back to every user in the tenant (any role, active or not).
      expect(tx.user.findMany).not.toHaveBeenCalled();
    });

    it('returns 404 for an unknown tenant slug without opening a transaction', async () => {
      prisma.tenant.findFirst.mockResolvedValueOnce(null);
      await expect(service.publicAvailability('nope')).rejects.toThrow(NotFoundException);
      expect(prisma.withTenant).not.toHaveBeenCalled();
    });
  });

  describe('public booking request (phase 2, unauthenticated)', () => {
    // Monday 2026-12-21 08:00 America/Sao_Paulo; request Tue 10:00 local.
    const now = new Date('2026-12-21T11:00:00.000Z');
    const dto = {
      startsAt: '2026-12-22T13:00:00.000Z',
      name: 'Maria Silva',
      whatsapp: '(31) 99999-0000',
      city: 'Conselheiro Lafaiete',
      state: 'mg',
      serviceType: 'TECHNICAL_VISIT' as never,
      description: 'Wi-Fi caindo no escritório',
      privacyAccepted: true,
      privacyPolicyVersion: '2026-12-20',
      privacyAcceptedAt: '2026-12-21T10:59:00.000Z',
    };

    it('creates lead + REQUESTED event inside withTenant, with 24h retention', async () => {
      const result = await service.publicBookingRequest('inova', dto, now);

      expect(prisma.withTenant).toHaveBeenCalledWith(
        'tenant-a',
        expect.any(Function),
        expect.anything(),
      );
      // Regression: tenant-scoped delegates throw without ALS tenant context.
      expect(prisma.calendarEvent.create).not.toHaveBeenCalled();
      expect(tx.contact.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            tenantId: 'tenant-a',
            phone: '5531999990000',
            whatsappExternalId: '5531999990000',
          }),
        }),
      );
      expect(tx.lead.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            tenantId: 'tenant-a',
            contactId: 'contact-1',
            source: 'WEB',
            customFields: expect.objectContaining({
              origin: 'public-booking',
              city: 'Conselheiro Lafaiete',
              state: 'MG',
              privacy: expect.objectContaining({
                accepted: true,
                acceptedAt: now.toISOString(),
                policyVersion: '2026-12-20',
              }),
            }),
          }),
        }),
      );
      expect(tx.calendarEvent.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            tenantId: 'tenant-a',
            status: 'REQUESTED',
            serviceType: 'TECHNICAL_VISIT',
            travelMinutes: 20,
            leadId: 'lead-public-1',
            startsAt: new Date('2026-12-22T13:00:00.000Z'),
            endsAt: new Date('2026-12-22T14:00:00.000Z'),
          }),
        }),
      );
      expect(result).toMatchObject({
        status: 'REQUESTED',
        bookingMode: 'REQUEST',
        deduplicated: false,
        retentionExpiresAt: '2026-12-22T11:00:00.000Z',
      });
      // New request notifies Carlos on Telegram via the ledger (fatia 2b):
      // texto montado dos dados do booking e envio classificado uma vez.
      expect(telegramNotifier.buildText).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'Maria Silva',
          whatsapp: '5531999990000',
          city: 'Conselheiro Lafaiete',
          state: 'MG',
          serviceLabel: 'Visita técnica',
          startsAt: new Date('2026-12-22T13:00:00.000Z'),
          direct: false,
        }),
      );
      expect(telegramNotifier.sendOutcome).toHaveBeenCalledTimes(1);
      expect(prisma.notificationDelivery.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            kind: 'booking-request',
            state: 'pending',
          }),
        }),
      );
      // No internal ids in the public response.
      expect(JSON.stringify(result)).not.toContain('lead-public-1');
      expect(JSON.stringify(result)).not.toContain('ev-public-1');
    });

    it('rejects a slot that filled up meanwhile, creating nothing', async () => {
      const busy = (assignedToId: string) => ({
        startsAt: new Date('2026-12-22T13:00:00.000Z'),
        endsAt: new Date('2026-12-22T14:00:00.000Z'),
        travelMinutes: 20,
        assignedToId,
        provider: 'crm',
        serviceType: 'TECHNICAL_VISIT',
      });
      tx.calendarEvent.findMany.mockResolvedValueOnce([busy('user-1'), busy('user-2')]);
      await expect(service.publicBookingRequest('inova', dto, now)).rejects.toThrow(
        ConflictException,
      );
      expect(tx.lead.create).not.toHaveBeenCalled();
      expect(tx.calendarEvent.create).not.toHaveBeenCalled();
    });

    it('rejects a public request when no participating technician is configured', async () => {
      tx.tenantConfig.findUnique.mockResolvedValueOnce(null);
      await expect(service.publicBookingRequest('inova', dto, now)).rejects.toThrow(
        ConflictException,
      );
      expect(tx.user.findMany).not.toHaveBeenCalled();
      expect(tx.lead.create).not.toHaveBeenCalled();
      expect(tx.calendarEvent.create).not.toHaveBeenCalled();
    });

    it('rejects a direct public request under an unassigned company BLOCK, creating nothing', async () => {
      tx.calendarEvent.findMany.mockResolvedValueOnce([
        {
          startsAt: new Date('2026-12-22T03:00:00.000Z'),
          endsAt: new Date('2026-12-23T03:00:00.000Z'),
          travelMinutes: 0,
          assignedToId: null,
          provider: 'crm',
          serviceType: 'BLOCK',
        },
      ]);
      await expect(service.publicBookingRequest('inova', dto, now)).rejects.toThrow(
        ConflictException,
      );
      expect(tx.lead.create).not.toHaveBeenCalled();
      expect(tx.calendarEvent.create).not.toHaveBeenCalled();
    });

    it('rejects outside-window, no-notice, missing city/UF, bad WhatsApp and honeypot', async () => {
      // Sunday 2026-12-27 10:00 local: closed.
      await expect(
        service.publicBookingRequest(
          'inova',
          { ...dto, startsAt: '2026-12-27T13:00:00.000Z' },
          now,
        ),
      ).rejects.toThrow(ConflictException);
      // Same morning, inside the 4h minimum notice.
      await expect(
        service.publicBookingRequest(
          'inova',
          { ...dto, startsAt: '2026-12-21T13:00:00.000Z' },
          now,
        ),
      ).rejects.toThrow(ConflictException);
      await expect(
        service.publicBookingRequest('inova', { ...dto, city: ' ' }, now),
      ).rejects.toThrow(BadRequestException);
      await expect(
        service.publicBookingRequest('inova', { ...dto, state: 'XX' }, now),
      ).rejects.toThrow(BadRequestException);
      await expect(
        service.publicBookingRequest('inova', { ...dto, whatsapp: '123' }, now),
      ).rejects.toThrow(BadRequestException);
      await expect(
        service.publicBookingRequest('inova', { ...dto, website: 'http://spam' }, now),
      ).rejects.toThrow(BadRequestException);
      // Privacy consent is mandatory (phase 2, PR 5).
      await expect(
        service.publicBookingRequest('inova', { ...dto, privacyAccepted: false }, now),
      ).rejects.toThrow(BadRequestException);
      expect(tx.lead.create).not.toHaveBeenCalled();
    });

    it('reuses a pending request from the same WhatsApp instead of duplicating', async () => {
      tx.contact.findFirst.mockResolvedValueOnce({
        id: 'contact-1',
        name: 'Maria Silva',
      });
      tx.calendarEvent.findFirst.mockResolvedValueOnce({
        id: 'ev-pending',
        leadId: 'lead-1',
        status: 'REQUESTED',
        startsAt: new Date('2026-12-22T13:00:00.000Z'),
        endsAt: new Date('2026-12-22T14:00:00.000Z'),
        notes: 'Retenção até: 2026-12-22T11:00:00.000Z',
      });
      const result = await service.publicBookingRequest('inova', dto, now);
      expect(result).toMatchObject({
        deduplicated: true,
        status: 'REQUESTED',
        retentionExpiresAt: '2026-12-22T11:00:00.000Z',
      });
      expect(tx.lead.create).not.toHaveBeenCalled();
      expect(tx.calendarEvent.create).not.toHaveBeenCalled();
      expect(tx.lead.update).toHaveBeenCalled();
      // Deduplicated requests never re-notify.
      expect(telegramNotifier.sendOutcome).not.toHaveBeenCalled();
    });

    it('still succeeds when the Telegram notification fails', async () => {
      telegramNotifier.sendOutcome.mockRejectedValueOnce(new Error('telegram down'));
      const result = await service.publicBookingRequest('inova', dto, now);
      expect(result).toMatchObject({
        status: 'REQUESTED',
        deduplicated: false,
      });
      expect(tx.lead.create).toHaveBeenCalled();
      expect(tx.calendarEvent.create).toHaveBeenCalled();
    });

    it('born CONFIRMED when bookingMode is DIRECT', async () => {
      tx.tenantConfig.findUnique.mockResolvedValueOnce({
        value: { bookingMode: 'DIRECT', technicianIds: ['user-1', 'user-2'] },
      });
      const result = await service.publicBookingRequest('inova', dto, now);
      expect(result).toMatchObject({
        status: 'CONFIRMED',
        bookingMode: 'DIRECT',
        retentionExpiresAt: null,
      });
      expect(tx.calendarEvent.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ status: 'CONFIRMED' }),
        }),
      );
    });
  });

  describe('confirm / reject / expire (phase 2, PR 4)', () => {
    const requested = {
      id: 'ev-req-1',
      tenantId: 'tenant-a',
      status: 'REQUESTED',
      startsAt: new Date('2026-12-22T13:00:00.000Z'),
      endsAt: new Date('2026-12-22T14:00:00.000Z'),
      travelMinutes: 20,
      assignedToId: null,
      leadId: 'lead-1',
      notes: 'Solicitação pela página pública de horários.',
      retentionExpiresAt: new Date('2026-12-22T11:00:00.000Z'),
      cancelledAt: null,
    };
    const now = new Date('2026-12-21T12:00:00.000Z');

    it('confirms choosing the technician and adjusting travel, clearing retention', async () => {
      prisma.calendarEvent.findFirst.mockResolvedValueOnce({ ...requested });
      txState.current = { ...requested };
      const row = await service.confirmBookingRequest(
        'tenant-a',
        'ev-req-1',
        { assignedToId: 'user-1', travelMinutes: 45 },
        'user-1',
        now,
      );
      expect(row).toMatchObject({
        status: 'CONFIRMED',
        assignedToId: 'user-1',
        travelMinutes: 45,
        retentionExpiresAt: null,
        updatedById: 'user-1',
      });
      expect(tx.lead.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'lead-1' },
          data: expect.objectContaining({
            customFields: expect.objectContaining({
              bookingStatus: 'confirmed',
            }),
          }),
        }),
      );
    });

    it('confirm defaults travel to the requested buffer and blocks technician conflicts', async () => {
      prisma.calendarEvent.findFirst.mockResolvedValueOnce({ ...requested });
      txState.current = { ...requested };
      tx.calendarEvent.findMany.mockResolvedValueOnce([
        {
          id: 'ev-other',
          title: 'Outra visita',
          startsAt: new Date('2026-12-22T12:30:00.000Z'),
          endsAt: new Date('2026-12-22T13:30:00.000Z'),
          travelMinutes: 0,
        },
      ]);
      await expect(
        service.confirmBookingRequest(
          'tenant-a',
          'ev-req-1',
          { assignedToId: 'user-1' },
          'user-1',
          now,
        ),
      ).rejects.toThrow(ConflictException);
      expect(tx.calendarEvent.updateMany).not.toHaveBeenCalled();
    });

    it('confirm after the retention lapsed expires it and frees the slot', async () => {
      prisma.calendarEvent.findFirst.mockResolvedValueOnce({ ...requested });
      const late = new Date('2026-12-22T11:30:00.000Z');
      await expect(
        service.confirmBookingRequest(
          'tenant-a',
          'ev-req-1',
          { assignedToId: 'user-1' },
          'user-1',
          late,
        ),
      ).rejects.toThrow(ConflictException);
      expect(prisma.calendarEvent.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'ev-req-1' },
          data: expect.objectContaining({
            status: 'CANCELLED',
            retentionExpiresAt: null,
          }),
        }),
      );
      expect(prisma.lead.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            customFields: expect.objectContaining({ bookingStatus: 'expired' }),
          }),
        }),
      );
    });

    it('rejects freeing the slot, keeping history and the lead', async () => {
      prisma.calendarEvent.findFirst.mockResolvedValueOnce({ ...requested });
      txState.current = { ...requested };
      const row = await service.rejectBookingRequest(
        'tenant-a',
        'ev-req-1',
        { reason: 'Fora da área' },
        'user-1',
        now,
      );
      expect(row.status).toBe('CANCELLED');
      expect(row.cancelledAt).toEqual(now);
      expect(row.notes).toContain('Solicitação recusada');
      expect(row.notes).toContain('Fora da área');
      expect(prisma.calendarEvent.delete).not.toHaveBeenCalled();
      expect(tx.lead.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            customFields: expect.objectContaining({
              bookingStatus: 'rejected',
            }),
          }),
        }),
      );
    });

    it('only pending requests can be confirmed or rejected', async () => {
      prisma.calendarEvent.findFirst.mockResolvedValueOnce({
        ...requested,
        status: 'CONFIRMED',
      });
      txState.current = { ...requested, status: 'CONFIRMED' };
      await expect(
        service.confirmBookingRequest(
          'tenant-a',
          'ev-req-1',
          { assignedToId: 'user-1' },
          'user-1',
          now,
        ),
      ).rejects.toThrow(BadRequestException);
      prisma.calendarEvent.findFirst.mockResolvedValueOnce({
        ...requested,
        status: 'CANCELLED',
      });
      await expect(
        service.rejectBookingRequest('tenant-a', 'ev-req-1', {}, 'user-1', now),
      ).rejects.toThrow(BadRequestException);
      prisma.calendarEvent.findFirst.mockResolvedValueOnce(null);
      txState.current = null;
      tx.$queryRaw.mockResolvedValueOnce([]);
      await expect(
        service.confirmBookingRequest(
          'tenant-a',
          'nope',
          { assignedToId: 'user-1' },
          'user-1',
          now,
        ),
      ).rejects.toThrow(NotFoundException);
    });

    it('expires stale requests per tenant, preserving leads', async () => {
      prisma.calendarEvent.findMany.mockResolvedValueOnce([{ ...requested }]);
      const result = await service.expireStaleBookingRequests(new Date('2026-12-22T12:00:00.000Z'));
      expect(result).toEqual({ tenants: 1, expired: 1 });
      expect(prisma.tenant.findMany).toHaveBeenCalledWith({
        where: { status: { in: ['ACTIVE', 'TRIAL'] } },
        select: { id: true },
      });
      expect(prisma.calendarEvent.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            tenantId: 'tenant-a',
            status: 'REQUESTED',
            retentionExpiresAt: { lte: new Date('2026-12-22T12:00:00.000Z') },
          }),
        }),
      );
      expect(prisma.calendarEvent.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: 'CANCELLED',
            retentionExpiresAt: null,
          }),
        }),
      );
      expect(prisma.lead.update).toHaveBeenCalled();
    });
  });
});
