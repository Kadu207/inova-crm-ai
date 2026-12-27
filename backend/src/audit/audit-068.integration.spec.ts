import {
  CanActivate,
  Controller,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  Module,
  Post,
} from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { AuditModule } from './audit.module';
import { AuditService } from './audit.service';
import { TenancyModule } from '../tenancy/tenancy.module';
import { PrismaModule } from '../prisma/prisma.module';
import { PrismaService } from '../prisma/prisma.service';
import { Roles } from '../common/constants';
import { UserRole } from '../generated/prisma/client';
import { runWithTenant } from '../tenancy/tenant-context';
import { FinanceService } from '../finance/finance.service';
import { FieldRouteRemindersService } from '../calendar/field-route-reminders.service';
import { FieldReminderTelegramNotifier } from '../calendar/field-reminder-telegram-notifier';

/**
 * Spec 068 — provas em Postgres real (RLS forçada, papel restrito):
 * escrita de token de serviço entra na auditoria e conta; técnicos do
 * slatec vêm do banco (ativos de campo, sem vazar tenant); financeiro
 * vazio é ausência de invoice, com isolamento entre tenants.
 * Rodar com RUN_AUDIT_068_INTEGRATION=1 e DATABASE_URL do papel restrito.
 */
const run = process.env.RUN_AUDIT_068_INTEGRATION === '1';
const d = run ? describe : describe.skip;

let actorSub = 'n8n-service';
let tenantId = '';
let adminId = '';
let techId = '';

@Injectable()
class StubAuthGuard implements CanActivate {
  canActivate(ctx: ExecutionContext): boolean {
    const req = ctx.switchToHttp().getRequest<{ user?: unknown }>();
    req.user = { sub: actorSub, tenantId, role: UserRole.SALES };
    return true;
  }
}

@Controller('leads')
class DummyController {
  @Post()
  @Roles(UserRole.SALES)
  create() {
    return { id: 'lead-068' };
  }
}

@Module({
  controllers: [DummyController],
  providers: [{ provide: APP_GUARD, useClass: StubAuthGuard }],
})
class DummyModule {}

d('spec 068 em Postgres real', () => {
  let nest: Awaited<ReturnType<typeof build>>['nest'];
  let moduleRef: Awaited<ReturnType<typeof build>>['moduleRef'];

  async function build() {
    const ref = await Test.createTestingModule({
      imports: [PrismaModule, DummyModule, TenancyModule, AuditModule],
    }).compile();
    const app = ref.createNestApplication();
    app.setGlobalPrefix('api/v1');
    await app.init();
    await app.listen(0);
    return { nest: app, moduleRef: ref };
  }

  beforeAll(async () => {
    ({ nest, moduleRef } = await build());
    const prisma = moduleRef.get(PrismaService);
    const stamp = Date.now();
    const tenant = await prisma.tenant.create({
      data: { name: 'Inova 068', slug: `inova-068-${stamp}` },
    });
    tenantId = tenant.id;
    adminId = `admin-068-${stamp}`;
    techId = `tech-068-${stamp}`;
    await prisma.withTenant(tenantId, async (tx) => {
      await tx.user.create({
        data: {
          id: adminId,
          tenantId,
          email: `admin-${stamp}@x`,
          passwordHash: 'x',
          name: 'Carlos Eduardo',
          role: UserRole.ADMIN,
        },
      });
      await tx.user.create({
        data: {
          id: techId,
          tenantId,
          email: `tech-${stamp}@x`,
          passwordHash: 'x',
          name: 'Nicolas Henrique',
          role: UserRole.SUPPORT,
        },
      });
      await tx.user.create({
        data: {
          id: `sales-068-${stamp}`,
          tenantId,
          email: `sales-${stamp}@x`,
          passwordHash: 'x',
          name: 'Comercial',
          role: UserRole.SALES,
        },
      });
      await tx.user.create({
        data: {
          id: `inactive-068-${stamp}`,
          tenantId,
          email: `inactive-${stamp}@x`,
          passwordHash: 'x',
          name: 'Inativo',
          role: UserRole.SUPPORT,
          isActive: false,
        },
      });
    });
  });

  afterAll(async () => {
    await nest.close();
  });

  it('escrita do token n8n persiste na auditoria e conta como operação CRM', async () => {
    actorSub = 'n8n-service';
    const addr = nest.getHttpServer().address() as { port: number };
    const res = await fetch(`http://127.0.0.1:${addr.port}/api/v1/leads`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'lead inbound' }),
    });
    expect(res.status).toBe(201);
    const audit = moduleRef.get(AuditService);
    const summary = await runWithTenant(tenantId, () => audit.summary(tenantId));
    expect(summary.bySource.crm).toBe(1);
    const list = await runWithTenant(tenantId, () => audit.list(tenantId, { source: 'crm' }));
    expect(list.meta.total).toBe(1);
    expect(list.data[0].user).toBeNull();
    expect(list.data[0].metadata).toMatchObject({
      actorId: 'n8n-service',
      actorKind: 'service',
      source: 'crm',
    });
  });

  it('técnicos do slatec: ADMIN + SUPPORT ativos do tenant; técnico negado', async () => {
    const prisma = moduleRef.get(PrismaService);
    const service = new FieldRouteRemindersService(
      prisma,
      new FieldReminderTelegramNotifier({ get: () => undefined } as never),
    );
    const rows = await service.listFieldTechnicians(tenantId, {
      sub: adminId,
      role: UserRole.ADMIN,
    } as never);
    expect(rows.map((r) => r.name)).toEqual(['Carlos Eduardo', 'Nicolas Henrique']);
    await expect(
      service.listFieldTechnicians(tenantId, { sub: techId, role: UserRole.SUPPORT } as never),
    ).rejects.toThrow(ForbiddenException);
  });

  it('financeiro: sem invoice = vazio; com invoice lista; outro tenant não vaza', async () => {
    const prisma = moduleRef.get(PrismaService);
    const finance = new FinanceService(prisma, { publish: async () => undefined } as never);
    expect(await runWithTenant(tenantId, () => finance.findAll(tenantId))).toEqual([]);
    await prisma.withTenant(tenantId, (tx) =>
      tx.invoice.create({
        data: { tenantId, number: 'OS-068', clientName: 'Cliente', amount: 100 },
      }),
    );
    const rows = await runWithTenant(tenantId, () => finance.findAll(tenantId));
    expect(rows).toHaveLength(1);
    const other = await prisma.tenant.create({
      data: { name: 'Outra 068', slug: `outra-068-${Date.now()}` },
    });
    expect(await runWithTenant(other.id, () => finance.findAll(other.id))).toEqual([]);
    const audit = moduleRef.get(AuditService);
    const otherSummary = await runWithTenant(other.id, () => audit.summary(other.id));
    expect(otherSummary.total).toBe(0);
  });
});
