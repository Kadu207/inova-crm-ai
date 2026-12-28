import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GoneException,
  HttpException,
  HttpStatus,
  Injectable,
  Optional,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { Prisma, UserRole } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { resolveJwtSecret } from '../auth/jwt-secret';

/**
 * Spec 061 fatia 1 — núcleo de idempotência por tentativa (classe C/B).
 *
 * Desenho (obrigatório na spec):
 * - Claim + domínio + outbox na MESMA transação Postgres. Não há janela
 *   "gravou a chave, caiu antes de gravar a resposta": ou tudo commita
 *   (registro `completed` + efeito) ou nada commita (retry reexecuta).
 * - Concorrência arbitrada pelo INSERT unique do escopo
 *   (tenant + ator + operation_id + chave); o perdedor lê o vencedor com
 *   SELECT ... FOR UPDATE — como claim e conclusão são a mesma transação,
 *   ele espera o commit e replaya, sem duplicar efeito.
 * - Fingerprint HMAC canonicalizado (IDs do path entram no payload);
 *   mesma chave com payload divergente = 422, sem executar.
 * - Replay relê o recurso sob a autorização ATUAL (callback da rota);
 *   snapshot só guarda metadado mínimo sem PII quando reconstruir exige.
 * - Erro determinístico (4xx) do handler faz rollback da transação
 *   inteira, inclusive do claim: a chave é liberada e o retry reexecuta
 *   e refalha igual. Nunca gravamos 500 como `completed`.
 * - TTL: 7 dias autenticado, 48h público. Lease de `in_progress` 3 min
 *   com fencing por owner_token (takeover de dono zumbi; conclusão de
 *   dono antigo é rejeitada).
 *
 * Rollout: o frontend ainda não gera a chave. Sem `Idempotency-Key` a
 * operação executa transacionalmente (a corrida de saldo/agenda é
 * fechada por lock de linha/advisory), mas sem dedup de retry. Ligar
 * IDEMPOTENCY_REQUIRE_KEY=true quando os clientes enviarem a chave
 * torna a ausência 400 fail-closed (classe C da spec).
 */

export type IdempotencyActorType = 'user' | 'public' | 'platform' | 'token';

export const IDEMPOTENCY_TTL_AUTHENTICATED_MS = 7 * 24 * 60 * 60_000;
export const IDEMPOTENCY_TTL_PUBLIC_MS = 48 * 60 * 60_000;
export const IDEMPOTENCY_LEASE_MS = 3 * 60_000;

export interface IdempotencyRecordRow {
  id: string;
  tenant_id: string;
  actor_type: string;
  actor_id: string;
  operation_id: string;
  idempotency_key: string;
  request_fingerprint: string;
  state: 'in_progress' | 'completed' | 'failed';
  owner_token: string;
  attempt_count: number;
  response_status: number | null;
  resource_type: string | null;
  resource_id: string | null;
  response_snapshot: Record<string, unknown> | null;
  lease_expires_at: Date | null;
  expires_at: Date;
  completed_at: Date | null;
}

export interface IdempotentOutcome<T> {
  result: T;
  status: number;
  resourceType?: string;
  resourceId?: string;
  /** Metadado mínimo SEM PII/segredo, só quando o replay precisa dele. */
  snapshot?: Record<string, unknown> | null;
}

export interface ExecuteIdempotentOptions<T> {
  tenantId: string;
  actorType: IdempotencyActorType;
  /** user id, ou superfície pública (ex.: 'public-booking'). Nunca IP. */
  actorId?: string;
  /** operation_id estável da matriz da spec 061 (não URL crua). */
  operationId: string;
  key?: string;
  /** Payload canonicalizado p/ fingerprint; inclua IDs do path. */
  fingerprintPayload: unknown;
  ttlMs?: number;
  now?: Date;
  execute: (tx: Prisma.TransactionClient) => Promise<IdempotentOutcome<T>>;
  replay: (tx: Prisma.TransactionClient, record: IdempotencyRecordRow) => Promise<T>;
  /** Reautorização atual antes do replay (papel/ativo/visibilidade). */
  authorizeReplay?: (tx: Prisma.TransactionClient, record: IdempotencyRecordRow) => Promise<void>;
}

export interface IdempotentResult<T> {
  result: T;
  replayed: boolean;
  status: number;
  /** Snapshot gravado (replay) ou produzido (execução), sem PII/segredo. */
  snapshot?: Record<string, unknown> | null;
}

