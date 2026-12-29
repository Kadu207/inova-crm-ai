import { INestApplication, ValidationPipe } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { TenantMiddleware } from '../tenancy/tenant.middleware';
import { IdempotencyController } from './idempotency.controller';

/**
 * Spec 061 fatia 0 — acesso direto na API (HTTP real, sem frontend):
 * tenant vem do contexto da credencial (x-tenant-id resolvido pelo
 * middleware + API_TOKEN), nunca do corpo; release só pelo dono (fencing).
 */
describe('IdempotencyController (HTTP direto)', () => {
  let app: INestApplication;
  let base: string;

  const apiToken = 'test-api-token-0123456789abcdef0123456789';
  const tenants = [{ id: 'tenant-a', slug: 'a' }];

  const prismaMock = {
    tenant: {
      findFirst: jest.fn(async ({ where }: { where: Record<string, unknown> }) => {
        if (typeof where.id === 'string') {
          return tenants.find((t) => t.id === where.id) ?? null;
        }
        const or = (where.OR as Array<Record<string, string>>) ?? [];
        const wanted = or.map((c) => c.id ?? c.slug);
        return tenants.find((t) => wanted.includes(t.id) || wanted.includes(t.slug)) ?? null;
      }),
    },
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [IdempotencyController],
      providers: [
        RedisService,
        { provide: PrismaService, useValue: prismaMock },
        {
          provide: ConfigService,
          useValue: {
            get: (key: string, def?: string) => (key === 'API_TOKEN' ? apiToken : def),
          },
        },
        { provide: APP_GUARD, useClass: JwtAuthGuard },
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    const middleware = new TenantMiddleware(prismaMock as unknown as PrismaService);
    app.use((req: never, res: never, next: never) => middleware.use(req, res, next));
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }),
    );
    await app.listen(0);
    const address = app.getHttpServer().address() as { port: number };
    base = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    await app.close();
  });

  async function post(
    path: string,
    body: Record<string, unknown>,
    headers: Record<string, string> = {},
  ): Promise<{ status: number; json: Record<string, unknown> }> {
    const res = await fetch(`${base}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });
    return { status: res.status, json: (await res.json()) as Record<string, unknown> };
  }

  const auth = { Authorization: `Bearer ${apiToken}`, 'x-tenant-id': 'tenant-a' };

  it('nega claim sem credencial de plataforma', async () => {
    const res = await post(
      '/platform/idempotency/claim',
      { idempotencyKey: 'k-sem-cred' },
      { 'x-tenant-id': 'tenant-a' },
    );
    expect(res.status).toBe(401);
  });

  it('nega claim com JWT humano / token errado', async () => {
    const res = await post(
      '/platform/idempotency/claim',
      { idempotencyKey: 'k-jwt' },
      { Authorization: 'Bearer algum-jwt-humano', 'x-tenant-id': 'tenant-a' },
    );
    expect(res.status).toBe(401);
  });

  it('nega claim sem tenant no contexto da credencial (corpo não supre)', async () => {
    const res = await post(
      '/platform/idempotency/claim',
      { tenantId: 'tenant-a', idempotencyKey: 'k-so-corpo' },
      { Authorization: `Bearer ${apiToken}` },
    );
    expect(res.status).toBe(403);
  });

  it('nega claim quando tenantId do corpo diverge do tenant da credencial', async () => {
    const res = await post(
      '/platform/idempotency/claim',
      { tenantId: 'tenant-b', idempotencyKey: 'k-divergente' },
      auth,
    );
    expect(res.status).toBe(403);
  });

  it('nega claim para tenant inexistente no contexto da credencial', async () => {
    const res = await post(
      '/platform/idempotency/claim',
      { idempotencyKey: 'k-inexistente' },
      { Authorization: `Bearer ${apiToken}`, 'x-tenant-id': 'tenant-fantasma' },
    );
    expect(res.status).toBe(403);
  });

  it('claim usa tenant da credencial, devolve ownerToken e duplicado não recebe token', async () => {
    const key = `k-claim-${Date.now()}`;
    const first = await post('/platform/idempotency/claim', { idempotencyKey: key }, auth);
    expect(first.status).toBe(200);
    expect(first.json.status).toBe('claimed');
    expect(typeof first.json.ownerToken).toBe('string');
    expect((first.json.ownerToken as string).length).toBeGreaterThan(16);

    const second = await post('/platform/idempotency/claim', { idempotencyKey: key }, auth);
    expect(second.status).toBe(200);
    expect(second.json.status).toBe('duplicate');
    expect(second.json.ownerToken).toBeUndefined();
  });

  it('release só pelo dono: token errado é negado e chave continua claimed', async () => {
    const key = `k-fencing-${Date.now()}`;
    const claim = await post('/platform/idempotency/claim', { idempotencyKey: key }, auth);
    const ownerToken = claim.json.ownerToken as string;

    const wrong = await post(
      '/platform/idempotency/release',
      { idempotencyKey: key, ownerToken: 'token-de-outro-dono-0123456789' },
      auth,
    );
    expect(wrong.status).toBe(403);

    const still = await post('/platform/idempotency/claim', { idempotencyKey: key }, auth);
    expect(still.json.status).toBe('duplicate');

    const ok = await post(
      '/platform/idempotency/release',
      { idempotencyKey: key, ownerToken },
      auth,
    );
    expect(ok.status).toBe(200);
    expect(ok.json.status).toBe('released');

    const reclaim = await post('/platform/idempotency/claim', { idempotencyKey: key }, auth);
    expect(reclaim.json.status).toBe('claimed');
  });

  it('release repetido pelo dono é no-op (já liberado)', async () => {
    const key = `k-release-repeat-${Date.now()}`;
    const claim = await post('/platform/idempotency/claim', { idempotencyKey: key }, auth);
    const ownerToken = claim.json.ownerToken as string;
    const first = await post(
      '/platform/idempotency/release',
      { idempotencyKey: key, ownerToken },
      auth,
    );
    expect(first.status).toBe(200);
    const second = await post(
      '/platform/idempotency/release',
      { idempotencyKey: key, ownerToken },
      auth,
    );
    expect(second.status).toBe(200);
    expect(second.json.status).toBe('already-released');
  });
});
