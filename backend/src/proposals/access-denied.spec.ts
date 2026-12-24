import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { UserRole } from '../generated/prisma/client';
import { RolesGuard } from '../auth/roles.guard';
import { ProposalsController } from './proposals.controller';
import { ServiceOrdersController } from '../service-orders/service-orders.controller';
import { AddressLookupController } from '../address-lookup/address-lookup.controller';

function contextFor(handler: unknown, role: UserRole): ExecutionContext {
  return {
    getHandler: () => handler,
    getClass: () => class {},
    switchToHttp: () => ({ getRequest: () => ({ user: { role } }) }),
  } as unknown as ExecutionContext;
}

/**
 * Acesso negado direto na API (guard), sem depender de frontend:
 * hierarquia diretor/gestor/comercial/técnico de docs/spec-propostas-os.md.
 */
describe('propostas/OS — acesso negado no guard da API', () => {
  const guard = new RolesGuard(new Reflector());

  it.each([
    ['criar proposta', ProposalsController.prototype.create],
    ['editar proposta', ProposalsController.prototype.update],
    ['enviar proposta', ProposalsController.prototype.send],
    ['converter em OS', ProposalsController.prototype.convertToServiceOrder],
    ['criar OS', ServiceOrdersController.prototype.create],
    ['editar OS comercial', ServiceOrdersController.prototype.update],
    ['enviar aceite da OS', ServiceOrdersController.prototype.sendAcceptance],
    ['buscar CEP', AddressLookupController.prototype.lookupCep],
  ])('técnico (SUPPORT) é barrado em %s', (_name, handler) => {
    expect(() => guard.canActivate(contextFor(handler, UserRole.SUPPORT))).toThrow(
      ForbiddenException,
    );
  });

  it.each([
    ['aprovar proposta', ProposalsController.prototype.approve],
    ['devolver proposta', ProposalsController.prototype.returnToDraft],
  ])('gestor e comercial são barrados em %s (só diretor)', (_name, handler) => {
    expect(() => guard.canActivate(contextFor(handler, UserRole.MANAGER))).toThrow(
      ForbiddenException,
    );
    expect(() => guard.canActivate(contextFor(handler, UserRole.SALES))).toThrow(
      ForbiddenException,
    );
    expect(guard.canActivate(contextFor(handler, UserRole.ADMIN))).toBe(true);
  });

  it.each([
    ['criar proposta', ProposalsController.prototype.create],
    ['buscar CEP', AddressLookupController.prototype.lookupCep],
    ['executar OS', ServiceOrdersController.prototype.updateExecution],
    ['registrar atendimento', ServiceOrdersController.prototype.addEntry],
  ])('leitura (VIEWER) é barrada em %s', (_name, handler) => {
    expect(() => guard.canActivate(contextFor(handler, UserRole.VIEWER))).toThrow(
      ForbiddenException,
    );
  });

  it.each([
    ['executar OS', ServiceOrdersController.prototype.updateExecution],
    ['registrar atendimento', ServiceOrdersController.prototype.addEntry],
  ])('técnico pode %s', (_name, handler) => {
    expect(guard.canActivate(contextFor(handler, UserRole.SUPPORT))).toBe(true);
  });
});