/** 409 com Retry-After (o filtro HTTP traduz para o header). */
export class IdempotencyInProgressException extends HttpException {
  constructor(readonly retryAfterSeconds: number) {
    super(
      {
        statusCode: HttpStatus.CONFLICT,
        error: 'Conflict',
        message: 'Operação com esta Idempotency-Key ainda em andamento; tente de novo.',
        retryAfterSeconds,
      },
      HttpStatus.CONFLICT,
    );
  }
}

const KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{21,127}$/;

/** Chave do cliente é entrada não confiável: formato/entropia validados. */
export function assertValidIdempotencyKey(key: string): void {
  if (!KEY_PATTERN.test(key)) {
    throw new BadRequestException(
      'Idempotency-Key inválida: use UUID ou token opaco de 22 a 128 caracteres.',
    );
  }
}

/** JSON canonicalizado: chaves ordenadas, undefined fora, Date em ISO. */
export function canonicalize(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (typeof value === 'number' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'bigint') return JSON.stringify(value.toString());
  if (Array.isArray(value)) return `[${value.map((v) => canonicalize(v)).join(',')}]`;
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    // Prisma.Decimal e afins: valor monetário pela string exata.
    if (typeof record.toFixed === 'function' && 'd' in record && 'e' in record && 's' in record) {
      return JSON.stringify((record as { toString(): string }).toString());
    }
    const keys = Object.keys(record)
      .filter((k) => record[k] !== undefined)
      .sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalize(record[k])}`).join(',')}}`;
  }
  return JSON.stringify(String(value));
}

function fingerprintPepper(config?: ConfigService): string {
  const get = (key: string) => config?.get<string>(key) ?? process.env[key];
  const dedicated = get('IDEMPOTENCY_FINGERPRINT_PEPPER')?.trim();
  if (dedicated) return dedicated;
  // Sem segredo novo no deploy: deriva do JWT_SECRET (já obrigatório e
  // forte em produção). Rotacionar o JWT invalida fingerprints dentro do
  // TTL (replay vira 422); o pepper dedicado evita isso — ver .env.example.
  const jwtSecret = resolveJwtSecret({
    get: <T = string>(key: string, defaultValue?: T) => (get(key) as T | undefined) ?? defaultValue,
  });
  return createHmac('sha256', jwtSecret).update('idempotency-fingerprint-v1').digest('hex');
}

export function fingerprintPayload(payload: unknown, config?: ConfigService): string {
  return createHmac('sha256', fingerprintPepper(config))
    .update(canonicalize(payload))
    .digest('hex');
}

function fingerprintsEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

export function idempotencyKeyRequired(config?: ConfigService): boolean {
  const raw = config?.get<string>('IDEMPOTENCY_REQUIRE_KEY') ?? process.env.IDEMPOTENCY_REQUIRE_KEY;
  return raw?.trim().toLowerCase() === 'true';
}

/**
 * Reautorização de replay: papel e atividade lidos do banco AGORA, não do
 * token da tentativa original. Rebaixamento/desativação nega o replay.
 */
export async function assertCurrentActorRole(
  tx: Prisma.TransactionClient,
  tenantId: string,
  actorId: string,
  roles: UserRole[],
): Promise<void> {
  const user = await tx.user.findFirst({
    where: { id: actorId, tenantId },
    select: { role: true, isActive: true },
  });
  if (!user || !user.isActive) {
    throw new ForbiddenException('Ator não está mais ativo neste tenant');
  }
  if (user.role !== UserRole.SUPER_ADMIN && !roles.includes(user.role)) {
    throw new ForbiddenException('Insufficient permissions');
  }
}

/** Ator + chave da tentativa (spec 061). actorId ausente = api-token. */
export interface IdempotencyAttempt {
  actorId?: string;
  idempotencyKey?: string;
}

export interface ExecuteCreateOptions<T> {
  tenantId: string;
  attempt?: IdempotencyAttempt;
  /** operation_id estável da matriz da spec 061 (não URL crua). */
  operationId: string;
  resourceType: string;
  /** Payload canonicalizado p/ fingerprint; inclua IDs do path. */
  fingerprintPayload: unknown;
  /** Papéis aceitos no replay (reautorização atual). */
  replayRoles: UserRole[];
  /** Cria o recurso na transação do claim; devolve o recurso com id. */
  create: (tx: Prisma.TransactionClient) => Promise<T & { id: string }>;
  /** Relê o recurso no replay; null = expurgado (410). */
  reload: (tx: Prisma.TransactionClient, resourceId: string) => Promise<T | null>;
  /** Metadado mínimo SEM PII/segredo (ex.: eventos p/ re-despacho). */
  snapshot?: (created: T & { id: string }) => Record<string, unknown> | null;
}

