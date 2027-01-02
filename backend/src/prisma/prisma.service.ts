import { Injectable, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { Prisma, PrismaClient } from '../generated/prisma/client';
import { createPrismaClient } from './prisma-client.factory';
import { getRequestTenantId } from '../tenancy/tenant-context';
import { assertRestrictedDbRole, type DbRoleInfo } from './db-role-guard';

function modelDelegateKey(model: string): string {
  return model.charAt(0).toLowerCase() + model.slice(1);
}

type DelegateMap = Record<string, Record<string, (args: unknown) => Promise<unknown>>>;

let baseClientInstance: PrismaClient | undefined;

function baseClient(): PrismaClient {
  baseClientInstance ??= createPrismaClient();
  return baseClientInstance;
}

/** Models without tenant_id — allowed when ALS has no tenant (platform SaaS). */
const MODELS_ALLOWED_WITHOUT_TENANT = new Set(['Tenant']);

function createExtendedClient() {
  return baseClient().$extends({
    query: {
      $allModels: {
        async $allOperations({ model, operation, args }) {
          const tenantId = getRequestTenantId();
          const key = modelDelegateKey(model);

          if (!tenantId) {
            if (MODELS_ALLOWED_WITHOUT_TENANT.has(model)) {
              return (baseClient() as unknown as DelegateMap)[key][operation](args);
            }
            throw new Error(
              `Prisma ${model}.${operation} requires tenant context (ALS app.tenant_id)`,
            );
          }

          return baseClient().$transaction(async (tx) => {
            await tx.$executeRaw`
            SELECT set_config('app.tenant_id', ${tenantId}, true)
          `;
            return (tx as unknown as DelegateMap)[key][operation](args);
          });
        },
      },
    },
  });
}

let extendedClientInstance: ReturnType<typeof createExtendedClient> | undefined;

function extendedClient() {
  extendedClientInstance ??= createExtendedClient();
  return extendedClientInstance;
}

export type TenantAwarePrisma = ReturnType<typeof createExtendedClient>;

@Injectable()
export class PrismaService implements OnModuleInit, OnModuleDestroy {
  private get client() {
    return extendedClient();
  }

  async onModuleInit(): Promise<void> {
    await baseClient().$connect();
    // Spec 052: aborta em producao se conectou como superuser/BYPASSRLS
    // (RLS nao isolaria tenants). Nao imprime DATABASE_URL nem senha.
    const rows = await baseClient().$queryRaw<DbRoleInfo[]>`
      SELECT rolname, rolsuper, rolbypassrls, rolcreatedb, rolcreaterole, rolreplication
      FROM pg_roles WHERE rolname = current_user
    `;
    if (rows[0]) {
      assertRestrictedDbRole(rows[0], process.env.NODE_ENV, (message) => console.warn(message));
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (baseClientInstance) await baseClientInstance.$disconnect();
  }

  /**
   * Run work inside one DB transaction with app.tenant_id set (RLS).
   * Prefer this for auth/public flows — does not rely on ALS.
   */
  withTenant<T>(
    tenantId: string,
    fn: (tx: Prisma.TransactionClient) => Promise<T>,
    options?: { maxWait?: number; timeout?: number },
  ): Promise<T> {
    return baseClient().$transaction(async (tx) => {
      await tx.$executeRaw`
        SELECT set_config('app.tenant_id', ${tenantId}, true)
      `;
      return fn(tx);
    }, options);
  }

  async setTenantIdOn(tx: Prisma.TransactionClient, tenantId: string): Promise<void> {
    await tx.$executeRaw`
      SELECT set_config('app.tenant_id', ${tenantId}, true)
    `;
  }

  get tenant() {
    return this.client.tenant;
  }
  get user() {
    return this.client.user;
  }
  get refreshToken() {
    return this.client.refreshToken;
  }
  get tenantConfig() {
    return this.client.tenantConfig;
  }
  get company() {
    return this.client.company;
  }
  get contact() {
    return this.client.contact;
  }
  get lead() {
    return this.client.lead;
  }
  get pipeline() {
    return this.client.pipeline;
  }
  get pipelineStage() {
    return this.client.pipelineStage;
  }
  get opportunity() {
    return this.client.opportunity;
  }
  get task() {
    return this.client.task;
  }
  get product() {
    return this.client.product;
  }
  get service() {
    return this.client.service;
  }
  get conversation() {
    return this.client.conversation;
  }
  get conversationMessage() {
    return this.client.conversationMessage;
  }
  get calendarEvent() {
    return this.client.calendarEvent;
  }
  get calendarAccount() {
    return this.client.calendarAccount;
  }
  get aiSuggestion() {
    return this.client.aiSuggestion;
  }
  get aiMemoryItem() {
    return this.client.aiMemoryItem;
  }
  get aiMemoryAccessLog() {
    return this.client.aiMemoryAccessLog;
  }
  get auditLog() {
    return this.client.auditLog;
  }
  get proposal() {
    return this.client.proposal;
  }
  get proposalItem() {
    return this.client.proposalItem;
  }
  get serviceOrder() {
    return this.client.serviceOrder;
  }
  get serviceOrderItem() {
    return this.client.serviceOrderItem;
  }
  get serviceOrderEntry() {
    return this.client.serviceOrderEntry;
  }
  get documentSequence() {
    return this.client.documentSequence;
  }
  get contract() {
    return this.client.contract;
  }
  get invoice() {
    return this.client.invoice;
  }
  get payment() {
    return this.client.payment;
  }
  get outboxEvent() {
    return this.client.outboxEvent;
  }
  get webhookSubscription() {
    return this.client.webhookSubscription;
  }
  get webhookInboundEvent() {
    return this.client.webhookInboundEvent;
  }
  get webhookDelivery() {
    return this.client.webhookDelivery;
  }
  get notificationDelivery() {
    return this.client.notificationDelivery;
  }
  get bulkJob() {
    return this.client.bulkJob;
  }
  get customFieldDefinition() {
    return this.client.customFieldDefinition;
  }
  get blueprintTransition() {
    return this.client.blueprintTransition;
  }
  get fieldExecution() {
    return this.client.fieldExecution;
  }
  get fieldChecklistItem() {
    return this.client.fieldChecklistItem;
  }
  get fieldPhoto() {
    return this.client.fieldPhoto;
  }
  get fieldSyncOperation() {
    return this.client.fieldSyncOperation;
  }
  get fieldClientLink() {
    return this.client.fieldClientLink;
  }
  get slaPolicy() {
    return this.client.slaPolicy;
  }
  get slaTicket() {
    return this.client.slaTicket;
  }
  get slaPause() {
    return this.client.slaPause;
  }
  get slaEvent() {
    return this.client.slaEvent;
  }
  get slaProtocolSequence() {
    return this.client.slaProtocolSequence;
  }
  get fieldReminderConfig() {
    return this.client.fieldReminderConfig;
  }
  get fieldReminderDelivery() {
    return this.client.fieldReminderDelivery;
  }
  get idempotencyRecord() {
    return this.client.idempotencyRecord;
  }
  get financeAccount() {
    return this.client.financeAccount;
  }
  get financeChartAccount() {
    return this.client.financeChartAccount;
  }
  get financeCostCenter() {
    return this.client.financeCostCenter;
  }
  get financeEntry() {
    return this.client.financeEntry;
  }
  get financeInstallment() {
    return this.client.financeInstallment;
  }
  get financeUserPermission() {
    return this.client.financeUserPermission;
  }
  get financeSettlement() {
    return this.client.financeSettlement;
  }
  get financeCardFeeRule() {
    return this.client.financeCardFeeRule;
  }

  $transaction(...args: Parameters<PrismaClient['$transaction']>) {
    return (
      baseClient().$transaction as (
        ...a: Parameters<PrismaClient['$transaction']>
      ) => ReturnType<PrismaClient['$transaction']>
    )(...args);
  }

  $executeRaw(...args: Parameters<PrismaClient['$executeRaw']>) {
    return (
      baseClient().$executeRaw as (
        ...a: Parameters<PrismaClient['$executeRaw']>
      ) => ReturnType<PrismaClient['$executeRaw']>
    )(...args);
  }

  $queryRaw(...args: Parameters<PrismaClient['$queryRaw']>) {
    return (
      baseClient().$queryRaw as (
        ...a: Parameters<PrismaClient['$queryRaw']>
      ) => ReturnType<PrismaClient['$queryRaw']>
    )(...args);
  }

  $executeRawUnsafe(...args: Parameters<PrismaClient['$executeRawUnsafe']>) {
    return baseClient().$executeRawUnsafe(...args);
  }

  $queryRawUnsafe(...args: Parameters<PrismaClient['$queryRawUnsafe']>) {
    return baseClient().$queryRawUnsafe(...args);
  }
}
