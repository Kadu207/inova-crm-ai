/**
 * Fake stateful da tabela `idempotency_records` (spec 061) para testes de
 * unidade: imita INSERT ... ON CONFLICT DO NOTHING, SELECT do vencedor,
 * DELETE de expirado, takeover com fencing e conclusão — só o SQL que o
 * IdempotencyService emite. A prova real (unique, RLS, corrida) é do
 * teste de integração com Postgres.
 */

export interface FakeIdempotencyRecord {
  id: string;
  tenant_id: string;
  actor_type: string;
  actor_id: string;
  operation_id: string;
  idempotency_key: string;
  request_fingerprint: string;
  state: string;
  owner_token: string;
  attempt_count: number;
  lease_expires_at: Date | null;
  expires_at: Date;
  response_status: number | null;
  resource_type: string | null;
  resource_id: string | null;
  response_snapshot: Record<string, unknown> | null;
}

export function fakeIdempotencyRaw(records: FakeIdempotencyRecord[]) {
  return {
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
          attempt_count: 1,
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
      // Lock de linha e demais raw: no-op no fake.
      return [];
    },
    $executeRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = strings.join('?');
      if (sql.includes('DELETE FROM idempotency_records')) {
        const [id, tenantId] = values as string[];
        const index = records.findIndex((r) => r.id === id && r.tenant_id === tenantId);
        if (index < 0) return 0;
        records.splice(index, 1);
        return 1;
      }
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
        row.response_snapshot = snapshot
          ? (JSON.parse(snapshot) as Record<string, unknown>)
          : null;
        row.lease_expires_at = null;
        return 1;
      }
      if (sql.includes('attempt_count = attempt_count + 1')) {
        const [ownerToken, lease, , recordId, tenantId, previousOwner] = values as [
          string,
          Date,
          Date,
          string,
          string,
          string,
        ];
        const row = records.find(
          (r) => r.id === recordId && r.tenant_id === tenantId && r.owner_token === previousOwner,
        );
        if (!row) return 0;
        row.owner_token = ownerToken;
        row.attempt_count += 1;
        row.lease_expires_at = lease;
        return 1;
      }
      return 1;
    },
  };
}
