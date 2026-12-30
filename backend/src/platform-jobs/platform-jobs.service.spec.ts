import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { PlatformJobsService } from './platform-jobs.service';
import { OpportunitiesService } from '../opportunities/opportunities.service';
import { CalendarService } from '../calendar/calendar.service';
import { ConversationMemoryService } from '../ai-memory/conversation-memory.service';
import { AiMemoryService } from '../ai-memory/ai-memory.service';
import { LgpdService } from '../lgpd/lgpd.service';
import { RedisService } from '../redis/redis.service';

describe('PlatformJobsService', () => {
  let service: PlatformJobsService;
  let opportunities: { checkSlaAll: jest.Mock };
  let lgpd: { purgeExpired: jest.Mock };
  let redis: { tryAcquireLock: jest.Mock };
  let calendar: { expireStaleBookingRequests: jest.Mock };
  let conversationMemory: { ingestAllTenants: jest.Mock };
  let aiMemory: { backfillAllTenants: jest.Mock };

  async function create(cronEnabled = 'true', memoryEnabled = 'true'): Promise<void> {
    opportunities = {
      checkSlaAll: jest.fn().mockResolvedValue({ tenants: 1, checked: 2, breached: [] }),
    };
    lgpd = {
      purgeExpired: jest.fn().mockResolvedValue({
        cutoff: '2026-01-01T00:00:00.000Z',
        purged: {
          leads: 1,
          companies: 0,
          contacts: 0,
          products: 0,
          services: 0,
          tasks: 0,
          opportunities: 0,
        },
      }),
    };
    redis = { tryAcquireLock: jest.fn().mockResolvedValue(true) };
    calendar = {
      expireStaleBookingRequests: jest.fn().mockResolvedValue({ tenants: 1, expired: 2 }),
    };
    conversationMemory = {
      ingestAllTenants: jest.fn().mockResolvedValue({ tenants: 1, scanned: 3, ingested: 2 }),
    };
    aiMemory = {
      backfillAllTenants: jest.fn().mockResolvedValue({
        enabled: true,
        tenants: 1,
        scanned: 4,
        embedded: 4,
        failed: 0,
        remaining: 0,
      }),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PlatformJobsService,
        {
          provide: ConfigService,
          useValue: {
            get: (k: string, d?: string) =>
              k === 'CRON_ENABLED' ? cronEnabled : k === 'AI_MEMORY_ENABLED' ? memoryEnabled : d,
          },
        },
        { provide: RedisService, useValue: redis },
        { provide: OpportunitiesService, useValue: opportunities },
        { provide: LgpdService, useValue: lgpd },
        { provide: CalendarService, useValue: calendar },
        { provide: ConversationMemoryService, useValue: conversationMemory },
        { provide: AiMemoryService, useValue: aiMemory },
      ],
    }).compile();

    service = module.get(PlatformJobsService);
  }

  it('runSlaCheck calls checkSlaAll when lock acquired', async () => {
    await create('true');
    await service.runSlaCheck();
    expect(redis.tryAcquireLock).toHaveBeenCalledWith('crm:cron:sla', 50 * 60);
    expect(opportunities.checkSlaAll).toHaveBeenCalled();
  });

  it('runSlaCheck skips when lock not acquired', async () => {
    await create('true');
    redis.tryAcquireLock.mockResolvedValue(false);
    await service.runSlaCheck();
    expect(opportunities.checkSlaAll).not.toHaveBeenCalled();
  });

  it('runSlaCheck no-ops when CRON_ENABLED=false', async () => {
    await create('false');
    await service.runSlaCheck();
    expect(redis.tryAcquireLock).not.toHaveBeenCalled();
    expect(opportunities.checkSlaAll).not.toHaveBeenCalled();
  });

  it('runAgendaRetentionExpiry expires stale requests when lock acquired', async () => {
    await create('true');
    await service.runAgendaRetentionExpiry();
    expect(redis.tryAcquireLock).toHaveBeenCalledWith('crm:cron:agenda-retention', 10 * 60);
    expect(calendar.expireStaleBookingRequests).toHaveBeenCalled();
  });

  it('runLgpdPurge calls purgeExpired when lock acquired', async () => {
    await create('true');
    await service.runLgpdPurge();
    expect(redis.tryAcquireLock).toHaveBeenCalledWith('crm:cron:lgpd', 23 * 60 * 60);
    expect(lgpd.purgeExpired).toHaveBeenCalled();
  });

  it('runConversationMemoryIngestion ingests when lock acquired', async () => {
    await create('true');
    await service.runConversationMemoryIngestion();
    expect(redis.tryAcquireLock).toHaveBeenCalledWith('crm:cron:memory-ingest', 50 * 60);
    expect(conversationMemory.ingestAllTenants).toHaveBeenCalled();
  });

  it('runConversationMemoryIngestion skips when lock not acquired', async () => {
    await create('true');
    redis.tryAcquireLock.mockResolvedValue(false);
    await service.runConversationMemoryIngestion();
    expect(conversationMemory.ingestAllTenants).not.toHaveBeenCalled();
  });

  it('runConversationMemoryIngestion no-ops when CRON_ENABLED=false', async () => {
    await create('false');
    await service.runConversationMemoryIngestion();
    expect(redis.tryAcquireLock).not.toHaveBeenCalled();
    expect(conversationMemory.ingestAllTenants).not.toHaveBeenCalled();
  });

  it('runEmbeddingsBackfill backfills when lock acquired', async () => {
    await create('true');
    await service.runEmbeddingsBackfill();
    expect(redis.tryAcquireLock).toHaveBeenCalledWith('crm:cron:memory-backfill', 50 * 60);
    expect(aiMemory.backfillAllTenants).toHaveBeenCalled();
  });

  it('runEmbeddingsBackfill skips when lock not acquired', async () => {
    await create('true');
    redis.tryAcquireLock.mockResolvedValue(false);
    await service.runEmbeddingsBackfill();
    expect(aiMemory.backfillAllTenants).not.toHaveBeenCalled();
  });

  it('runEmbeddingsBackfill no-ops when CRON_ENABLED=false', async () => {
    await create('false');
    await service.runEmbeddingsBackfill();
    expect(redis.tryAcquireLock).not.toHaveBeenCalled();
    expect(aiMemory.backfillAllTenants).not.toHaveBeenCalled();
  });

  it('AI_MEMORY_ENABLED=false: crons de memória inertes, SLA/LGPD seguem (Spec 075)', async () => {
    await create('true', 'false');
    await service.runConversationMemoryIngestion();
    await service.runEmbeddingsBackfill();
    expect(conversationMemory.ingestAllTenants).not.toHaveBeenCalled();
    expect(aiMemory.backfillAllTenants).not.toHaveBeenCalled();
    await service.runSlaCheck();
    await service.runLgpdPurge();
    expect(opportunities.checkSlaAll).toHaveBeenCalled();
    expect(lgpd.purgeExpired).toHaveBeenCalled();
  });
});
