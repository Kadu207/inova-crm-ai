import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { UserRole } from '../generated/prisma/client';
import { RolesGuard } from './roles.guard';
import { IS_PUBLIC_KEY, PLATFORM_API_KEY } from '../common/constants';
import { AuthController } from './auth.controller';
import { AddressLookupController } from '../address-lookup/address-lookup.controller';
import { AiAgentsController } from '../ai-agents/ai-agents.controller';
import { AiToolbeltController } from '../ai-toolbelt/ai-toolbelt.controller';
import { AuditController } from '../audit/audit.controller';
import { BillingController } from '../billing/billing.controller';
import { BlueprintController } from '../blueprint/blueprint.controller';
import { BulkController } from '../bulk/bulk.controller';
import { CalendarController } from '../calendar/calendar.controller';
import { FieldExecutionController } from '../calendar/field-execution.controller';
import { FieldRouteRemindersController } from '../calendar/field-route-reminders.controller';
import { CompaniesController } from '../companies/companies.controller';
import { ConfigController } from '../config/config.controller';
import { ContactsController } from '../contacts/contacts.controller';
import { ContractsController } from '../contracts/contracts.controller';
import { ConversationsController } from '../conversations/conversations.controller';
import { CoqlController } from '../coql/coql.controller';
import { CustomFieldsController } from '../custom-fields/custom-fields.controller';
import { DashboardController } from '../dashboard/dashboard.controller';
import { FinanceController } from '../finance/finance.controller';
import { IdentityController } from '../identity/identity.controller';
import { LeadsController } from '../leads/leads.controller';
import { OpportunitiesController } from '../opportunities/opportunities.controller';
import { PipelineController } from '../pipeline/pipeline.controller';
import { ProductsController } from '../products/products.controller';
import { ProposalsController } from '../proposals/proposals.controller';
import { ReportsController } from '../reports/reports.controller';
import { SaasController } from '../saas/saas.controller';
import { ServiceOrdersController } from '../service-orders/service-orders.controller';
import { ServicesController } from '../services/services.controller';
import { SlaController } from '../sla/sla.controller';
import { TasksController } from '../tasks/tasks.controller';
import { WebhookSubscriptionsController } from '../webhook-subscriptions/webhook-subscriptions.controller';

/**
 * Spec 048 — SUPPORT (técnico/Nicolas): app do técnico, agenda em leitura,
 * OS visualizar/concluir (só a dele) e tarefas só visualizar (só as dele).
 * Varre TODOS os handlers dos controllers de negócio: qualquer rota nova
 * que libere SUPPORT fora da allowlist quebra este teste.
 */
const guard = new RolesGuard(new Reflector());

function contextFor(cls: unknown, handler: unknown, role: UserRole): ExecutionContext {
  return {
    getHandler: () => handler,
    getClass: () => cls,
    switchToHttp: () => ({ getRequest: () => ({ user: { role } }) }),
  } as unknown as ExecutionContext;
}

function handlersOf(cls: { prototype: object }): [string, unknown][] {
  return Object.getOwnPropertyNames(cls.prototype)
    .filter((name) => name !== 'constructor')
    .map((name) => [name, (cls.prototype as Record<string, unknown>)[name]] as [string, unknown])
    .filter(([, fn]) => typeof fn === 'function');
}

// Únicos handlers que SUPPORT pode chamar (além de rotas @Public).
const SUPPORT_ALLOWED = new Set([
  'AuthController.logout',
  'AuthController.changePassword',
  'AuthController.me',
  'CalendarController.list',
  'CalendarController.technicians',
  'FieldExecutionController.list',
  'FieldExecutionController.get',
  'FieldExecutionController.transition',
  'FieldExecutionController.markChecklistItem',
  'FieldExecutionController.addPhoto',
  'FieldExecutionController.setSignature',
  'FieldRouteRemindersController.getDayRoute',
  'FieldRouteRemindersController.listConfigs',
  'FieldRouteRemindersController.listDeliveries',
  'ServiceOrdersController.findAll',
  'ServiceOrdersController.findOne',
  'ServiceOrdersController.pdf',
  'ServiceOrdersController.uploadPhoto',
  'ServiceOrdersController.photo',
  'ServiceOrdersController.updateExecution',
  'ServiceOrdersController.addEntry',
  'TasksController.findAll',
  'TasksController.findOne',
]);

const CONTROLLERS = [
  AddressLookupController,
  AiAgentsController,
  AiToolbeltController,
  AuditController,
  AuthController,
  BillingController,
  BlueprintController,
  BulkController,
  CalendarController,
  FieldExecutionController,
  FieldRouteRemindersController,
  CompaniesController,
  ConfigController,
  ContactsController,
  ContractsController,
  ConversationsController,
  CoqlController,
  CustomFieldsController,
  DashboardController,
  FinanceController,
  IdentityController,
  LeadsController,
  OpportunitiesController,
  PipelineController,
  ProductsController,
  ProposalsController,
  ReportsController,
  SaasController,
  ServiceOrdersController,
  ServicesController,
  SlaController,
  TasksController,
  WebhookSubscriptionsController,
];

describe('SUPPORT restrito: app, agenda, OS e tarefas (spec 048)', () => {
  for (const cls of CONTROLLERS) {
    for (const [name, handler] of handlersOf(cls)) {
      const key = `${cls.name}.${name}`;
      if (Reflect.getMetadata(IS_PUBLIC_KEY, handler as object)) continue;
      // @PlatformApi: JwtAuthGuard exige API_TOKEN; JWT de SUPPORT é barrado lá.
      if (Reflect.getMetadata(PLATFORM_API_KEY, handler as object)) continue;
      if (SUPPORT_ALLOWED.has(key)) {
        it(`permite SUPPORT em ${key}`, () => {
          expect(guard.canActivate(contextFor(cls, handler, UserRole.SUPPORT))).toBe(true);
        });
      } else {
        it(`nega SUPPORT em ${key} direto na API`, () => {
          expect(() => guard.canActivate(contextFor(cls, handler, UserRole.SUPPORT))).toThrow(
            ForbiddenException,
          );
        });
      }
    }
  }

  it('agenda em leitura: SUPPORT não cria/edita/exporta', () => {
    for (const handler of [
      CalendarController.prototype.create,
      CalendarController.prototype.update,
      CalendarController.prototype.confirmBookingRequest,
      CalendarController.prototype.rejectBookingRequest,
      CalendarController.prototype.remove,
      CalendarController.prototype.exportCsv,
    ]) {
      expect(() =>
        guard.canActivate(contextFor(CalendarController, handler, UserRole.SUPPORT)),
      ).toThrow(ForbiddenException);
    }
  });
});
