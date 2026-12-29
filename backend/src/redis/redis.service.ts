import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import Redis from 'ioredis';

export interface IdempotencyClaim {
  status: 'claimed' | 'duplicate';
  /** Fencing token: só quem recebeu pode liberar. Ausente em duplicate. */
  ownerToken?: string;
}

export type IdempotencyRelease = 'released' | 'already-released' | 'not-owner';

/**
 * Shared Redis client for locks / cache (not domain events).
 * When REDIS_URL is unset, lock helpers no-op and always acquire (single-process dev).
 */
@Injectable()
export class RedisService implements OnModuleDestroy {
  private readonly logger = new Logger(RedisService.name);
  private readonly client: Redis | null;

  constructor(config: ConfigService) {
    const url = config.get<string>('REDIS_URL');
    if (!url) {
      this.client = null;
      this.logger.warn('REDIS_URL unset — cron locks disabled (always acquire)');
      return;
    }
    this.client = new Redis(url, {
      maxRetriesPerRequest: 1,
      enableReadyCheck: true,
      lazyConnect: false,
    });
    this.client.on('error', (err) => {
      this.logger.warn(`Redis error: ${err.message}`);
    });
  }

  /**
   * SET key NX with TTL (seconds). Returns true if this process acquired the lock.
   */
  async tryAcquireLock(key: string, ttlSeconds: number): Promise<boolean> {
    if (!this.client) {
      return true;
    }
    const result = await this.client.set(key, '1', 'EX', ttlSeconds, 'NX');
    return result === 'OK';
  }

  /**
   * Spec 031/061 fatia 0 — claim idempotency key (Redis SET NX) com fencing:
   * o valor gravado é um ownerToken aleatório devolvido só a quem claimou.
   * `duplicate` nunca recebe token, então não consegue liberar a chave alheia.
   * When Redis is unset: in-memory Map (single-process dev only).
   * On handler failure, o dono chama `releaseIdempotency` com o token.
   */
  async claimIdempotency(
    tenantId: string,
    idempotencyKey: string,
    ttlSeconds = 7 * 24 * 60 * 60,
  ): Promise<IdempotencyClaim> {
    const key = idempotencyRedisKey(tenantId, idempotencyKey);
    const ownerToken = randomUUID();
    if (!this.client) {
      if (memoryIdempotency.has(key)) {
        return { status: 'duplicate' };
      }
      memoryIdempotency.set(key, ownerToken);
      return { status: 'claimed', ownerToken };
    }
    const result = await this.client.set(key, ownerToken, 'EX', ttlSeconds, 'NX');
    return result === 'OK' ? { status: 'claimed', ownerToken } : { status: 'duplicate' };
  }

  /**
   * Release só pelo dono (compare-and-delete atômico via Lua).
   * Chave ausente = `already-released` (repetir release é no-op);
   * chave de outro dono — inclusive legada pré-fatia-0 com valor '1',
   * que não tem dono conhecido — = `not-owner` e nada é apagado.
   */
  async releaseIdempotency(
    tenantId: string,
    idempotencyKey: string,
    ownerToken: string,
  ): Promise<IdempotencyRelease> {
    const key = idempotencyRedisKey(tenantId, idempotencyKey);
    if (!this.client) {
      const current = memoryIdempotency.get(key);
      if (current === undefined) return 'already-released';
      if (current !== ownerToken) return 'not-owner';
      memoryIdempotency.delete(key);
      return 'released';
    }
    const result = (await this.client.eval(RELEASE_IF_OWNER_LUA, 1, key, ownerToken)) as number;
    if (result === 1) return 'released';
    if (result === 0) return 'already-released';
    return 'not-owner';
  }

  async onModuleDestroy(): Promise<void> {
    await this.client?.quit().catch(() => undefined);
  }
}

const RELEASE_IF_OWNER_LUA = `
local current = redis.call('GET', KEYS[1])
if current == false then
  return 0
end
if current ~= ARGV[1] then
  return -1
end
redis.call('DEL', KEYS[1])
return 1
`;

function idempotencyRedisKey(tenantId: string, idempotencyKey: string): string {
  return `crm:idem:${tenantId}:${idempotencyKey}`;
}

const memoryIdempotency = new Map<string, string>();
