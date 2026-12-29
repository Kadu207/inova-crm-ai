import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { RedisService } from './redis.service';

async function makeService(): Promise<RedisService> {
  const module: TestingModule = await Test.createTestingModule({
    providers: [RedisService, { provide: ConfigService, useValue: { get: () => undefined } }],
  }).compile();
  return module.get(RedisService);
}

describe('RedisService', () => {
  it('tryAcquireLock returns true when REDIS_URL unset', async () => {
    const service = await makeService();
    await expect(service.tryAcquireLock('k', 10)).resolves.toBe(true);
    await service.onModuleDestroy();
  });

  it('claimIdempotency dedupes in memory when REDIS_URL unset (spec 061 fatia 0)', async () => {
    const service = await makeService();
    const key = `spec061-${Date.now()}`;
    const first = await service.claimIdempotency('t1', key);
    expect(first.status).toBe('claimed');
    expect(first.ownerToken).toBeTruthy();
    const second = await service.claimIdempotency('t1', key);
    expect(second.status).toBe('duplicate');
    expect(second.ownerToken).toBeUndefined();
    await service.onModuleDestroy();
  });

  it('release só pelo dono (fencing): token errado não libera', async () => {
    const service = await makeService();
    const key = `spec061-fencing-${Date.now()}`;
    const claim = await service.claimIdempotency('t1', key);
    await expect(service.releaseIdempotency('t1', key, 'token-de-outro-dono')).resolves.toBe(
      'not-owner',
    );
    await expect(service.claimIdempotency('t1', key)).resolves.toMatchObject({
      status: 'duplicate',
    });
    await expect(service.releaseIdempotency('t1', key, claim.ownerToken as string)).resolves.toBe(
      'released',
    );
    await expect(service.claimIdempotency('t1', key)).resolves.toMatchObject({
      status: 'claimed',
    });
    await service.onModuleDestroy();
  });

  it('release de chave ausente é already-released; outro tenant é independente', async () => {
    const service = await makeService();
    const key = `spec061-absent-${Date.now()}`;
    await expect(service.releaseIdempotency('t1', key, 'qualquer')).resolves.toBe(
      'already-released',
    );
    const a = await service.claimIdempotency('t1', key);
    const b = await service.claimIdempotency('t2', key);
    expect(a.status).toBe('claimed');
    expect(b.status).toBe('claimed');
    expect(a.ownerToken).not.toBe(b.ownerToken);
    await service.onModuleDestroy();
  });
});
