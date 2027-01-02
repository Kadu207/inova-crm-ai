import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Reflector } from '@nestjs/core';
import { UserRole } from '../generated/prisma/client';
import { RolesGuard } from './roles.guard';
import { IS_PUBLIC_KEY, PLATFORM_API_KEY } from '../common/constants';
import { AuthController } from './auth.controller';
import { AddressLookupController } from '../address-lookup/address-lookup.controller';
import { AiAgentsController } from '../ai-agents/ai-agents.controller';
import { AiMemoryController } from '../ai-memory/ai-memory.controller';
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
import { HealthController } from '../health/health.controller';
import { LgpdController } from '../lgpd/lgpd.controller';
import { IdempotencyController } from '../platform/idempotency.controller';
import { WebhooksController } from '../webhooks/webhooks.controller';
import { FinanceController } from '../finance/finance.controller';
import { FinanceAccountsController } from '../finance-management/finance-accounts.controller';
import { FinanceChartAccountsController } from '../finance-management/finance-chart-accounts.controller';
import { FinanceCostCentersController } from '../finance-management/finance-cost-centers.controller';
import { FinanceEntriesController } from '../finance-management/finance-entries.controller';
import { FinancePermissionsController } from '../finance-management/finance-permissions.controller';
import { FinanceCardFeeRulesController } from '../finance-management/finance-card-fee-rules.controller';
import { FinanceSettlementsController } from '../finance-management/finance-settlements.controller';
import { IdentityController } from '../identity/identity.controller';
import { LeadsController } from '../leads/leads.controller';
import { OpportunitiesController } from '../opportunities/opportunities.controller';
import { PipelineController } from '../pipeline/pipeline.controller';
import { ProductsController } from '../products/products.controller';
import { ProposalsController, PublicProposalsController } from '../proposals/proposals.controller';
import { ReportsController } from '../reports/reports.controller';
import { SaasController } from '../saas/saas.controller';
import {
  PublicServiceOrdersController,
  ServiceOrdersController,
} from '../service-orders/service-orders.controller';
import { ServicesController } from '../services/services.controller';
import { SlaController } from '../sla/sla.controller';
import { TasksController } from '../tasks/tasks.controller';
import { WebhookSubscriptionsController } from '../webhook-subscriptions/webhook-subscriptions.controller';

/**
 * Spec 048/050 — SUPPORT (técnico/Nicolas): app do técnico, agenda em
 * leitura (só os próprios atendimentos), OS visualizar/concluir (só a
 * dele) e tarefas só visualizar (só as dele).
 * Varre TODOS os handlers de TODOS os controllers (descoberta automática
 * dos arquivos *.controller.ts): controller novo fora da lista, ou rota
 * nova que libere SUPPORT fora da allowlist, quebra este teste.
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
  'FieldExecutionController.uploadPhoto',
  'FieldExecutionController.photo',
  'FieldExecutionController.uploadSignature',
  'FieldExecutionController.signature',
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
  AiMemoryController,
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
  FinanceAccountsController,
  FinanceChartAccountsController,
  FinanceCostCentersController,
  FinanceEntriesController,
  FinancePermissionsController,
  FinanceCardFeeRulesController,
  FinanceSettlementsController,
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
  HealthController,
  LgpdController,
  IdempotencyController,
  WebhooksController,
  PublicProposalsController,
  PublicServiceOrdersController,
];

// Handlers fora da varredura de papel, nomeados um a um (spec 050):
// @Public tem regra própria (token/throttle/assinatura) e @PlatformApi
// exige API_TOKEN no JwtAuthGuard — JWT de SUPPORT não entra. Handler
// público/plataforma novo quebra o teste até ser listado aqui.
const PUBLIC_OR_PLATFORM = new Set([
  'AuthController.register',
  'AuthController.login',
  'AuthController.refresh',
  'CalendarController.publicAvailability',
  'CalendarController.publicBookingRequest',
  'FieldExecutionController.publicClientView',
  'HealthController.check',
  'LgpdController.purge',
  'OpportunitiesController.checkSlaAll',
  'IdempotencyController.claim',
  'IdempotencyController.release',
  'PublicProposalsController.view',
  'PublicProposalsController.pdf',
  'PublicProposalsController.accept',
  'PublicProposalsController.reject',
  'PublicServiceOrdersController.view',
  'PublicServiceOrdersController.pdf',
  'PublicServiceOrdersController.accept',
  'WebhooksController.handleChatwoot',
  'WebhooksController.handleN8n',
]);

describe('SUPPORT restrito: app, agenda, OS e tarefas (spec 048)', () => {
  for (const cls of CONTROLLERS) {
    for (const [name, handler] of handlersOf(cls)) {
      const key = `${cls.name}.${name}`;
      const isPublic = Reflect.getMetadata(IS_PUBLIC_KEY, handler as object);
      const isPlatform = Reflect.getMetadata(PLATFORM_API_KEY, handler as object);
      if (isPublic || isPlatform) {
        it(`público/plataforma listado explicitamente: ${key}`, () => {
          expect(PUBLIC_OR_PLATFORM.has(key)).toBe(true);
        });
        continue;
      }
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

  it('spec 050: descoberta automática cobre todos os controllers de backend/src', () => {
    const srcDir = join(__dirname, '..');
    const discovered = new Set<string>();
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name.endsWith('.controller.ts')) {
          const source = readFileSync(full, 'utf8');
          for (const match of source.matchAll(/export class (\w+Controller)\b/g)) {
            discovered.add(match[1]);
          }
        }
      }
    };
    walk(srcDir);
    expect([...discovered].sort()).toEqual(CONTROLLERS.map((cls) => cls.name).sort());
  });

  it('spec 050: VIEWER não lê foto nem PDF de OS direto na API; SUPPORT lê os da dele', () => {
    for (const handler of [
      ServiceOrdersController.prototype.pdf,
      ServiceOrdersController.prototype.photo,
    ]) {
      expect(() =>
        guard.canActivate(contextFor(ServiceOrdersController, handler, UserRole.VIEWER)),
      ).toThrow(ForbiddenException);
      expect(
        guard.canActivate(contextFor(ServiceOrdersController, handler, UserRole.SUPPORT)),
      ).toBe(true);
    }
  });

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
