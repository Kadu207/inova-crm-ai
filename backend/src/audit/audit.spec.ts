import { ForbiddenException, HttpException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { lastValueFrom, of, throwError } from 'rxjs';
import { AuditAction, UserRole } from '../generated/prisma/client';
import { ROLES_KEY } from '../common/constants';
import { RolesGuard } from '../auth/roles.guard';
import { AuditController } from './audit.controller';
import { AuditService } from './audit.service';
import { OperationAuditInterceptor } from './operation-audit.interceptor';

/**
 * Spec 051 — auditoria completa CRM + slatec, só ADMIN/MANAGER (backend).
 */

function guardContext(role: UserRole | undefined) {
  return {
    getHandler: () => AuditController.prototype.list,
    getClass: () => AuditController,
    switchToHttp: () => ({ getRequest: () => ({ user: role ? { role } : undefined }) }),
  } as never;
}

describe('AuditController roles (spec 051)', () => {
  const guard = new RolesGuard(new Reflector());

  it('declara só ADMIN/MANAGER', () => {
    const roles =
      Reflect.getMetadata(ROLES_KEY, AuditController.prototype.list) ??
      Reflect.getMetadata(ROLES_KEY, AuditController);
    expect(roles).toEqual([UserRole.ADMIN, UserRole.MANAGER]);
    const summaryRoles =
      Reflect.getMetadata(ROLES_KEY, AuditController.prototype.summary) ??
      Reflect.getMetadata(ROLES_KEY, AuditController);
    expect(summaryRoles).toEqual([UserRole.ADMIN, UserRole.MANAGER]);
  });

  it.each([UserRole.ADMIN, UserRole.MANAGER])('permite %s', (role) => {
    expect(guard.canActivate(guardContext(role))).toBe(true);
  });

  it.each([UserRole.SALES, UserRole.SUPPORT, UserRole.VIEWER])(
    'nega %s direto na API (403), inclusive técnico do slatec',
    (role) => {
      expect(() => guard.canActivate(guardContext(role))).toThrow(ForbiddenException);
    },
  );

  it('nega sem usuário', () => {
    expect(() => guard.canActivate(guardContext(undefined))).toThrow(ForbiddenException);
  });
});

describe('AuditService.list (spec 051)', () => {
  function makeService() {
    const prisma = {
      auditLog: {
        findMany: jest.fn(async (..._args: unknown[]) => [{ id: 'a1' }]),
        count: jest.fn(async (..._args: unknown[]) => 1),
        create: jest.fn(async (...args: unknown[]) => (args[0] as { data: unknown }).data),
        groupBy: jest.fn(async (..._args: unknown[]) => [
          { action: 'CREATE', _count: { _all: 3 } },
        ]),
      },
    };
    return { prisma, service: new AuditService(prisma as never) };
  }

  it('filtra por tenant, origem slatec, ação, período e busca; pagina e inclui ator', async () => {
    const { prisma, service } = makeService();
    const from = new Date('2026-12-01T00:00:00Z');
    const to = new Date('2026-12-25T00:00:00Z');
    const result = await service.list('tenant-1', {
      page: 2,
      pageSize: 20,
      action: AuditAction.UPDATE,
      source: 'slatec',
      search: 'nicolas',
      from,
      to,
    });
    expect(result.meta).toEqual({ page: 2, pageSize: 20, total: 1 });
    const args = prisma.auditLog.findMany.mock.calls[0][0] as Record<string, unknown>;
    expect(args.skip).toBe(20);
    expect(args.take).toBe(20);
    expect(args.include).toEqual({
      user: { select: { id: true, name: true, email: true, role: true } },
    });
    const where = args.where as Record<string, unknown>;
    expect(where.tenantId).toBe('tenant-1');
    expect(where.action).toBe('UPDATE');
    expect(where.metadata).toEqual({ path: ['source'], equals: 'slatec' });
    expect(where.createdAt).toEqual({ gte: from, lte: to });
    expect(JSON.stringify(where.OR)).toContain('nicolas');
    expect(prisma.auditLog.count).toHaveBeenCalledWith({ where });
  });

  it('clampa pageSize e page', async () => {
    const { prisma, service } = makeService();
    await service.list('t', { page: 0, pageSize: 5000 });
    const args = prisma.auditLog.findMany.mock.calls[0][0] as Record<string, unknown>;
    expect(args.skip).toBe(0);
    expect(args.take).toBe(100);
  });

  it('summary conta total, 24h, origens e ações só do tenant', async () => {
    const { prisma, service } = makeService();
    prisma.auditLog.count
      .mockResolvedValueOnce(10)
      .mockResolvedValueOnce(4)
      .mockResolvedValueOnce(7)
      .mockResolvedValueOnce(3);
    const summary = await service.summary('tenant-1');
    expect(summary).toEqual({
      total: 10,
      last24h: 4,
      bySource: { crm: 7, slatec: 3 },
      byAction: [{ action: 'CREATE', count: 3 }],
    });
    for (const call of prisma.auditLog.count.mock.calls) {
      expect((call[0] as { where: { tenantId: string } }).where.tenantId).toBe('tenant-1');
    }
  });

  it('log remove segredos da metadata', async () => {
    const { prisma, service } = makeService();
    await service.log({
      tenantId: 't',
      userId: 'u',
      action: AuditAction.UPDATE,
      entityType: 'users',
      metadata: { password: 'x', nested: { token: 'y', ok: 1 }, name: 'Ana' },
    });
    const data = (prisma.auditLog.create.mock.calls[0][0] as { data: { metadata: unknown } }).data;
    expect(JSON.stringify(data.metadata)).not.toContain('"x"');
    expect(JSON.stringify(data.metadata)).not.toContain('"y"');
    expect(data.metadata).toEqual({ nested: { ok: 1 }, name: 'Ana' });
  });

  it('ator de serviço sem linha em users grava com userId nulo e actorId (spec 068)', async () => {
    const { prisma, service } = makeService();
    const fk = Object.assign(new Error('Foreign key constraint violated'), { code: 'P2003' });
    prisma.auditLog.create.mockRejectedValueOnce(fk);
    await service.log({
      tenantId: 't',
      userId: 'n8n-service',
      action: AuditAction.CREATE,
      entityType: 'leads',
      entityId: 'lead-1',
      metadata: { kind: 'operation', source: 'crm', method: 'POST', outcome: 'success' },
    });
    expect(prisma.auditLog.create).toHaveBeenCalledTimes(2);
    const retry = (
      prisma.auditLog.create.mock.calls[1][0] as {
        data: { userId?: string; metadata: Record<string, unknown> };
      }
    ).data;
    expect(retry.userId).toBeUndefined();
    expect(retry.metadata).toMatchObject({
      kind: 'operation',
      source: 'crm',
      actorId: 'n8n-service',
      actorKind: 'service',
    });
  });

  it('falha que não é FK propaga sem segunda gravação (spec 068)', async () => {
    const { prisma, service } = makeService();
    prisma.auditLog.create.mockRejectedValue(new Error('db down'));
    await expect(
      service.log({ tenantId: 't', userId: 'u', action: AuditAction.CREATE, entityType: 'leads' }),
    ).rejects.toThrow('db down');
    expect(prisma.auditLog.create).toHaveBeenCalledTimes(1);
  });
});

describe('OperationAuditInterceptor (spec 051)', () => {
  function setup(req: Record<string, unknown>, handler: () => unknown) {
    const audit = { log: jest.fn(async (..._args: unknown[]) => ({})) };
    const interceptor = new OperationAuditInterceptor(audit as never);
    const context = {
      switchToHttp: () => ({
        getRequest: () => req,
        getResponse: () => ({ statusCode: 201 }),
      }),
    } as never;
    const next = { handle: () => handler() } as never;
    return { audit, run: () => lastValueFrom(interceptor.intercept(context, next)) };
  }

  const baseReq = {
    method: 'POST',
    originalUrl: '/api/v1/leads',
    params: {},
    ip: '10.0.0.1',
    headers: { origin: 'https://crm.inovatitech.com.br' },
    tenantId: 'tenant-1',
    user: { sub: 'user-1', tenantId: 'tenant-1', role: UserRole.SALES },
    body: { password: 'segredo' },
  };

  it('grava escrita do CRM com ator, entidade, id da resposta e sem corpo/segredo', async () => {
    const { audit, run } = setup({ ...baseReq }, () => of({ id: 'lead-9' }));
    await expect(run()).resolves.toEqual({ id: 'lead-9' });
    expect(audit.log).toHaveBeenCalledTimes(1);
    const entry = audit.log.mock.calls[0][0] as Record<string, unknown>;
    expect(entry).toMatchObject({
      tenantId: 'tenant-1',
      userId: 'user-1',
      action: AuditAction.CREATE,
      entityType: 'leads',
      entityId: 'lead-9',
      ipAddress: '10.0.0.1',
    });
    expect(entry.metadata).toMatchObject({
      kind: 'operation',
      source: 'crm',
      method: 'POST',
      path: '/api/v1/leads',
      status: 201,
      outcome: 'success',
      role: 'SALES',
    });
    expect(JSON.stringify(entry)).not.toContain('segredo');
  });

  it('marca slatec pela origem e pela rota de campo do técnico', async () => {
    const byOrigin = setup(
      {
        ...baseReq,
        method: 'PATCH',
        originalUrl: '/api/v1/tasks/task-1',
        params: { id: 'task-1' },
        headers: { origin: 'https://slatec.inovatitech.com.br' },
        user: { sub: 'tech-1', tenantId: 'tenant-1', role: UserRole.SUPPORT },
      },
      () => of({ id: 'task-1' }),
    );
    await byOrigin.run();
    expect(byOrigin.audit.log.mock.calls[0][0]).toMatchObject({
      action: AuditAction.UPDATE,
      entityType: 'tasks',
      entityId: 'task-1',
      metadata: { source: 'slatec' },
    });

    const byFieldRoute = setup(
      {
        ...baseReq,
        originalUrl: '/api/v1/calendar/events/ev-1/field/transition',
        params: { id: 'ev-1' },
        headers: {},
        user: { sub: 'tech-1', tenantId: 'tenant-1', role: UserRole.SUPPORT },
      },
      () => of({ ok: true }),
    );
    await byFieldRoute.run();
    expect(byFieldRoute.audit.log.mock.calls[0][0]).toMatchObject({
      entityType: 'calendar',
      entityId: 'ev-1',
      metadata: { source: 'slatec' },
    });
  });

  it('DELETE vira DELETE e rota de exportação vira EXPORT', async () => {
    const del = setup(
      {
        ...baseReq,
        method: 'DELETE',
        originalUrl: '/api/v1/leads/lead-1',
        params: { id: 'lead-1' },
      },
      () => of(undefined),
    );
    await del.run();
    expect(del.audit.log.mock.calls[0][0]).toMatchObject({ action: AuditAction.DELETE });

    const exp = setup({ ...baseReq, originalUrl: '/api/v1/calendar/export' }, () => of('csv'));
    await exp.run();
    expect(exp.audit.log.mock.calls[0][0]).toMatchObject({ action: AuditAction.EXPORT });
  });

  it('ignora GET, refresh de sessão e requisição sem usuário/tenant', async () => {
    for (const req of [
      { ...baseReq, method: 'GET' },
      { ...baseReq, originalUrl: '/api/v1/auth/refresh' },
      { ...baseReq, user: undefined },
      { ...baseReq, tenantId: undefined, user: { sub: 'u', role: UserRole.ADMIN } },
    ]) {
      const { audit, run } = setup(req as Record<string, unknown>, () => of({ ok: true }));
      await run();
      expect(audit.log).not.toHaveBeenCalled();
    }
  });

  it('registra erro e relança a exceção original', async () => {
    const err = new HttpException('negado', 403);
    const { audit, run } = setup({ ...baseReq }, () => throwError(() => err));
    await expect(run()).rejects.toBe(err);
    expect(audit.log.mock.calls[0][0]).toMatchObject({
      metadata: { outcome: 'error', status: 403 },
    });
  });

  it('falha ao gravar auditoria não quebra a operação', async () => {
    const { audit, run } = setup({ ...baseReq }, () => of({ id: 'lead-1' }));
    audit.log.mockRejectedValue(new Error('db down'));
    await expect(run()).resolves.toEqual({ id: 'lead-1' });
  });
});
