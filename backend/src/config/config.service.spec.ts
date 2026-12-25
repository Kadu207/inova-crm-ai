import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { UserRole } from '../generated/prisma/client';
import { RolesGuard } from '../auth/roles.guard';
import { ConfigController } from './config.controller';
import { TenantConfigService } from './config.service';

/** Spec 049 — /config mascarado, só ADMIN, segredo distinto por webhook. */

type Row = { id: string; tenantId: string; key: string; value: unknown };

function setup(seed: Row[] = []) {
  const rows = [...seed];
  const prisma = {
    tenantConfig: {
      findMany: jest.fn(async ({ where }: { where: { tenantId: string } }) =>
        rows.filter((r) => r.tenantId === where.tenantId),
      ),
      findUnique: jest.fn(
        async ({ where }: { where: { tenantId_key: { tenantId: string; key: string } } }) =>
          rows.find(
            (r) => r.tenantId === where.tenantId_key.tenantId && r.key === where.tenantId_key.key,
          ) ?? null,
      ),
      upsert: jest.fn(
        async ({
          where,
          create,
          update,
        }: {
          where: { tenantId_key: { tenantId: string; key: string } };
          create: Omit<Row, 'id'>;
          update: { value: unknown };
        }) => {
          const existing = rows.find(
            (r) => r.tenantId === where.tenantId_key.tenantId && r.key === where.tenantId_key.key,
          );
          if (existing) {
            existing.value = update.value;
            return existing;
          }
          const row = { id: `cfg-${rows.length + 1}`, ...create };
          rows.push(row);
          return row;
        },
      ),
    },
  };
  return { service: new TenantConfigService(prisma as never), rows };
}

describe('TenantConfigService — máscara na borda da API (spec 049)', () => {
  it('findAllMasked mascara segredo e mantém chave comum em claro', async () => {
    const { service } = setup([
      { id: '1', tenantId: 't1', key: 'chatwootWebhookSecret', value: 'segredo-chatwoot' },
      { id: '2', tenantId: 't1', key: 'n8nWebhookSecret', value: { secret: 'segredo-n8n' } },
      { id: '3', tenantId: 't1', key: 'bookingMode', value: 'DIRECT' },
      { id: '4', tenantId: 't1', key: 'smtp', value: { host: 'mail.exemplo.com', password: 'x' } },
    ]);
    const all = await service.findAllMasked('t1');
    const json = JSON.stringify(all);
    expect(json).not.toContain('segredo-chatwoot');
    expect(json).not.toContain('segredo-n8n');
    expect(all.find((r) => r.key === 'chatwootWebhookSecret')?.value).toBe('********');
    expect(all.find((r) => r.key === 'n8nWebhookSecret')?.value).toEqual({ secret: '********' });
    expect(all.find((r) => r.key === 'bookingMode')?.value).toBe('DIRECT');
    expect(all.find((r) => r.key === 'smtp')?.value).toEqual({
      host: 'mail.exemplo.com',
      password: '********',
    });
  });

  it('getMasked mascara; get interno continua cru (assinatura do webhook)', async () => {
    const { service } = setup([
      { id: '1', tenantId: 't1', key: 'chatwootWebhookSecret', value: 'segredo-real' },
    ]);
    expect((await service.getMasked('t1', 'chatwootWebhookSecret'))?.value).toBe('********');
    expect((await service.get('t1', 'chatwootWebhookSecret'))?.value).toBe('segredo-real');
  });

  it('set devolve mascarado e recusa gravar a própria máscara', async () => {
    const { service, rows } = setup();
    const saved = await service.set('t1', { key: 'n8nWebhookSecret', value: 'novo-segredo' });
    expect(saved.value).toBe('********');
    expect(rows[0].value).toBe('novo-segredo');
    await expect(service.set('t1', { key: 'n8nWebhookSecret', value: '********' })).rejects.toThrow(
      BadRequestException,
    );
    expect(rows[0].value).toBe('novo-segredo');
  });

  it('segredo distinto: chatwoot e n8n não podem ter o mesmo valor', async () => {
    const { service } = setup([
      { id: '1', tenantId: 't1', key: 'chatwootWebhookSecret', value: 'mesmo-segredo' },
    ]);
    await expect(
      service.set('t1', { key: 'n8nWebhookSecret', value: 'mesmo-segredo' }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      service.set('t1', { key: 'n8nWebhookSecret', value: { secret: 'mesmo-segredo' } }),
    ).rejects.toThrow(BadRequestException);
    const ok = await service.set('t1', { key: 'n8nWebhookSecret', value: 'outro-segredo' });
    expect(ok.value).toBe('********');
  });
});

describe('ConfigController — só ADMIN (spec 049)', () => {
  const guard = new RolesGuard(new Reflector());
  const ctx = (handler: unknown, role: UserRole) =>
    ({
      getHandler: () => handler,
      getClass: () => ConfigController,
      switchToHttp: () => ({ getRequest: () => ({ user: { role } }) }),
    }) as never;

  it.each(['findAll', 'get', 'set'] as const)('%s: ADMIN passa, resto 403', (name) => {
    const handler = ConfigController.prototype[name];
    expect(guard.canActivate(ctx(handler, UserRole.ADMIN))).toBe(true);
    for (const role of [UserRole.MANAGER, UserRole.SUPPORT, UserRole.SALES, UserRole.VIEWER]) {
      expect(() => guard.canActivate(ctx(handler, role))).toThrow(ForbiddenException);
    }
  });
});
