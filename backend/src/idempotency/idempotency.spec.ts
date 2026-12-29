import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { randomUUID } from 'node:crypto';
import {
  assertValidIdempotencyKey,
  canonicalize,
  fingerprintPayload,
  IdempotencyInProgressException,
  IdempotencyService,
} from './idempotency.service';
import { RolesGuard } from '../auth/roles.guard';
import { HttpExceptionFilter } from '../common/filters/http-exception.filter';
import { UserRole } from '../generated/prisma/client';

describe('Spec 061 fatia 1 — núcleo de idempotência (unidade)', () => {
  it('canonicaliza payload independente da ordem das chaves', () => {
    expect(canonicalize({ b: 1, a: { d: [2, 3], c: 'x' } })).toBe(
      canonicalize({ a: { c: 'x', d: [2, 3] }, b: 1 }),
    );
    expect(canonicalize({ a: undefined, b: 1 })).toBe(canonicalize({ b: 1 }));
    expect(canonicalize({ a: 1 })).not.toBe(canonicalize({ a: 2 }));
  });

  it('fingerprint é estável p/ mesmo payload e muda com payload divergente', () => {
    const a = fingerprintPayload({ invoiceId: 'inv-1', dto: { amount: 400, method: 'CASH' } });
    const b = fingerprintPayload({ dto: { method: 'CASH', amount: 400 }, invoiceId: 'inv-1' });
    const c = fingerprintPayload({ invoiceId: 'inv-1', dto: { amount: 401, method: 'CASH' } });
    const d = fingerprintPayload({ invoiceId: 'inv-2', dto: { amount: 400, method: 'CASH' } });
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(a).not.toBe(d);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
  });

  it('valida formato/entropia da chave do cliente', () => {
    expect(() => assertValidIdempotencyKey(randomUUID())).not.toThrow();
    expect(() => assertValidIdempotencyKey('curta')).toThrow(BadRequestException);
    expect(() => assertValidIdempotencyKey('chave com espacos e tamanho suficiente!!')).toThrow(
      BadRequestException,
    );
    expect(() => assertValidIdempotencyKey('a'.repeat(200))).toThrow(BadRequestException);
  });

  it('sem chave e IDEMPOTENCY_REQUIRE_KEY=true é 400 fail-closed', async () => {
    const previous = process.env.IDEMPOTENCY_REQUIRE_KEY;
    process.env.IDEMPOTENCY_REQUIRE_KEY = 'true';
    try {
      const service = new IdempotencyService({} as never);
      await expect(
        service.execute({
          tenantId: 't1',
          actorType: 'user',
          actorId: 'u1',
          operationId: 'finance.invoice.register-payment',
          fingerprintPayload: {},
          execute: async () => ({ result: 1, status: 201 }),
          replay: async () => 1,
        }),
      ).rejects.toThrow(BadRequestException);
    } finally {
      if (previous === undefined) delete process.env.IDEMPOTENCY_REQUIRE_KEY;
      else process.env.IDEMPOTENCY_REQUIRE_KEY = previous;
    }
  });

  it('chave sem ator identificado é recusada (escopo nunca compartilhado)', async () => {
    const service = new IdempotencyService({} as never);
    await expect(
      service.execute({
        tenantId: 't1',
        actorType: 'user',
        operationId: 'finance.invoice.register-payment',
        key: randomUUID(),
        fingerprintPayload: {},
        execute: async () => ({ result: 1, status: 201 }),
        replay: async () => 1,
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('409 em andamento carrega Retry-After no filtro HTTP', () => {
    const filter = new HttpExceptionFilter();
    const headers: Record<string, string> = {};
    let status = 0;
    const host = {
      switchToHttp: () => ({
        getResponse: () => ({
          setHeader: (k: string, v: string) => {
            headers[k] = v;
          },
          status: (s: number) => {
            status = s;
            return { json: () => undefined };
          },
        }),
        getRequest: () => ({ url: '/api/v1/invoices/x/payments', headers: {} }),
      }),
    };
    filter.catch(new IdempotencyInProgressException(7), host as never);
    expect(status).toBe(409);
    expect(headers['Retry-After']).toBe('7');
  });

  it('replay após rebaixamento é negado no guard direto da API', () => {
    // A rota de pagamento exige ADMIN; JwtStrategy relê o papel do banco a
    // cada requisição, então o replay de um rebaixado morre no RolesGuard
    // antes de chegar ao service (acesso negado direto na API).
    const reflector = {
      getAllAndOverride: (key: string) => (key === 'roles' ? [UserRole.ADMIN] : undefined),
    } as unknown as Reflector;
    const guard = new RolesGuard(reflector);
    const contextFor = (role: UserRole) =>
      ({
        getHandler: () => undefined,
        getClass: () => undefined,
        switchToHttp: () => ({ getRequest: () => ({ user: { role } }) }),
      }) as never;
    expect(guard.canActivate(contextFor(UserRole.ADMIN))).toBe(true);
    expect(() => guard.canActivate(contextFor(UserRole.MANAGER))).toThrow(ForbiddenException);
    expect(() => guard.canActivate(contextFor(UserRole.SUPPORT))).toThrow(ForbiddenException);
    expect(() => guard.canActivate(contextFor(UserRole.VIEWER))).toThrow(ForbiddenException);
  });
});
