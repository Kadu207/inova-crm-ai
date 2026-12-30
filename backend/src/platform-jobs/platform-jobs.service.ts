import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import { CalendarService } from '../calendar/calendar.service';
import { ConversationMemoryService } from '../ai-memory/conversation-memory.service';
import { AiMemoryService } from '../ai-memory/ai-memory.service';
import { LgpdService } from '../lgpd/lgpd.service';
import { OpportunitiesService } from '../opportunities/opportunities.service';
import { RedisService } from '../redis/redis.service';
import { isAiMemoryEnabled } from '../ai-memory/memory-policy';

const LOCK_SLA = 'crm:cron:sla';
const LOCK_LGPD = 'crm:cron:lgpd';
const LOCK_AGENDA_RETENTION = 'crm:cron:agenda-retention';
const LOCK_MEMORY_INGEST = 'crm:cron:memory-ingest';
const LOCK_MEMORY_BACKFILL = 'crm:cron:memory-backfill';
/** Slightly under 1h so next hourly tick can acquire. */
const LOCK_SLA_TTL_SEC = 50 * 60;
/** Slightly under 24h so next daily tick can acquire. */
const LOCK_LGPD_TTL_SEC = 23 * 60 * 60;
/** Slightly under the 15min tick so the next run can acquire. */
const LOCK_AGENDA_RETENTION_TTL_SEC = 10 * 60;
/** Slightly under the hourly tick so the next run can acquire. */
const LOCK_MEMORY_INGEST_TTL_SEC = 50 * 60;
/** Slightly under the hourly tick so the next run can acquire. */
const LOCK_MEMORY_BACKFILL_TTL_SEC = 50 * 60;

@Injectable()
export class PlatformJobsService {
  private readonly logger = new Logger(PlatformJobsService.name);
  private readonly cronEnabled: boolean;

  constructor(
    private readonly config: ConfigService,
    private readonly redis: RedisService,
    private readonly opportunities: OpportunitiesService,
    private readonly lgpd: LgpdService,
    private readonly calendar: CalendarService,
    private readonly conversationMemory: ConversationMemoryService,
    private readonly aiMemory: AiMemoryService,
  ) {
    const raw = this.config.get<string>('CRON_ENABLED', 'true');
    this.cronEnabled = raw !== 'false' && raw !== '0';
  }

  /**
   * Kill-switch próprio da memória (Spec 075): AI_MEMORY_ENABLED=false torna
   * só os crons de memória inertes, sem afetar SLA/LGPD/agenda. Nunca usar
   * CRON_ENABLED=false como rollback da memória.
   */
  private memoryEnabled(): boolean {
    const raw = this.config.get<string>('AI_MEMORY_ENABLED', '');
    return isAiMemoryEnabled({ AI_MEMORY_ENABLED: raw } as NodeJS.ProcessEnv);
  }

  @Cron(process.env.CRON_SLA_EXPR || '0 * * * *')
  async runSlaCheck(): Promise<void> {
    if (!this.cronEnabled) {
      return;
    }
    const acquired = await this.redis.tryAcquireLock(LOCK_SLA, LOCK_SLA_TTL_SEC);
    if (!acquired) {
      this.logger.debug('SLA cron skipped — lock held by another instance');
      return;
    }
    this.logger.log('SLA cron started');
    try {
      const result = await this.opportunities.checkSlaAll();
      this.logger.log(
        `SLA cron finished: tenants=${result.tenants} checked=${result.checked} breached=${result.breached.length}`,
      );
    } catch (err) {
      this.logger.error('SLA cron failed', err instanceof Error ? err.stack : err);
    }
  }

