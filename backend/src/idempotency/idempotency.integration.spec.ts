import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';
import { runWithTenant } from '../tenancy/tenant-context';
import { EventsService } from '../events/events.service';
import { FinanceService } from '../finance/finance.service';
import { BillingService } from '../billing/billing.service';
import { CalendarService } from '../calendar/calendar.service';
import { ServiceOrdersService } from '../service-orders/service-orders.service';
import {
  fingerprintPayload,
  IdempotencyInProgressException,
  IdempotencyService,
} from './idempotency.service';
import {
  CalendarEventStatus,
  InvoiceStatus,
  PaymentMethod,
  PaymentStatus,
  Prisma,
  UserRole,
} from '../generated/prisma/client';

/**
 * Spec 061 fatia 1 — provas em Postgres real (RLS forçada, papel restrito
 * crm_app). Gated como o RLS existente: RUN_IDEMPOTENCY_INTEGRATION=1 com
 * DATABASE_URL do papel da API e migrations aplicadas.
 */
const integrationDescribe =
  process.env.RUN_IDEMPOTENCY_INTEGRATION === '1' ? describe : describe.skip;

integrationDescribe('Spec 061 fatia 1 — idempotência (Postgres real)', () => {
  jest.setTimeout(120_000);
  const prisma = new PrismaService();
  const config = { get: () => undefined } as never;
  const events = new EventsService(prisma, config);
  const finance = new FinanceService(prisma, events);
  const billing = new BillingService(prisma);
  const bookingNotifications: unknown[] = [];
  const calendar = new CalendarService(prisma, config, {
    notifyNewBookingRequest: async (n: unknown) => {
      bookingNotifications.push(n);
    },
  } as never);
  const orders = new ServiceOrdersService(prisma);
  const idempotency = new IdempotencyService(prisma);

  const stamp = Date.now();
  let tenantA = '';
  let tenantB = '';
  let adminA = '';
  let adminA2 = '';
  let salesA = '';
  let adminB = '';

  async function makeTenant(slug: string) {
    const tenant = await prisma.tenant.create({ data: { slug, name: slug } });
    return tenant.id;
  }
  async function makeUser(tenantId: string, email: string, role: UserRole) {
    return prisma.withTenant(tenantId, async (tx) => {
      const user = await tx.user.create({
        data: { tenantId, email, passwordHash: 'x', name: email, role },
      });
      return user.id;
    });
  }
  async function makeInvoice(tenantId: string, number: string, amount = 1000) {
    return prisma.withTenant(tenantId, (tx) =>
      tx.invoice.create({
        data: {
          tenantId,
          number,
          clientName: 'Cliente Teste',
          description: 'Serviço',
          status: InvoiceStatus.SENT,
          amount: new Prisma.Decimal(amount),
        },
      }),
    );
  }
  async function paymentsOf(tenantId: string, invoiceId: string) {
    return prisma.withTenant(tenantId, (tx) =>
      tx.payment.findMany({ where: { tenantId, invoiceId }, orderBy: { createdAt: 'asc' } }),
    );
  }

  beforeAll(async () => {
    tenantA = await makeTenant(`idem-a-${stamp}`);
    tenantB = await makeTenant(`idem-b-${stamp}`);
    adminA = await makeUser(tenantA, `admin-a-${stamp}@t.local`, UserRole.ADMIN);
    adminA2 = await makeUser(tenantA, `admin-a2-${stamp}@t.local`, UserRole.ADMIN);
    salesA = await makeUser(tenantA, `sales-a-${stamp}@t.local`, UserRole.SALES);
    adminB = await makeUser(tenantB, `admin-b-${stamp}@t.local`, UserRole.ADMIN);
  });

  afterAll(async () => {
    await prisma.onModuleDestroy();
  });

  it('repetição sequencial do pagamento parcial = um efeito, replay marcado', async () => {
    const invoice = await makeInvoice(tenantA, `SEQ-${stamp}`);
    const key = randomUUID();
    const dto = { amount: 400, method: PaymentMethod.CASH };
    const first = await finance.registerPaymentIdempotent(tenantA, invoice.id, dto, {
      actorId: adminA,
      idempotencyKey: key,
    });
    const second = await finance.registerPaymentIdempotent(tenantA, invoice.id, dto, {
      actorId: adminA,
      idempotencyKey: key,
    });
    expect(first.replayed).toBe(false);
    expect(second.replayed).toBe(true);
    expect(second.result.balance).toBe('600.00');
    const payments = await paymentsOf(tenantA, invoice.id);
    expect(payments).toHaveLength(1);
    expect(payments[0].status).toBe(PaymentStatus.COMPLETED);
  });

  it('20× paralela mesma chave = um pagamento, um executor e 19 replays', async () => {
    const invoice = await makeInvoice(tenantA, `PAR-${stamp}`);
    const key = randomUUID();
    const dto = { amount: 250, method: PaymentMethod.CASH };
    const results = await Promise.all(
      Array.from({ length: 20 }, () =>
        finance.registerPaymentIdempotent(tenantA, invoice.id, dto, {
          actorId: adminA,
          idempotencyKey: key,
        }),
      ),
    );
    expect(results.filter((r) => !r.replayed)).toHaveLength(1);
    expect(results.filter((r) => r.replayed)).toHaveLength(19);
    expect(await paymentsOf(tenantA, invoice.id)).toHaveLength(1);
  });

  it('mesma chave com payload divergente = 422 sem executar', async () => {
    const invoice = await makeInvoice(tenantA, `DIV-${stamp}`);
    const key = randomUUID();
    await finance.registerPaymentIdempotent(
      tenantA,
      invoice.id,
      { amount: 100, method: PaymentMethod.CASH },
      { actorId: adminA, idempotencyKey: key },
    );
    await expect(
      finance.registerPaymentIdempotent(
        tenantA,
        invoice.id,
        { amount: 101, method: PaymentMethod.CASH },
        { actorId: adminA, idempotencyKey: key },
      ),
    ).rejects.toThrow(UnprocessableEntityException);
    expect(await paymentsOf(tenantA, invoice.id)).toHaveLength(1);
  });

  it('outro ator e outro tenant com a mesma chave são independentes', async () => {
    const invoiceA = await makeInvoice(tenantA, `ACT-${stamp}`);
    const invoiceB = await makeInvoice(tenantB, `ACT-${stamp}`);
    const key = randomUUID();
    const dto = { amount: 100, method: PaymentMethod.CASH };
    await finance.registerPaymentIdempotent(tenantA, invoiceA.id, dto, {
      actorId: adminA,
      idempotencyKey: key,
    });
    const otherActor = await finance.registerPaymentIdempotent(tenantA, invoiceA.id, dto, {
      actorId: adminA2,
      idempotencyKey: key,
    });
    expect(otherActor.replayed).toBe(false);
    const otherTenant = await finance.registerPaymentIdempotent(tenantB, invoiceB.id, dto, {
      actorId: adminB,
      idempotencyKey: key,
    });
    expect(otherTenant.replayed).toBe(false);
    expect(await paymentsOf(tenantA, invoiceA.id)).toHaveLength(2);
    expect(await paymentsOf(tenantB, invoiceB.id)).toHaveLength(1);
  });

  it('replay negado após rebaixamento e após desativação do ator', async () => {
    const invoice = await makeInvoice(tenantA, `DOWN-${stamp}`);
    const key = randomUUID();
    const dto = { amount: 100, method: PaymentMethod.CASH };
    await finance.registerPaymentIdempotent(tenantA, invoice.id, dto, {
      actorId: adminA2,
      idempotencyKey: key,
    });
    await prisma.withTenant(tenantA, (tx) =>
      tx.user.updateMany({
        where: { id: adminA2, tenantId: tenantA },
        data: { role: UserRole.MANAGER },
      }),
    );
    await expect(
      finance.registerPaymentIdempotent(tenantA, invoice.id, dto, {
        actorId: adminA2,
        idempotencyKey: key,
      }),
    ).rejects.toThrow(ForbiddenException);
    await prisma.withTenant(tenantA, (tx) =>
      tx.user.updateMany({
        where: { id: adminA2, tenantId: tenantA },
        data: { role: UserRole.ADMIN, isActive: false },
      }),
    );
    await expect(
      finance.registerPaymentIdempotent(tenantA, invoice.id, dto, {
        actorId: adminA2,
        idempotencyKey: key,
      }),
    ).rejects.toThrow(ForbiddenException);
    await prisma.withTenant(tenantA, (tx) =>
      tx.user.updateMany({ where: { id: adminA2, tenantId: tenantA }, data: { isActive: true } }),
    );
    expect(await paymentsOf(tenantA, invoice.id)).toHaveLength(1);
  });

  it('pagamento parcial concorrente (chaves distintas) nunca excede o saldo', async () => {
    const invoice = await makeInvoice(tenantA, `RACE-${stamp}`, 1000);
    const attempts = await Promise.allSettled(
      Array.from({ length: 10 }, () =>
        finance.registerPaymentIdempotent(
          tenantA,
          invoice.id,
          { amount: 200, method: PaymentMethod.CASH },
          { actorId: adminA, idempotencyKey: randomUUID() },
        ),
      ),
    );
    expect(attempts.filter((a) => a.status === 'fulfilled')).toHaveLength(5);
    const rejected = attempts.filter((a) => a.status === 'rejected') as PromiseRejectedResult[];
    expect(rejected).toHaveLength(5);
    for (const r of rejected) expect(r.reason).toBeInstanceOf(BadRequestException);
    const payments = await paymentsOf(tenantA, invoice.id);
    const total = payments.reduce((acc, p) => acc.plus(p.amount), new Prisma.Decimal(0));
    expect(total.toFixed(2)).toBe('1000.00');
    const after = await runWithTenant(tenantA, () => finance.findOne(tenantA, invoice.id));
    expect(after.paymentState).toBe('QUITADO');
    expect(after.balance).toBe('0.00');
  });

  it('quitar em corrida: um sucesso, um erro, um pagamento', async () => {
    const invoice = await makeInvoice(tenantA, `PAY-${stamp}`, 500);
    const attempts = await Promise.allSettled([
      finance.markPaidIdempotent(
        tenantA,
        invoice.id,
        { method: PaymentMethod.CASH },
        { actorId: adminA, idempotencyKey: randomUUID() },
      ),
      finance.markPaidIdempotent(
        tenantA,
        invoice.id,
        { method: PaymentMethod.CASH },
        { actorId: adminA, idempotencyKey: randomUUID() },
      ),
    ]);
    expect(attempts.filter((a) => a.status === 'fulfilled')).toHaveLength(1);
    expect(attempts.filter((a) => a.status === 'rejected')).toHaveLength(1);
    expect(await paymentsOf(tenantA, invoice.id)).toHaveLength(1);
  });

  it('cobrança e reabertura repetidas não republicam evento', async () => {
    const invoice = await makeInvoice(tenantA, `CHG-${stamp}`, 300);
    const chargeKey = randomUUID();
    const c1 = await finance.generateChargeIdempotent(tenantA, invoice.id, {
      actorId: adminA,
      idempotencyKey: chargeKey,
    });
    const dispatchSpy = jest.spyOn(events, 'dispatchAfterCommit');
    const c2 = await finance.generateChargeIdempotent(tenantA, invoice.id, {
      actorId: adminA,
      idempotencyKey: chargeKey,
    });
    expect(c2.replayed).toBe(true);
    // Replay reenvia o webhook com o mesmo event_id (recupera queda
    // entre commit e despacho; receptor deduplica pelo event_id).
    expect(dispatchSpy).toHaveBeenCalledWith(
      tenantA,
      'invoice.charge_generated',
      expect.objectContaining({ invoiceId: invoice.id }),
      expect.objectContaining({ duplicate: false }),
    );
    dispatchSpy.mockRestore();
    expect(c2.result.message).toBe(c1.result.message);
    await finance.markPaidIdempotent(
      tenantA,
      invoice.id,
      { method: PaymentMethod.CASH },
      { actorId: adminA, idempotencyKey: randomUUID() },
    );
    const reopenKey = randomUUID();
    const r1 = await finance.reopenIdempotent(tenantA, invoice.id, {
      actorId: adminA,
      idempotencyKey: reopenKey,
    });
    const r2 = await finance.reopenIdempotent(tenantA, invoice.id, {
      actorId: adminA,
      idempotencyKey: reopenKey,
    });
    expect(r1.replayed).toBe(false);
    expect(r2.replayed).toBe(true);
    await expect(
      finance.reopenIdempotent(tenantA, invoice.id, { actorId: adminA }),
    ).rejects.toThrow(BadRequestException);
    const outbox = await prisma.withTenant(tenantA, (tx) =>
      tx.outboxEvent.findMany({
        where: {
          tenantId: tenantA,
          eventType: { in: ['invoice.charge_generated', 'invoice.reopened'] },
        },
      }),
    );
    const mine = outbox.filter(
      (e) => (e.payload as { invoiceId?: string }).invoiceId === invoice.id,
    );
    expect(mine.filter((e) => e.eventType === 'invoice.charge_generated')).toHaveLength(1);
    expect(mine.filter((e) => e.eventType === 'invoice.reopened')).toHaveLength(1);
  });

  it('billing: repetição cria um pagamento; fatura de outro tenant é 404', async () => {
    const invoice = await makeInvoice(tenantA, `BILL-${stamp}`);
    const key = randomUUID();
    const dto = { invoiceId: invoice.id, amount: 50, method: PaymentMethod.CASH };
    const first = await billing.createIdempotent(tenantA, dto, {
      actorId: adminA,
      idempotencyKey: key,
    });
    const second = await billing.createIdempotent(tenantA, dto, {
      actorId: adminA,
      idempotencyKey: key,
    });
    expect(second.replayed).toBe(true);
    expect(second.result.id).toBe(first.result.id);
    await expect(
      billing.createIdempotent(tenantB, dto, { actorId: adminB, idempotencyKey: randomUUID() }),
    ).rejects.toThrow(NotFoundException);
  });

  it('OS: repetição devolve a mesma OS sem consumir número novo', async () => {
    const key = randomUUID();
    const dto = { title: `OS idempotente ${stamp}` } as never;
    const actor = { sub: salesA, role: UserRole.SALES };
    const first = await orders.createIdempotent(tenantA, actor, dto, key);
    const second = await orders.createIdempotent(tenantA, actor, dto, key);
    expect(second.replayed).toBe(true);
    expect(second.result.id).toBe(first.result.id);
    expect(second.result.number).toBe(first.result.number);
    const count = await prisma.withTenant(tenantA, (tx) =>
      tx.serviceOrder.count({ where: { tenantId: tenantA, title: `OS idempotente ${stamp}` } }),
    );
    expect(count).toBe(1);
  });

  it('evento: repetição cria um; confirmar repetido replaya sem duplicar nota', async () => {
    const startsAt = new Date(Date.now() + 3 * 86400000);
    startsAt.setUTCHours(13, 0, 0, 0);
    const endsAt = new Date(startsAt.getTime() + 3600000);
    const key = randomUUID();
    const dto = {
      title: `Evento idempotente ${stamp}`,
      startsAt: startsAt.toISOString(),
      endsAt: endsAt.toISOString(),
      assignedToId: adminA,
    } as never;
    const first = await calendar.createIdempotent(tenantA, dto, adminA, key);
    const second = await calendar.createIdempotent(tenantA, dto, adminA, key);
    expect(second.replayed).toBe(true);
    expect(second.result.id).toBe(first.result.id);

    const requested = await prisma.withTenant(tenantA, (tx) =>
      tx.calendarEvent.create({
        data: {
          tenantId: tenantA,
          title: `Solicitação ${stamp}`,
          startsAt: new Date(startsAt.getTime() + 86400000),
          endsAt: new Date(endsAt.getTime() + 86400000),
          status: CalendarEventStatus.REQUESTED,
          retentionExpiresAt: new Date(Date.now() + 3600000),
        },
      }),
    );
    const confirmKey = randomUUID();
    const c1 = await calendar.confirmBookingRequestIdempotent(
      tenantA,
      requested.id,
      { assignedToId: adminA },
      adminA,
      new Date(),
      confirmKey,
    );
    const c2 = await calendar.confirmBookingRequestIdempotent(
      tenantA,
      requested.id,
      { assignedToId: adminA },
      adminA,
      new Date(),
      confirmKey,
    );
    expect(c1.result.status).toBe(CalendarEventStatus.CONFIRMED);
    expect(c2.replayed).toBe(true);
    expect((c2.result.notes ?? '').match(/Solicitação confirmada/g)).toHaveLength(1);
    await expect(
      calendar.confirmBookingRequestIdempotent(
        tenantA,
        requested.id,
        { assignedToId: adminA },
        adminA,
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('booking público concorrente mesma chave = um lead/evento e um Telegram', async () => {
    await prisma.withTenant(tenantA, (tx) =>
      tx.tenantConfig.upsert({
        where: { tenantId_key: { tenantId: tenantA, key: 'agendaAvailability' } },
        create: {
          tenantId: tenantA,
          key: 'agendaAvailability',
          value: { technicianIds: [adminA] } as never,
        },
        update: { value: { technicianIds: [adminA] } as never },
      }),
    );
    // +6 dias: isolado dos eventos criados no cenário anterior (+3/+4).
    const slot = new Date(Date.now() + 6 * 86400000);
    while ([0, 6].includes(slot.getUTCDay())) slot.setUTCDate(slot.getUTCDate() + 1);
    slot.setUTCHours(13, 0, 0, 0);
    const dto = {
      startsAt: slot.toISOString(),
      name: 'Maria Teste',
      whatsapp: '(31) 98888-7777',
      city: 'Conselheiro Lafaiete',
      state: 'MG',
      privacyAccepted: true,
    } as never;
    const key = randomUUID();
    const before = bookingNotifications.length;
    const results = await Promise.all(
      Array.from({ length: 10 }, () =>
        calendar.publicBookingRequestIdempotent(`idem-a-${stamp}`, dto, new Date(), key),
      ),
    );
    expect(results.filter((r) => !r.replayed)).toHaveLength(1);
    expect(bookingNotifications.length - before).toBe(1);
    const leads = await prisma.withTenant(tenantA, (tx) =>
      tx.lead.count({ where: { tenantId: tenantA, title: { contains: 'Maria Teste' } } }),
    );
    expect(leads).toBe(1);
    // Chave nova, mesmo WhatsApp: dedup de domínio devolve a pendente.
    const again = await calendar.publicBookingRequestIdempotent(
      `idem-a-${stamp}`,
      dto,
      new Date(),
      randomUUID(),
    );
    expect(again.result.deduplicated).toBe(true);
    expect(bookingNotifications.length - before).toBe(1);
  });

  it('RLS: registro de um tenant é invisível e imutável para outro e sem contexto', async () => {
    const invoice = await makeInvoice(tenantA, `RLS-${stamp}`);
    const key = randomUUID();
    await finance.registerPaymentIdempotent(
      tenantA,
      invoice.id,
      { amount: 10, method: PaymentMethod.CASH },
      { actorId: adminA, idempotencyKey: key },
    );
    const seenAsB = await prisma.withTenant(
      tenantB,
      (tx) =>
        tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM idempotency_records WHERE idempotency_key = ${key}
      `,
    );
    expect(seenAsB).toEqual([]);
    const seenNoContext = (await prisma.$queryRaw`
      SELECT id FROM idempotency_records WHERE idempotency_key = ${key}
    `) as { id: string }[];
    expect(seenNoContext).toEqual([]);
    const crossUpdate = await prisma.withTenant(
      tenantB,
      (tx) =>
        tx.$executeRaw`
        UPDATE idempotency_records SET state = 'failed' WHERE idempotency_key = ${key}
      `,
    );
    expect(crossUpdate).toBe(0);
    await expect(
      prisma.withTenant(
        tenantB,
        (tx) =>
          tx.$executeRaw`
          INSERT INTO idempotency_records (
            id, tenant_id, actor_type, actor_id, operation_id, idempotency_key,
            request_fingerprint, state, owner_token, expires_at
          ) VALUES (
            ${randomUUID()}, ${tenantA}, 'user', ${adminB}, 'x.y', ${randomUUID()},
            'fp', 'in_progress', 'tok', NOW() + INTERVAL '1 day'
          )
        `,
      ),
    ).rejects.toThrow();
  });

  it('lease: in_progress vigente = 409; lease vencido = takeover com fencing', async () => {
    const key = randomUUID();
    const payload = { probe: stamp };
    const fingerprint = fingerprintPayload({ operationId: 'test.probe', payload });
    const insert = (lease: Date) =>
      prisma.withTenant(
        tenantA,
        (tx) =>
          tx.$executeRaw`
          INSERT INTO idempotency_records (
            id, tenant_id, actor_type, actor_id, operation_id, idempotency_key,
            request_fingerprint, state, owner_token, attempt_count,
            lease_expires_at, expires_at
          ) VALUES (
            ${randomUUID()}, ${tenantA}, 'user', ${adminA}, 'test.probe', ${key},
            ${fingerprint}, 'in_progress', 'dono-antigo', 1, ${lease},
            NOW() + INTERVAL '7 days'
          )
        `,
      );
    await insert(new Date(Date.now() + 120000));
    let executions = 0;
    const run = () =>
      idempotency.execute({
        tenantId: tenantA,
        actorType: 'user',
        actorId: adminA,
        operationId: 'test.probe',
        key,
        fingerprintPayload: payload,
        execute: async () => {
          executions += 1;
          return { result: 'ok', status: 200, resourceType: 'probe', resourceId: 'p1' };
        },
        replay: async () => 'replay',
      });
    await expect(run()).rejects.toThrow(IdempotencyInProgressException);
    expect(executions).toBe(0);
    await prisma.withTenant(
      tenantA,
      (tx) =>
        tx.$executeRaw`
        UPDATE idempotency_records
        SET lease_expires_at = NOW() - INTERVAL '1 minute'
        WHERE idempotency_key = ${key}
      `,
    );
    const taken = await run();
    expect(taken.result).toBe('ok');
    expect(executions).toBe(1);
    const rows = await prisma.withTenant(
      tenantA,
      (tx) =>
        tx.$queryRaw<{ state: string; attempt_count: number; owner_token: string }[]>`
        SELECT state, attempt_count, owner_token FROM idempotency_records
        WHERE idempotency_key = ${key}
      `,
    );
    expect(rows[0].state).toBe('completed');
    expect(rows[0].attempt_count).toBe(2);
    expect(rows[0].owner_token).not.toBe('dono-antigo');
  });

  it('expiração por relógio controlado: após TTL a chave executa de novo', async () => {
    const key = randomUUID();
    let executions = 0;
    const run = (now: Date) =>
      idempotency.execute({
        tenantId: tenantA,
        actorType: 'user',
        actorId: adminA,
        operationId: 'test.ttl',
        key,
        fingerprintPayload: { probe: 'ttl' },
        now,
        execute: async () => {
          executions += 1;
          return { result: executions, status: 200 };
        },
        replay: async () => -1,
      });
    const t0 = new Date();
    expect((await run(t0)).result).toBe(1);
    expect((await run(new Date(t0.getTime() + 3600000))).replayed).toBe(true);
    const afterTtl = await run(new Date(t0.getTime() + 8 * 86400000));
    expect(afterTtl.replayed).toBe(false);
    expect(afterTtl.result).toBe(2);
    // Após o TTL, payload diferente também executa (sem 422 eterno).
    const divergent = await idempotency.execute({
      tenantId: tenantA,
      actorType: 'user',
      actorId: adminA,
      operationId: 'test.ttl',
      key,
      fingerprintPayload: { probe: 'outro-payload' },
      now: new Date(t0.getTime() + 16 * 86400000),
      execute: async () => ({ result: 3, status: 200 }),
      replay: async () => -1,
    });
    expect(divergent.replayed).toBe(false);
    expect(divergent.result).toBe(3);
  });
});
