import { Module, MiddlewareConsumer, NestModule } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { PrismaModule } from './prisma/prisma.module';
import { HealthModule } from './health/health.module';
import { AuthModule } from './auth/auth.module';
import { TenancyModule } from './tenancy/tenancy.module';
import { TenantMiddleware } from './tenancy/tenant.middleware';
import { IdentityModule } from './identity/identity.module';
import { CompaniesModule } from './companies/companies.module';
import { ContactsModule } from './contacts/contacts.module';
import { LeadsModule } from './leads/leads.module';
import { PipelineModule } from './pipeline/pipeline.module';
import { OpportunitiesModule } from './opportunities/opportunities.module';
import { TasksModule } from './tasks/tasks.module';
import { ProductsModule } from './products/products.module';
import { ServicesModule } from './services/services.module';
import { ConversationsModule } from './conversations/conversations.module';
import { TenantConfigModule } from './config/config.module';
import { AuditModule } from './audit/audit.module';
import { ProposalsModule } from './proposals/proposals.module';
import { ServiceOrdersModule } from './service-orders/service-orders.module';
import { AddressLookupModule } from './address-lookup/address-lookup.module';
import { ContractsModule } from './contracts/contracts.module';
import { FinanceModule } from './finance/finance.module';
import { AiMemoryModule } from './ai-memory/ai-memory.module';
import { FinanceManagementModule } from './finance-management/finance-management.module';
import { BillingModule } from './billing/billing.module';
import { WebhooksModule } from './webhooks/webhooks.module';
import { EventsModule } from './events/events.module';
import { AiToolbeltModule } from './ai-toolbelt/ai-toolbelt.module';
import { AiAgentsModule } from './ai-agents/ai-agents.module';
import { SaasModule } from './saas/saas.module';
import { DashboardModule } from './dashboard/dashboard.module';
import { LgpdModule } from './lgpd/lgpd.module';
import { RedisModule } from './redis/redis.module';
import { StorageModule } from './storage/storage.module';
import { PlatformJobsModule } from './platform-jobs/platform-jobs.module';
import { WebhookSubscriptionsModule } from './webhook-subscriptions/webhook-subscriptions.module';
import { BulkModule } from './bulk/bulk.module';
import { CustomFieldsModule } from './custom-fields/custom-fields.module';
import { BlueprintModule } from './blueprint/blueprint.module';
import { CoqlModule } from './coql/coql.module';
import { ReportsModule } from './reports/reports.module';
import { CalendarModule } from './calendar/calendar.module';
import { SlaModule } from './sla/sla.module';
import { PlatformModule } from './platform/platform.module';
import { RedisThrottlerStorage } from './common/security/redis-throttler.storage';
import { IdempotencyModule } from './idempotency/idempotency.module';
import { NotificationsModule } from './notifications/notifications.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    RedisModule,
    PlatformModule,
    StorageModule,
    ThrottlerModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => {
        const ttl = Number(config.get('THROTTLE_TTL_MS', 60_000));
        const limit = Number(config.get('THROTTLE_LIMIT', 100));
        const redisUrl = config.get<string>('REDIS_URL');
        const throttlers = [
          {
            name: 'default',
            ttl: Number.isFinite(ttl) ? ttl : 60_000,
            limit: Number.isFinite(limit) ? limit : 100,
          },
        ];
        if (redisUrl) {
          return {
            throttlers,
            storage: new RedisThrottlerStorage(redisUrl),
          };
        }
        return throttlers;
      },
    }),
    PrismaModule,
    IdempotencyModule,
    NotificationsModule,
    HealthModule,
    AuthModule,
    TenancyModule,
    IdentityModule,
    CompaniesModule,
    ContactsModule,
    LeadsModule,
    PipelineModule,
    OpportunitiesModule,
    TasksModule,
    ProductsModule,
    ServicesModule,
    ConversationsModule,
    TenantConfigModule,
    AuditModule,
    ProposalsModule,
    ServiceOrdersModule,
    AddressLookupModule,
    ContractsModule,
    FinanceModule,
    AiMemoryModule,
    FinanceManagementModule,
    BillingModule,
    WebhooksModule,
    EventsModule,
    AiToolbeltModule,
    AiAgentsModule,
    SaasModule,
    DashboardModule,
    LgpdModule,
    PlatformJobsModule,
    WebhookSubscriptionsModule,
    BulkModule,
    CustomFieldsModule,
    BlueprintModule,
    CoqlModule,
    ReportsModule,
    CalendarModule,
    SlaModule,
  ],
  providers: [
    {
      provide: APP_GUARD,
      useClass: ThrottlerGuard,
    },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(TenantMiddleware).forRoutes('*');
  }
}
