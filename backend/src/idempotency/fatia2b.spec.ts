import { randomUUID } from 'node:crypto';
import { UnprocessableEntityException } from '@nestjs/common';
import { UserRole } from '../generated/prisma/client';
import { IdempotencyService } from './idempotency.service';

/**
 * Spec 061 fatia 2b/3 — executeCreate genérico (classe C) contra fake
 * stateful do claim: repetição com a mesma chave devolve o mesmo
 * recurso sem recriar, payload divergente é 422, ator/tenant diferentes
 * são escopos independentes. A prova com Postgres real (corrida, RLS)
 * fica no teste de integração gated.
 */

type RecordRow = {
  id: string;
  tenant_id: string;
  actor_type: string;
  actor_id: string;
  operation_id: string;
  idempotency_key: string;
  request_fingerprint: string;
  state: string;
  owner_token: string;
  lease_expires_at: Date;
  expires_at: Date;
  response_status: number | null;
  resource_type: string | null;
  resource_id: string | null;
  response_snapshot: Record<string, unknown> | null;
};

function makeFakePrisma() {
  const records: RecordRow[] = [];
  const resources = new Map<string, { id: string; name: string }>();
  const tx = {
    user: {
      findFirst: async () => ({ role: UserRole.ADMIN, isActive: true }),
    },
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = strings.join('?');
      if (sql.includes('INSERT INTO idempotency_records')) {
        const [
          id,
          tenantId,
          actorType,
          actorId,
          operationId,
          key,
          fingerprint,
          ownerToken,
          lease,
          expires,
        ] = values as [string, string, string, string, string, string, string, string, Date, Date];
        const exists = records.some(
          (r) =>
            r.tenant_id === tenantId &&
            r.actor_type === actorType &&
            r.actor_id === actorId &&
            r.operation_id === operationId &&
            r.idempotency_key === key,
        );
        if (exists) return [];
        records.push({
          id,
          tenant_id: tenantId,
          actor_type: actorType,
          actor_id: actorId,
          operation_id: operationId,
          idempotency_key: key,
          request_fingerprint: fingerprint,
          state: 'in_progress',
          owner_token: ownerToken,
          lease_expires_at: lease,
          expires_at: expires,
          response_status: null,
          resource_type: null,
          resource_id: null,
          response_snapshot: null,
        });
        return [{ id }];
      }
      if (sql.includes('SELECT * FROM idempotency_records')) {
        const [tenantId, actorType, actorId, operationId, key] = values as string[];
        return records.filter(
          (r) =>
            r.tenant_id === tenantId &&
            r.actor_type === actorType &&
            r.actor_id === actorId &&
            r.operation_id === operationId &&
            r.idempotency_key === key,
        );
      }
      return [];
    },
    $executeRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = strings.join('?');
      if (sql.includes("SET state = 'completed'")) {
        const [status, resourceType, resourceId, snapshot, , , recordId, tenantId, ownerToken] =
          values as [number, string, string, string | null, Date, Date, string, string, string];
        const row = records.find(
          (r) => r.id === recordId && r.tenant_id === tenantId && r.owner_token === ownerToken,
        );
        if (!row) return 0;
        row.state = 'completed';
        row.response_status = status;
        row.resource_type = resourceType;
        row.resource_id = resourceId;
        row.response_snapshot = snapshot ? (JSON.parse(snapshot) as Record<string, unknown>) : null;
        return 1;
      }
      return 1;
    },
  };
  const prisma = {
    withTenant: async (_tenantId: string, fn: (t: typeof tx) => Promise<unknown>) => fn(tx),
  };
  return { prisma, records, resources };
}

describe('Spec 061 fatia 3 — executeCreate (classe C genérica)', () => {
  it('repetição com a mesma chave devolve o mesmo recurso sem recriar', async () => {
    const { prisma, resources } = makeFakePrisma();
    const service = new IdempotencyService(prisma as never);
    const key = randomUUID();
    let creates = 0;
    const attempt = () =>
      service.executeCreate<{ id: string; name: string }>({
        tenantId: 't1',
        attempt: { actorId: 'u1', idempotencyKey: key },
        operationId: 'contact.create',
        resourceType: 'contact',
        fingerprintPayload: { name: 'Maria' },
        replayRoles: [UserRole.ADMIN, UserRole.MANAGER, UserRole.SALES],
        create: async () => {
          creates += 1;
          const row = { id: `c-${creates}`, name: 'Maria' };
          resources.set(row.id, row);
          return row;
        },
        reload: async (_tx, id) => resources.get(id) ?? null,
      });
    const first = await attempt();
    const second = await attempt();
    expect(first.replayed).toBe(false);
    expect(second.replayed).toBe(true);
    expect(second.result.id).toBe(first.result.id);
    expect(second.status).toBe(201);
    expect(creates).toBe(1);
  });

  it('mesma chave com payload divergente é 422 e não cria', async () => {
    const { prisma, resources } = makeFakePrisma();
    const service = new IdempotencyService(prisma as never);
    const key = randomUUID();
    let creates = 0;
    const run = (name: string) =>
      service.executeCreate<{ id: string; name: string }>({
        tenantId: 't1',
        attempt: { actorId: 'u1', idempotencyKey: key },
        operationId: 'contact.create',
        resourceType: 'contact',
        fingerprintPayload: { name },
        replayRoles: [UserRole.ADMIN],
        create: async () => {
          creates += 1;
          const row = { id: `c-${creates}`, name };
          resources.set(row.id, row);
          return row;
        },
        reload: async (_tx, id) => resources.get(id) ?? null,
      });
    await run('Maria');
    await expect(run('João')).rejects.toThrow(UnprocessableEntityException);
    expect(creates).toBe(1);
  });

  it('outro ator ou outro tenant com a mesma chave é tentativa independente', async () => {
    const { prisma, resources } = makeFakePrisma();
    const service = new IdempotencyService(prisma as never);
    const key = randomUUID();
    let creates = 0;
    const run = (tenantId: string, actorId: string) =>
      service.executeCreate<{ id: string; name: string }>({
        tenantId,
        attempt: { actorId, idempotencyKey: key },
        operationId: 'contact.create',
        resourceType: 'contact',
        fingerprintPayload: { name: 'Maria' },
        replayRoles: [UserRole.ADMIN],
        create: async () => {
          creates += 1;
          const row = { id: `c-${creates}`, name: 'Maria' };
          resources.set(row.id, row);
          return row;
        },
        reload: async (_tx, id) => resources.get(id) ?? null,
      });
    const a = await run('t1', 'u1');
    const b = await run('t1', 'u2');
    const c = await run('t2', 'u1');
    expect(new Set([a.result.id, b.result.id, c.result.id]).size).toBe(3);
    expect(creates).toBe(3);
  });

  it('sem chave (rollout) cria transacional sem dedup de retry', async () => {
    const { prisma, resources } = makeFakePrisma();
    const service = new IdempotencyService(prisma as never);
    let creates = 0;
    const run = () =>
      service.executeCreate<{ id: string; name: string }>({
        tenantId: 't1',
        attempt: { actorId: 'u1' },
        operationId: 'contact.create',
        resourceType: 'contact',
        fingerprintPayload: { name: 'Maria' },
        replayRoles: [UserRole.ADMIN],
        create: async () => {
          creates += 1;
          const row = { id: `c-${creates}`, name: 'Maria' };
          resources.set(row.id, row);
          return row;
        },
        reload: async (_tx, id) => resources.get(id) ?? null,
      });
    await run();
    await run();
    expect(creates).toBe(2);
  });
});
