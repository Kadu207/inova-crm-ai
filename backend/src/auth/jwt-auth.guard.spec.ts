import { UnauthorizedException, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { ExecutionContext } from '@nestjs/common/interfaces';
import { UserRole } from '../generated/prisma/client';
import { JwtAuthGuard } from './jwt-auth.guard';
import { IS_PUBLIC_KEY, PLATFORM_API_KEY } from '../common/constants';

describe('JwtAuthGuard', () => {
  let guard: JwtAuthGuard;
  let reflector: Reflector;
  let config: { get: jest.Mock };

  const createContext = (req: Record<string, unknown>): ExecutionContext =>
    ({
      getHandler: () => ({}),
      getClass: () => ({}),
      switchToHttp: () => ({
        getRequest: () => req,
      }),
    }) as ExecutionContext;

  beforeEach(() => {
    reflector = new Reflector();
    config = {
      get: jest.fn((key: string, def?: string) => {
        if (key === 'API_TOKEN') return 'test-api-token-0123456789abcdef0123456789';
        if (key === 'N8N_API_TOKEN') return 'test-n8n-token-0123456789abcdef0123456789';
        return def;
      }),
    };
    guard = new JwtAuthGuard(reflector, config as unknown as ConfigService);
    jest.spyOn(reflector, 'getAllAndOverride').mockImplementation((key) => {
      if (key === IS_PUBLIC_KEY) return false;
      if (key === PLATFORM_API_KEY) return false;
      return undefined;
    });
  });

  it('allows API_TOKEN on PlatformApi without x-tenant-id', () => {
    jest.spyOn(reflector, 'getAllAndOverride').mockImplementation((key) => {
      if (key === IS_PUBLIC_KEY) return false;
      if (key === PLATFORM_API_KEY) return true;
      return undefined;
    });
    const req: Record<string, unknown> = {
      headers: { authorization: 'Bearer test-api-token-0123456789abcdef0123456789' },
    };
    expect(guard.canActivate(createContext(req))).toBe(true);
    expect(req.user).toMatchObject({
      sub: 'api-token',
      role: UserRole.SUPER_ADMIN,
    });
  });

  it('rejects human JWT on PlatformApi (F-10)', () => {
    jest.spyOn(reflector, 'getAllAndOverride').mockImplementation((key) => {
      if (key === IS_PUBLIC_KEY) return false;
      if (key === PLATFORM_API_KEY) return true;
      return undefined;
    });
    const req = {
      headers: { authorization: 'Bearer eyJhbGciOiJIUzI1NiJ9.e30.sig' },
    };
    expect(() => guard.canActivate(createContext(req))).toThrow(UnauthorizedException);
  });

  it('rejects missing Authorization on PlatformApi', () => {
    jest.spyOn(reflector, 'getAllAndOverride').mockImplementation((key) => {
      if (key === IS_PUBLIC_KEY) return false;
      if (key === PLATFORM_API_KEY) return true;
      return undefined;
    });
    const req = { headers: {} };
    expect(() => guard.canActivate(createContext(req))).toThrow(UnauthorizedException);
  });

  it('denies API_TOKEN on non-platform routes (scoped token)', () => {
    const req = {
      method: 'POST',
      url: '/api/v1/leads/inbound',
      headers: { authorization: 'Bearer test-api-token-0123456789abcdef0123456789' },
      tenantId: 'tenant-1',
    };
    expect(() => guard.canActivate(createContext(req))).toThrow(ForbiddenException);
  });

  it('allows N8N_API_TOKEN only on Chatwoot ingestion routes', () => {
    const req: Record<string, unknown> = {
      method: 'POST',
      url: '/api/v1/leads/inbound',
      headers: { authorization: 'Bearer test-n8n-token-0123456789abcdef0123456789' },
      tenantId: 'tenant-1',
    };
    expect(guard.canActivate(createContext(req))).toBe(true);
    expect(req.user).toMatchObject({ sub: 'n8n-service', role: UserRole.SALES });
  });

  it('denies N8N_API_TOKEN on any other route, including platform', () => {
    for (const url of ['/api/v1/lgpd/purge', '/api/v1/leads', '/api/v1/users']) {
      const req = {
        method: 'POST',
        url,
        headers: { authorization: 'Bearer test-n8n-token-0123456789abcdef0123456789' },
        tenantId: 'tenant-1',
      };
      expect(() => guard.canActivate(createContext(req))).toThrow(ForbiddenException);
    }
  });

  it('requires tenant context for N8N_API_TOKEN', () => {
    const req = {
      method: 'POST',
      url: '/api/v1/conversations/sync',
      headers: { authorization: 'Bearer test-n8n-token-0123456789abcdef0123456789' },
    };
    expect(() => guard.canActivate(createContext(req))).toThrow(ForbiddenException);
  });

  it('allows public routes without auth', () => {
    jest.spyOn(reflector, 'getAllAndOverride').mockImplementation((key) => {
      if (key === IS_PUBLIC_KEY) return true;
      return undefined;
    });
    const req = { headers: {} };
    expect(guard.canActivate(createContext(req))).toBe(true);
  });
});
