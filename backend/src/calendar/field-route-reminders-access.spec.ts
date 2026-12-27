import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { UserRole } from '../generated/prisma/client';
import { RolesGuard } from '../auth/roles.guard';
import { FieldRouteRemindersController } from './field-route-reminders.controller';

/**
 * Spec 044 — primeira barreira (guard de papéis) nas rotas de rota e
 * lembretes. A regra fina está em field-route-reminders.service.spec;
 * aqui prova-se o acesso negado direto na API, sem passar pela tela.
 */
function contextFor(handler: unknown, role: UserRole): ExecutionContext {
  return {
    getHandler: () => handler,
    getClass: () => class {},
    switchToHttp: () => ({ getRequest: () => ({ user: { role } }) }),
  } as unknown as ExecutionContext;
}

describe('acesso negado em rota/lembretes (spec 044)', () => {
  const guard = new RolesGuard(new Reflector());
  const proto = FieldRouteRemindersController.prototype;

  it.each([
    ['rota do dia', proto.getDayRoute],
    ['configs de lembrete', proto.listConfigs],
    ['configurar lembrete', proto.upsertConfig],
    ['entregas de lembrete', proto.listDeliveries],
  ])('SALES e VIEWER negados em %s', (_name, handler) => {
    for (const role of [UserRole.SALES, UserRole.VIEWER]) {
      expect(() => guard.canActivate(contextFor(handler, role))).toThrow(ForbiddenException);
    }
  });

  it('técnico vê rota/config/entregas, mas não configura lembrete', () => {
    for (const handler of [proto.getDayRoute, proto.listConfigs, proto.listDeliveries]) {
      expect(guard.canActivate(contextFor(handler, UserRole.SUPPORT))).toBe(true);
    }
    expect(() => guard.canActivate(contextFor(proto.upsertConfig, UserRole.SUPPORT))).toThrow(
      ForbiddenException,
    );
  });

  it('gestor/admin acessam tudo, inclusive configurar', () => {
    for (const role of [UserRole.ADMIN, UserRole.MANAGER, UserRole.SUPER_ADMIN]) {
      for (const handler of [
        proto.getDayRoute,
        proto.listConfigs,
        proto.upsertConfig,
        proto.listDeliveries,
      ]) {
        expect(guard.canActivate(contextFor(handler, role))).toBe(true);
      }
    }
  });
});

describe('técnicos do slatec (spec 068)', () => {
  const guard = new RolesGuard(new Reflector());
  const handler = FieldRouteRemindersController.prototype.listTechnicians;

  it.each([UserRole.SUPPORT, UserRole.SALES, UserRole.VIEWER])(
    '%s negado direto na API (403), inclusive técnico do slatec',
    (role) => {
      expect(() => guard.canActivate(contextFor(handler, role))).toThrow(ForbiddenException);
    },
  );

  it.each([UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MANAGER])(
    'gestor %s acessa a lista de técnicos',
    (role) => {
      expect(guard.canActivate(contextFor(handler, role))).toBe(true);
    },
  );
});
