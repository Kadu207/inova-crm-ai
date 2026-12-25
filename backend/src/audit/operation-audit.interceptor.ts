import {
  CallHandler,
  ExecutionContext,
  HttpException,
  Injectable,
  Logger,
  NestInterceptor,
} from '@nestjs/common';
import { Observable, catchError, from, map, mergeMap, throwError } from 'rxjs';
import { AuditAction } from '../generated/prisma/client';
import { runWithTenant } from '../tenancy/tenant-context';
import { AuditService, AuditSource } from './audit.service';

/**
 * Spec 051 — auditoria completa das operações do CRM e do slatec.
 *
 * Toda escrita autenticada (POST/PUT/PATCH/DELETE) com usuário e tenant gera
 * um AuditLog com ator, entidade, origem (crm|slatec), resultado e IP.
 * Nunca grava corpo, query string, senha ou token. Falha ao gravar não
 * quebra a operação. Login/refresh/webhook ficam fora: login e webhook já
 * têm registro próprio; refresh é rotação de token (ruído).
 */

const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const SKIP_PATHS = [/\/auth\/login$/, /\/auth\/refresh$/, /\/audit(\/|$)/];
const FIELD_ROUTE = /\/calendar\/events\/[^/]+\/field(\/|$)/;
export const TECHNICIAN_HOST = 'slatec.inovatitech.com.br';

interface AuditRequest {
  method?: string;
  originalUrl?: string;
  url?: string;
  params?: Record<string, string | undefined>;
  ip?: string;
  headers?: Record<string, string | string[] | undefined>;
  tenantId?: string;
  user?: { sub?: string; tenantId?: string; role?: string };
}

function headerValue(req: AuditRequest, name: string): string | undefined {
  const raw = req.headers?.[name];
  return Array.isArray(raw) ? raw[0] : raw;
}

function hostOf(value: string | undefined): string | null {
  if (!value) return null;
  try {
    return new URL(value).hostname.toLowerCase();
  } catch {
    return value.split(':')[0].trim().toLowerCase() || null;
  }
}

export function auditSourceFor(req: AuditRequest, path: string): AuditSource {
  const originHost = hostOf(headerValue(req, 'origin') ?? headerValue(req, 'referer'));
  if (originHost === TECHNICIAN_HOST || FIELD_ROUTE.test(path)) return 'slatec';
  return 'crm';
}

function actionFor(method: string, path: string): AuditAction {
  if (/\/export(\/|$)/.test(path)) return AuditAction.EXPORT;
  if (method === 'DELETE') return AuditAction.DELETE;
  if (method === 'PUT' || method === 'PATCH') return AuditAction.UPDATE;
  return AuditAction.CREATE;
}

function entityTypeFor(path: string): string {
  const segments = path.split('/').filter(Boolean);
  const apiIndex = segments.indexOf('v1');
  const first = apiIndex >= 0 ? segments[apiIndex + 1] : segments[0];
  return first ?? 'unknown';
}

function entityIdFor(req: AuditRequest, result: unknown): string | undefined {
  const params = req.params ?? {};
  for (const key of ['id', 'eventId', 'userId', 'leadId', 'companyId']) {
    if (params[key]) return params[key];
  }
  const firstParam = Object.values(params).find(Boolean);
  if (firstParam) return firstParam;
  if (result && typeof result === 'object' && 'id' in result) {
    const id = (result as { id?: unknown }).id;
    if (typeof id === 'string' && id) return id;
  }
  return undefined;
}

@Injectable()
export class OperationAuditInterceptor implements NestInterceptor {
  private readonly logger = new Logger(OperationAuditInterceptor.name);

  constructor(private readonly audit: AuditService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = context.switchToHttp().getRequest<AuditRequest>();
    const method = (req.method ?? '').toUpperCase();
    const path = (req.originalUrl ?? req.url ?? '').split('?')[0];
    const tenantId = req.tenantId ?? req.user?.tenantId;
    const userId = req.user?.sub;

    if (
      !WRITE_METHODS.has(method) ||
      !tenantId ||
      !userId ||
      SKIP_PATHS.some((pattern) => pattern.test(path))
    ) {
      return next.handle();
    }

    const record = async (status: number, outcome: 'success' | 'error', result?: unknown) => {
      try {
        await runWithTenant(tenantId, () =>
          this.audit.log({
            tenantId,
            userId,
            action: actionFor(method, path),
            entityType: entityTypeFor(path),
            entityId: entityIdFor(req, result),
            ipAddress: req.ip,
            metadata: {
              kind: 'operation',
              source: auditSourceFor(req, path),
              method,
              path,
              status,
              outcome,
              role: req.user?.role,
            },
          }),
        );
      } catch (error) {
        // Auditoria nunca derruba a operação do usuário.
        this.logger.warn(
          `operation audit failed method=${method} path=${path}: ${
            error instanceof Error ? error.message : 'unknown'
          }`,
        );
      }
    };

    return next.handle().pipe(
      mergeMap((result) =>
        from(
          record(
            context.switchToHttp().getResponse<{ statusCode?: number }>().statusCode ?? 200,
            'success',
            result,
          ),
        ).pipe(map(() => result)),
      ),
      catchError((error: unknown) => {
        const status = error instanceof HttpException ? error.getStatus() : 500;
        return from(record(status, 'error')).pipe(mergeMap(() => throwError(() => error)));
      }),
    );
  }
}
