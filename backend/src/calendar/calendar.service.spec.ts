import { CalendarService } from './calendar.service';

describe('CalendarService', () => {
  const prisma = {
    calendarEvent: {
      findMany: jest.fn().mockResolvedValue([]),
      create: jest.fn().mockImplementation(({ data }) => Promise.resolve({ id: 'ev-1', ...data })),
      findFirst: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
      upsert: jest.fn(),
    },
    task: { findMany: jest.fn().mockResolvedValue([]) },
    calendarAccount: { findMany: jest.fn(), upsert: jest.fn() },
  };
  const config = { get: jest.fn().mockReturnValue(undefined) };
  const service = new CalendarService(prisma as never, config as never);

  it('creates a CRM event scoped by tenant', async () => {
    const row = await service.create('tenant-a', {
      title: 'Follow-up',
      startsAt: '2026-11-27T10:00:00.000Z',
      endsAt: '2026-11-27T10:30:00.000Z',
      conversationId: 'conv-1',
    });
    expect(row.tenantId).toBe('tenant-a');
    expect(prisma.calendarEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ tenantId: 'tenant-a', conversationId: 'conv-1' }),
      }),
    );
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
});
