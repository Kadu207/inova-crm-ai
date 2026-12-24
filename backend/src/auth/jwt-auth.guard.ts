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
import { timingSafeEqual } from 'node:crypto';
import { IS_PUBLIC_KEY, JwtPayload, PLATFORM_API_KEY, TENANT_HEADER } from '../common/constants';

/**
 * Service-token scopes (backend-enforced, deny by default):
 * - API_TOKEN: platform routes only (@PlatformApi), e.g. workers/cron.
 * - N8N_API_TOKEN: only the two Chatwoot ingestion routes below.
 * Neither token is a general-purpose ADMIN credential.
 */
const N8N_ALLOWED_ROUTES = new Set(['POST /leads/inbound', 'POST /conversations/sync']);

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
    }>();

    const auth = request.headers.authorization ?? '';
    const bearer = auth.startsWith('Bearer ') ? auth.slice('Bearer '.length) : '';

    if (bearer && tokenMatches(bearer, this.config.get<string>('API_TOKEN', ''))) {
      if (!isPlatformApi) {
        throw new ForbiddenException('API_TOKEN is scoped to platform routes only');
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
      request.user = {
        sub: 'n8n-service',
        email: 'n8n@system',
        tenantId,
        role: UserRole.SALES,
      };
      request.tenantId = tenantId;
      return true;
    }

    if (isPlatformApi) {
      throw new UnauthorizedException('Platform API requires API_TOKEN bearer');
    }

    return super.canActivate(context);
  }

  handleRequest<T>(err: Error | null, user: T): T {
    if (err || !user) {
      throw err ?? new UnauthorizedException('Authentication required');
    }
    return user;
  }
}
