import {
  Injectable,
  ExecutionContext,
  UnauthorizedException,
  ForbiddenException,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { Reflector } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { UserRole } from '../generated/prisma/client';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { IS_PUBLIC_KEY, JwtPayload, PLATFORM_API_KEY, TENANT_HEADER } from '../common/constants';

/**
 * Service-token scopes (backend-enforced, deny by default):
 * - API_TOKEN: platform routes only (@PlatformApi), e.g. workers/cron.
 * - N8N_API_TOKEN: only the two Chatwoot ingestion routes below.
 * Neither token is a general-purpose ADMIN credential.
 */
const N8N_ALLOWED_ROUTES = new Set(['POST /leads/inbound', 'POST /conversations/sync']);
// Spec 061 fatia 0: claim/release de plataforma exige tenant no contexto da
// credencial (x-tenant-id resolvido pelo middleware), nunca do corpo.
const PLATFORM_IDEMPOTENCY_ROUTES = new Set([
  'POST /platform/idempotency/claim',
  'POST /platform/idempotency/release',
]);
// Spec 059 (c): token cron do n8n, escopo mínimo — nunca API_TOKEN platform.
const N8N_CRON_ALLOWED_ROUTES = new Set([
  'POST /lgpd/purge',
  'POST /opportunities/sla/check-all',
]);
// Spec 059 (b): secret HMAC do Chatwoot por canal, verificado no backend.
const CHATWOOT_SECRET_BY_ROUTE: Record<string, string> = {
  'POST /leads/inbound': 'CHATWOOT_LEAD_WEBHOOK_SECRET',
  'POST /conversations/sync': 'CHATWOOT_SYNC_WEBHOOK_SECRET',
};

function tokenMatches(provided: string, expected: string): boolean {
  if (!expected || expected.length < 32) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

@Injectable()
export class JwtAuthGuard extends AuthGuard('jwt') {
  constructor(
    private readonly reflector: Reflector,
    private readonly config: ConfigService,
  ) {
    super();
  }

  canActivate(context: ExecutionContext) {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) {
      return true;
    }

    const isPlatformApi = this.reflector.getAllAndOverride<boolean>(PLATFORM_API_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    const request = context.switchToHttp().getRequest<{
      headers: Record<string, string | undefined>;
      user?: JwtPayload;
      tenantId?: string;
      method?: string;
      url?: string;
      originalUrl?: string;
      body?: Record<string, unknown>;
    }>();

    const auth = request.headers.authorization ?? '';
    const bearer = auth.startsWith('Bearer ') ? auth.slice('Bearer '.length) : '';

    if (bearer && tokenMatches(bearer, this.config.get<string>('API_TOKEN', ''))) {
      if (!isPlatformApi) {
        throw new ForbiddenException('API_TOKEN is scoped to platform routes only');
      }
      const rawPath = (request.originalUrl ?? request.url ?? '').split('?')[0];
      const path = rawPath.replace(/^\/api\/v1/, '');
      const route = `${(request.method ?? '').toUpperCase()} ${path}`;
      if (PLATFORM_IDEMPOTENCY_ROUTES.has(route)) {
        // Tenant da credencial: contexto resolvido pelo TenantMiddleware
        // (slug -> id). Sem contexto, fail-closed; o corpo não supre.
        const tenantId = request.tenantId;
        if (!tenantId) {
          throw new ForbiddenException('tenant context required for platform idempotency');
        }
        request.user = {
          sub: 'api-token',
          email: 'api-token@system',
          tenantId,
          role: UserRole.SUPER_ADMIN,
        };
        return true;
      }
      request.user = {
        sub: 'api-token',
        email: 'api-token@system',
        role: UserRole.SUPER_ADMIN,
      };
      return true;
    }

    if (bearer && tokenMatches(bearer, this.config.get<string>('N8N_API_TOKEN', ''))) {
      const rawPath = (request.originalUrl ?? request.url ?? '').split('?')[0];
      const path = rawPath.replace(/^\/api\/v1/, '');
      const route = `${(request.method ?? '').toUpperCase()} ${path}`;
      if (isPlatformApi || !N8N_ALLOWED_ROUTES.has(route)) {
        throw new ForbiddenException('N8N_API_TOKEN is scoped to Chatwoot ingestion routes only');
      }
      const headerTenant = request.headers[TENANT_HEADER] ?? request.headers['X-Tenant-Id'];
      const tenantId = request.tenantId ?? headerTenant;
      if (!tenantId) {
        throw new ForbiddenException('tenant context required when using N8N_API_TOKEN');
      }
      this.verifyChatwootHmac(route, request.headers, request.body);
      request.user = {
        sub: 'n8n-service',
        email: 'n8n@system',
        tenantId,
        role: UserRole.SALES,
      };
      request.tenantId = tenantId;
      return true;
    }

    if (bearer && tokenMatches(bearer, this.config.get<string>('N8N_CRON_API_TOKEN', ''))) {
      const rawPath = (request.originalUrl ?? request.url ?? '').split('?')[0];
      const path = rawPath.replace(/^\/api\/v1/, '');
      const route = `${(request.method ?? '').toUpperCase()} ${path}`;
      if (!isPlatformApi || !N8N_CRON_ALLOWED_ROUTES.has(route)) {
        throw new ForbiddenException('N8N_CRON_API_TOKEN is scoped to cron routes only');
      }
      request.user = {
        sub: 'n8n-cron',
        email: 'n8n-cron@system',
        role: UserRole.SUPER_ADMIN,
      };
      return true;
    }

    if (isPlatformApi) {
      throw new UnauthorizedException('Platform API requires API_TOKEN bearer');
    }

    return super.canActivate(context);
  }

  /**
   * Spec 059 (b): HMAC do Chatwoot verificado no backend. O n8n repassa o
   * corpo original assinado (base64) e os headers; secret nunca fica no n8n.
   * Assinatura presente é sempre validada; ausência só é aceita na transição
   * (CHATWOOT_HMAC_REQUIRED != 'true').
   */
  private verifyChatwootHmac(
    route: string,
    headers: Record<string, string | undefined>,
    body?: Record<string, unknown>,
  ): void {
    const secretKey = CHATWOOT_SECRET_BY_ROUTE[route];
    const signature = headers['x-chatwoot-signature'] ?? '';
    const required = this.config.get<string>('CHATWOOT_HMAC_REQUIRED', 'false') === 'true';
    if (!signature) {
      if (required) {
        throw new UnauthorizedException('Chatwoot webhook signature required');
      }
      return;
    }
    const secret = secretKey ? this.config.get<string>(secretKey, '') : '';
    const timestamp = headers['x-chatwoot-timestamp'] ?? '';
    const rawB64 = headers['x-chatwoot-raw-body-base64'] ?? '';
    if (!secret || !timestamp || !rawB64 || !signature.startsWith('sha256=')) {
      throw new UnauthorizedException('Invalid Chatwoot webhook signature');
    }
    const ts = Number(timestamp);
    if (!Number.isFinite(ts) || Math.abs(Math.floor(Date.now() / 1000) - ts) > 300) {
      throw new UnauthorizedException('Chatwoot webhook timestamp outside tolerance');
    }
    const raw = Buffer.from(rawB64, 'base64');
    const expected =
      'sha256=' +
      createHmac('sha256', secret).update(`${timestamp}.`).update(raw).digest('hex');
    const a = Buffer.from(signature);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      throw new UnauthorizedException('Invalid Chatwoot webhook signature');
    }
    // Amarra o payload transformado ao corpo assinado (identidade do evento).
    try {
      const signed = JSON.parse(raw.toString('utf8')) as Record<string, unknown>;
      const signedAccount = (signed.account as { id?: unknown } | undefined)?.id ?? signed.account_id;
      const signedConversation =
        (signed.conversation as { id?: unknown } | undefined)?.id ?? signed.id;
      if (body?.event !== undefined && signed.event !== undefined && body.event !== signed.event) {
        throw new UnauthorizedException('Chatwoot payload does not match signed body');
      }
      if (
        body?.accountId !== undefined &&
        signedAccount !== undefined &&
        Number(body.accountId) !== Number(signedAccount)
      ) {
        throw new UnauthorizedException('Chatwoot payload does not match signed body');
      }
      if (
        body?.conversationId != null &&
        signedConversation !== undefined &&
        Number(body.conversationId) !== Number(signedConversation)
      ) {
        throw new UnauthorizedException('Chatwoot payload does not match signed body');
      }
    } catch (err) {
      if (err instanceof UnauthorizedException) throw err;
      throw new UnauthorizedException('Invalid Chatwoot signed body');
    }
  }

  handleRequest<T>(err: Error | null, user: T): T {
    if (err || !user) {
      throw err ?? new UnauthorizedException('Authentication required');
    }
    return user;
  }
}
