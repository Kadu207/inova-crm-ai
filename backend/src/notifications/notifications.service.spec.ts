import { NotificationsService } from './notifications.service';

type Row = Record<string, unknown> & { id: string };
function makeFake() {
  const rows: Row[] = [];
  let seq = 0;
  const match = (r: Row, where: Record<string, unknown>): boolean =>
    Object.entries(where).every(([k, v]) => {
      if (k === 'OR') return (v as Record<string, unknown>[]).some((w) => match(r, w));
      const value = r[k];
      if (v !== null && typeof v === 'object' && !(v instanceof Date)) {
        const c = v as Record<string, unknown>;
        if ('lt' in c) return value instanceof Date && value.getTime() < (c.lt as Date).getTime();
        if ('gte' in c)
          return value instanceof Date && value.getTime() >= (c.gte as Date).getTime();
        if ('in' in c) return (c.in as unknown[]).includes(value);
        if ('in' in c) return (c.in as unknown[]).includes(value);
        return false;
      }
      return value === v;
    });
  const prisma = {
    notificationDelivery: {
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        if (
          rows.some(
            (r) =>
              r.tenantId === data.tenantId &&
              r.channel === data.channel &&
              r.dedupKey === data.dedupKey,
          )
        ) {
          const e = new Error('unique') as Error & { code: string };
          e.code = 'P2002';
          throw e;
        }
        const row: Row = {
          ...data,
          id: `nd-${++seq}`,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        rows.push(row);
        return row;
      }),
      findFirst: jest.fn(
        async ({ where }: { where: Record<string, unknown> }) =>
          rows.find((r) => match(r, where)) ?? null,
      ),
      findMany: jest.fn(async ({ where }: { where: Record<string, unknown> }) =>
        rows.filter((r) => match(r, where)),
      ),
      updateMany: jest.fn(
        async ({
          where,
          data,
        }: {
          where: Record<string, unknown>;
          data: Record<string, unknown>;
        }) => {
          let count = 0;
          for (const r of rows)
            if (match(r, where)) {
              for (const [k, v] of Object.entries(data)) {
                if (
                  v !== null &&
                  typeof v === 'object' &&
                  !(v instanceof Date) &&
                  'increment' in v
                ) {
                  (r as Record<string, number>)[k] += (v as { increment: number }).increment;
                } else r[k] = v;
              }
              count++;
            }
          return { count };
        },
      ),
    },
  };
  return { prisma, rows };
}

describe('Spec 061 fatia 2b — ledger de notificação (Telegram)', () => {
  it('sent nunca reenvia; repetição é duplicate', async () => {
    const { prisma } = makeFake();
    const svc = new NotificationsService(prisma as never);
    const send = jest.fn(async () => ({ outcome: 'sent' as const }));
    const input = {
      tenantId: 't1',
      kind: 'sla-alert',
      dedupKey: 'sla:1:ALERT_50:FIRST_RESPONSE',
      text: 'oi',
      send,
    };
    expect((await svc.deliverOnce(input)).state).toBe('sent');
    const again = await svc.deliverOnce(input);
    expect(again.duplicate).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('unknown (timeout ambíguo) nunca reenvia automaticamente', async () => {
    const { prisma } = makeFake();
    const svc = new NotificationsService(prisma as never);
    const send = jest.fn(async () => ({
      outcome: 'unknown' as const,
      error: 'timeout',
    }));
    const input = {
      tenantId: 't1',
      kind: 'booking',
      dedupKey: 'booking:evt-1',
      text: 'oi',
      send,
    };
    expect((await svc.deliverOnce(input)).state).toBe('unknown');
    expect((await svc.deliverOnce(input)).duplicate).toBe(true);
    const retry = await svc.retryPending('t1', async () => ({
      outcome: 'sent' as const,
    }));
    expect(retry.retried).toBe(0);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('failed pode ser reenviado pelo sweep com o mesmo texto', async () => {
    const { prisma, rows } = makeFake();
    const svc = new NotificationsService(prisma as never);
    const fail = jest.fn(async () => ({
      outcome: 'failed' as const,
      error: 'HTTP 500',
    }));
    await svc.deliverOnce({
      tenantId: 't1',
      kind: 'receivables',
      dedupKey: 'recv:1',
      text: 'cobrança',
      send: fail,
    });
    expect(rows[0].state).toBe('failed');
    const ok = jest.fn(async (_text: string) => ({ outcome: 'sent' as const }));
    const retry = await svc.retryPending('t1', ok);
    expect(retry).toEqual({ retried: 1, delivered: 1 });
    expect(ok).toHaveBeenCalledWith('cobrança');
    expect(rows[0].state).toBe('sent');
  });

  it('outro tenant com a mesma dedupKey é independente', async () => {
    const { prisma } = makeFake();
    const svc = new NotificationsService(prisma as never);
    const send = jest.fn(async () => ({ outcome: 'sent' as const }));
    await svc.deliverOnce({
      tenantId: 't1',
      kind: 'sla-alert',
      dedupKey: 'k',
      text: 'a',
      send,
    });
    await svc.deliverOnce({
      tenantId: 't2',
      kind: 'sla-alert',
      dedupKey: 'k',
      text: 'a',
      send,
    });
    expect(send).toHaveBeenCalledTimes(2);
  });
});

describe('Spec 061 fatia 3b — texto expurgado não reenvia', () => {
  it('failed com texto limpo pela retenção é ignorado pelo sweep', async () => {
    const { prisma, rows } = makeFake();
    const svc = new NotificationsService(prisma as never);
    await svc.deliverOnce({
      tenantId: 't1',
      kind: 'receivables',
      dedupKey: 'recv:old',
      text: 'cobrança',
      send: async () => ({ outcome: 'failed' as const, error: 'HTTP 500' }),
    });
    rows[0].text = '';
    const send = jest.fn(async (_text: string) => ({ outcome: 'sent' as const }));
    expect(await svc.retryPending('t1', send)).toEqual({ retried: 0, delivered: 0 });
    expect(send).not.toHaveBeenCalled();
  });
});