/**
 * Criação classe C genérica (spec 061 fatia 3): claim + criação na mesma
 * transação, replay relendo o recurso sob autorização atual. Sem chave
 * (rollout) a criação ainda roda transacional; com
 * IDEMPOTENCY_REQUIRE_KEY=true a ausência é 400 fail-closed. Ator
 * api-token (sem user id) usa escopo próprio 'api-token' — nunca o
 * tenant nem IP como identidade.
 */
@Injectable()
export class IdempotencyService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly config?: ConfigService,
  ) {}

  async execute<T>(options: ExecuteIdempotentOptions<T>): Promise<IdempotentResult<T>> {
    const key = options.key?.trim() || undefined;
    if (!key) {
      if (idempotencyKeyRequired(this.config)) {
        throw new BadRequestException('Idempotency-Key obrigatória nesta operação');
      }
      // Sem chave (rollout): domínio ainda roda numa transação só.
      const outcome = await this.prisma.withTenant(options.tenantId, (tx) => options.execute(tx), {
        maxWait: 15_000,
        timeout: 30_000,
      });
      return {
        result: outcome.result,
        replayed: false,
        status: outcome.status,
        snapshot: outcome.snapshot ?? null,
      };
    }

    assertValidIdempotencyKey(key);
    if (!options.actorId) {
      throw new BadRequestException('Ator não identificado para Idempotency-Key');
    }
    const actorId = options.actorId;
    const fingerprint = fingerprintPayload(
      { operationId: options.operationId, payload: options.fingerprintPayload },
      this.config,
    );
    const ttlMs =
      options.ttlMs ??
      (options.actorType === 'public'
        ? IDEMPOTENCY_TTL_PUBLIC_MS
        : IDEMPOTENCY_TTL_AUTHENTICATED_MS);

    return this.prisma.withTenant(
      options.tenantId,
      async (tx) => {
        // Bounded loop: só repete quando um registro expirado é removido.
        for (let attempt = 0; attempt < 3; attempt += 1) {
          const now = options.now ?? new Date();
          const ownerToken = randomUUID();
          const inserted = await tx.$queryRaw<{ id: string }[]>`
            INSERT INTO idempotency_records (
              id, tenant_id, actor_type, actor_id, operation_id,
              idempotency_key, request_fingerprint, state, owner_token,
              attempt_count, lease_expires_at, expires_at, created_at, updated_at
            ) VALUES (
              ${randomUUID()}, ${options.tenantId}, ${options.actorType}, ${actorId},
              ${options.operationId}, ${key}, ${fingerprint}, 'in_progress',
              ${ownerToken}, 1, ${new Date(now.getTime() + IDEMPOTENCY_LEASE_MS)},
              ${new Date(now.getTime() + ttlMs)}, ${now}, ${now}
            )
            ON CONFLICT (tenant_id, actor_type, actor_id, operation_id, idempotency_key)
            DO NOTHING
            RETURNING id
          `;

          if (inserted.length === 1) {
            return this.runAndComplete(tx, options, inserted[0].id, ownerToken, now);
          }

          const rows = await tx.$queryRaw<IdempotencyRecordRow[]>`
            SELECT * FROM idempotency_records
            WHERE tenant_id = ${options.tenantId}
              AND actor_type = ${options.actorType}
              AND actor_id = ${actorId}
              AND operation_id = ${options.operationId}
              AND idempotency_key = ${key}
            FOR UPDATE
          `;
          const record = rows[0];
          if (!record) {
            // Vencedor fez rollback entre o INSERT e o SELECT: tenta de novo.
            continue;
          }
          // Expiração antes do fingerprint: após o TTL a chave está livre
          // inclusive para payload diferente.
          if (new Date(record.expires_at).getTime() <= now.getTime()) {
            await tx.$executeRaw`
              DELETE FROM idempotency_records
              WHERE id = ${record.id} AND tenant_id = ${options.tenantId}
            `;
            continue;
          }
          if (!fingerprintsEqual(record.request_fingerprint, fingerprint)) {
            throw new UnprocessableEntityException(
              'Idempotency-Key já usada com payload diferente nesta operação',
            );
          }
          if (record.state === 'completed') {
            await options.authorizeReplay?.(tx, record);
            const result = await options.replay(tx, record);
            return {
              result,
              replayed: true,
              status: record.response_status ?? 200,
              snapshot: record.response_snapshot,
            };
          }
          const leaseExpired =
            !record.lease_expires_at ||
            new Date(record.lease_expires_at).getTime() <= now.getTime();
          if (record.state === 'in_progress' && !leaseExpired) {
            const retryAfter = Math.max(
              1,
              Math.ceil(
                (new Date(record.lease_expires_at as Date).getTime() - now.getTime()) / 1000,
              ),
            );
            throw new IdempotencyInProgressException(retryAfter);
          }
          // failed ou in_progress com lease vencido: takeover com fencing.
          const takeover = await tx.$executeRaw`
            UPDATE idempotency_records
            SET owner_token = ${ownerToken}, state = 'in_progress',
                attempt_count = attempt_count + 1,
                lease_expires_at = ${new Date(now.getTime() + IDEMPOTENCY_LEASE_MS)},
                updated_at = ${now}
            WHERE id = ${record.id} AND tenant_id = ${options.tenantId}
              AND owner_token = ${record.owner_token}
          `;
          if (takeover !== 1) {
            throw new ConflictException('Idempotency-Key em disputa; tente de novo.');
          }
          return this.runAndComplete(tx, options, record.id, ownerToken, now);
        }
        throw new ConflictException('Idempotency-Key em disputa; tente de novo.');
      },
      { maxWait: 15_000, timeout: 30_000 },
    );
  }

  async executeCreate<T>(options: ExecuteCreateOptions<T>): Promise<IdempotentResult<T>> {
    const actorId = options.attempt?.actorId ?? 'api-token';
    return this.execute<T>({
      tenantId: options.tenantId,
      actorType: 'user',
      actorId,
      operationId: options.operationId,
      key: options.attempt?.idempotencyKey,
      fingerprintPayload: options.fingerprintPayload,
      execute: async (tx) => {
        const created = await options.create(tx);
        return {
          result: created,
          status: 201,
          resourceType: options.resourceType,
          resourceId: created.id,
          snapshot: options.snapshot?.(created) ?? null,
        };
      },
      authorizeReplay: async (tx) => {
        // replayRoles vazio = ator de plataforma (webhook), sem usuário
        // para reautorizar; a assinatura já foi validada na borda.
        if (options.attempt?.actorId && options.replayRoles.length > 0) {
          await assertCurrentActorRole(
            tx,
            options.tenantId,
            options.attempt.actorId,
            options.replayRoles,
          );
        }
      },
      replay: async (tx, record) => {
        const found = record.resource_id ? await options.reload(tx, record.resource_id) : null;
        if (!found) throw new GoneException('Recurso criado nesta tentativa não existe mais');
        return found;
      },
    });
  }

  private async runAndComplete<T>(
    tx: Prisma.TransactionClient,
    options: ExecuteIdempotentOptions<T>,
    recordId: string,
    ownerToken: string,
    now: Date,
  ): Promise<IdempotentResult<T>> {
    const outcome = await options.execute(tx);
    const completed = await tx.$executeRaw`
      UPDATE idempotency_records
      SET state = 'completed', response_status = ${outcome.status},
          resource_type = ${outcome.resourceType ?? null},
          resource_id = ${outcome.resourceId ?? null},
          response_snapshot = ${outcome.snapshot ? JSON.stringify(outcome.snapshot) : null}::jsonb,
          completed_at = ${now}, lease_expires_at = NULL, updated_at = ${now}
      WHERE id = ${recordId} AND tenant_id = ${options.tenantId}
        AND owner_token = ${ownerToken} AND state = 'in_progress'
    `;
    if (completed !== 1) {
      // Dono zumbi: outro takeover assumiu; nada desta transação commita.
      throw new ConflictException('Idempotency-Key assumida por outra tentativa; tente de novo.');
    }
    return {
      result: outcome.result,
      replayed: false,
      status: outcome.status,
      snapshot: outcome.snapshot ?? null,
    };
  }
}