  @Cron(process.env.CRON_LGPD_EXPR || '0 3 * * *')
  async runLgpdPurge(): Promise<void> {
    if (!this.cronEnabled) {
      return;
    }
    const acquired = await this.redis.tryAcquireLock(LOCK_LGPD, LOCK_LGPD_TTL_SEC);
    if (!acquired) {
      this.logger.debug('LGPD purge cron skipped — lock held by another instance');
      return;
    }
    this.logger.log('LGPD purge cron started');
    try {
      const result = await this.lgpd.purgeExpired();
      const total = Object.values(result.purged).reduce((a, b) => a + b, 0);
      this.logger.log(`LGPD purge cron finished: total=${total} cutoff=${result.cutoff}`);
    } catch (err) {
      this.logger.error('LGPD purge cron failed', err instanceof Error ? err.stack : err);
    }
  }
  /** Expire public booking requests whose retention lapsed (phase 2). */
  @Cron(process.env.CRON_AGENDA_RETENTION_EXPR || '*/15 * * * *')
  async runAgendaRetentionExpiry(): Promise<void> {
    if (!this.cronEnabled) {
      return;
    }
    const acquired = await this.redis.tryAcquireLock(
      LOCK_AGENDA_RETENTION,
      LOCK_AGENDA_RETENTION_TTL_SEC,
    );
    if (!acquired) {
      this.logger.debug('Agenda retention cron skipped — lock held by another instance');
      return;
    }
    try {
      const result = await this.calendar.expireStaleBookingRequests();
      if (result.expired > 0) {
        this.logger.log(
          `Agenda retention cron finished: tenants=${result.tenants} expired=${result.expired}`,
        );
      }
    } catch (err) {
      this.logger.error('Agenda retention cron failed', err instanceof Error ? err.stack : err);
    }
  }

  /**
   * Spec 075 fatia 2 — ingestão automática de memória: gera o resumo permanente
   * das conversas resolvidas (frentes A/B). Fora do caminho de request da conversa;
   * idempotente e auto-recuperável (a próxima varredura reprocessa o que faltou).
   */
  @Cron(process.env.CRON_MEMORY_INGEST_EXPR || '30 * * * *')
  async runConversationMemoryIngestion(): Promise<void> {
    if (!this.cronEnabled || !this.memoryEnabled()) {
      return;
    }
    const acquired = await this.redis.tryAcquireLock(
      LOCK_MEMORY_INGEST,
      LOCK_MEMORY_INGEST_TTL_SEC,
    );
    if (!acquired) {
      this.logger.debug('Memory ingest cron skipped — lock held by another instance');
      return;
    }
    try {
      const result = await this.conversationMemory.ingestAllTenants();
      if (result.ingested > 0) {
        this.logger.log(
          `Memory ingest cron finished: tenants=${result.tenants} scanned=${result.scanned} ingested=${result.ingested}`,
        );
      }
    } catch (err) {
      this.logger.error('Memory ingest cron failed', err instanceof Error ? err.stack : err);
    }
  }

  /**
   * Spec 075 fatia 5 — auto-recuperação do backfill de embeddings: reprocessa, em
   * lotes limitados, as memórias antigas sem vetor (criadas com a porta desligada
   * ou com modelo anterior), para que a busca semântica também as alcance. É um
   * no-op honesto enquanto a porta de embeddings está desligada (default em prod):
   * não toca banco nem `ai-services`. Idempotente e auto-limitante — ao zerar o
   * acervo pendente, os ticks seguintes ficam baratos.
   */
  @Cron(process.env.CRON_MEMORY_BACKFILL_EXPR || '45 * * * *')
  async runEmbeddingsBackfill(): Promise<void> {
    if (!this.cronEnabled || !this.memoryEnabled()) {
      return;
    }
    const acquired = await this.redis.tryAcquireLock(
      LOCK_MEMORY_BACKFILL,
      LOCK_MEMORY_BACKFILL_TTL_SEC,
    );
    if (!acquired) {
      this.logger.debug('Embeddings backfill cron skipped — lock held by another instance');
      return;
    }
    try {
      const result = await this.aiMemory.backfillAllTenants();
      if (result.enabled && (result.embedded > 0 || result.failed > 0)) {
        this.logger.log(
          `Embeddings backfill cron finished: tenants=${result.tenants} embedded=${result.embedded} failed=${result.failed} remaining=${result.remaining}`,
        );
      }
    } catch (err) {
      this.logger.error('Embeddings backfill cron failed', err instanceof Error ? err.stack : err);
    }
  }
}
