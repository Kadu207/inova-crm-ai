import { UnauthorizedException, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { ExecutionContext } from '@nestjs/common/interfaces';
import { UserRole } from '../generated/prisma/client';
import { JwtAuthGuard } from './jwt-auth.guard';
import { createHmac } from 'node:crypto';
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
        if (key === 'N8N_CRON_API_TOKEN') return 'test-cron-token-0123456789abcdef0123456789';
        if (key === 'CHATWOOT_LEAD_WEBHOOK_SECRET') return 'lead-secret-test';
        if (key === 'CHATWOOT_SYNC_WEBHOOK_SECRET') return 'sync-secret-test';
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

  // Spec 059 (c): token cron escopado
  it('allows N8N_CRON_API_TOKEN only on lgpd/sla cron routes', () => {
    jest.spyOn(reflector, 'getAllAndOverride').mockImplementation((key) => {
      if (key === IS_PUBLIC_KEY) return false;
      if (key === PLATFORM_API_KEY) return true;
      return undefined;
    });
    for (const url of ['/api/v1/lgpd/purge', '/api/v1/opportunities/sla/check-all']) {
      const req: Record<string, unknown> = {
        method: 'POST',
        url,
        headers: { authorization: 'Bearer test-cron-token-0123456789abcdef0123456789' },
      };
      expect(guard.canActivate(createContext(req))).toBe(true);
      expect(req.user).toMatchObject({ sub: 'n8n-cron' });
    }
  });

  it('denies N8N_CRON_API_TOKEN on other routes', () => {
    jest.spyOn(reflector, 'getAllAndOverride').mockImplementation((key) => {
      if (key === IS_PUBLIC_KEY) return false;
      if (key === PLATFORM_API_KEY) return true;
      return undefined;
    });
    const req = {
      method: 'POST',
      url: '/api/v1/platform/tenants',
      headers: { authorization: 'Bearer test-cron-token-0123456789abcdef0123456789' },
    };
    expect(() => guard.canActivate(createContext(req))).toThrow(ForbiddenException);
  });

  // Spec 059 (b): HMAC do Chatwoot no backend
  const signedReq = (secret: string, tsOffset = 0, bodyEvent = 'message_created') => {
    const raw = JSON.stringify({
      event: 'message_created',
      account: { id: 1 },
      conversation: { id: 42 },
    });
    const ts = String(Math.floor(Date.now() / 1000) + tsOffset);
    const sig =
      'sha256=' + createHmac('sha256', secret).update(`${ts}.`).update(raw).digest('hex');
    return {
      method: 'POST',
      url: '/api/v1/leads/inbound',
      tenantId: 'tenant-1',
      body: { event: bodyEvent, accountId: 1, conversationId: 42 },
      headers: {
        authorization: 'Bearer test-n8n-token-0123456789abcdef0123456789',
        'x-chatwoot-signature': sig,
        'x-chatwoot-timestamp': ts,
        'x-chatwoot-raw-body-base64': Buffer.from(raw).toString('base64'),
      },
    };
  };

  it('accepts valid Chatwoot HMAC on lead inbound', () => {
    expect(guard.canActivate(createContext(signedReq('lead-secret-test')))).toBe(true);
  });

  it('rejects HMAC signed with the other channel secret', () => {
    expect(() => guard.canActivate(createContext(signedReq('sync-secret-test')))).toThrow(
      UnauthorizedException,
    );
  });

  it('rejects expired Chatwoot timestamp', () => {
    expect(() => guard.canActivate(createContext(signedReq('lead-secret-test', -3600)))).toThrow(
      UnauthorizedException,
    );
  });

  it('rejects payload that does not match signed body', () => {
    expect(() =>
      guard.canActivate(createContext(signedReq('lead-secret-test', 0, 'other_event'))),
    ).toThrow(UnauthorizedException);
  });

  // Spec 063: conversation_updated traz id da conversa no topo, sem conversation.id
  const signedSyncReq = (bodyConversationId: unknown) => {
    const raw = JSON.stringify({ event: 'conversation_updated', id: 416, account_id: 1 });
    const ts = String(Math.floor(Date.now() / 1000));
    const sig =
      'sha256=' +
      createHmac('sha256', 'sync-secret-test').update(`${ts}.`).update(raw).digest('hex');
    return {
      method: 'POST',
      url: '/api/v1/conversations/sync',
      tenantId: 'tenant-1',
      body: { event: 'conversation_updated', accountId: 1, conversationId: bodyConversationId },
      headers: {
        authorization: 'Bearer test-n8n-token-0123456789abcdef0123456789',
        'x-chatwoot-signature': sig,
        'x-chatwoot-timestamp': ts,
        'x-chatwoot-raw-body-base64': Buffer.from(raw).toString('base64'),
      },
    };
  };

  it('accepts conversation_updated with top-level id and null conversationId (spec 063)', () => {
    expect(guard.canActivate(createContext(signedSyncReq(null)))).toBe(true);
    expect(guard.canActivate(createContext(signedSyncReq(416)))).toBe(true);
  });

  it('denies conversation_updated with mismatched conversationId (spec 063)', () => {
    expect(() => guard.canActivate(createContext(signedSyncReq(999)))).toThrow(
      UnauthorizedException,
    );
  });

  it('requires signature when CHATWOOT_HMAC_REQUIRED=true', () => {
    config.get.mockImplementation((key: string, def?: string) => {
      if (key === 'N8N_API_TOKEN') return 'test-n8n-token-0123456789abcdef0123456789';
      if (key === 'CHATWOOT_HMAC_REQUIRED') return 'true';
      return def;
    });
    const req = {
      method: 'POST',
      url: '/api/v1/leads/inbound',
      tenantId: 'tenant-1',
      headers: { authorization: 'Bearer test-n8n-token-0123456789abcdef0123456789' },
    };
    expect(() => guard.canActivate(createContext(req))).toThrow(UnauthorizedException);
  });

  // Spec 061 fatia 0: claim/release exige tenant da credencial
  it('denies API_TOKEN claim without tenant context (body does not supply it)', () => {
    jest.spyOn(reflector, 'getAllAndOverride').mockImplementation((key) => {
      if (key === IS_PUBLIC_KEY) return false;
      if (key === PLATFORM_API_KEY) return true;
      return undefined;
    });
    const req = {
      method: 'POST',
      url: '/api/v1/platform/idempotency/claim',
      headers: { authorization: 'Bearer test-api-token-0123456789abcdef0123456789' },
      body: { tenantId: 'tenant-1', idempotencyKey: 'k1' },
    };
    expect(() => guard.canActivate(createContext(req))).toThrow(ForbiddenException);
  });

  it('binds credential tenant to principal on claim/release', () => {
    jest.spyOn(reflector, 'getAllAndOverride').mockImplementation((key) => {
      if (key === IS_PUBLIC_KEY) return false;
      if (key === PLATFORM_API_KEY) return true;
      return undefined;
    });
    for (const url of [
      '/api/v1/platform/idempotency/claim',
      '/api/v1/platform/idempotency/release',
    ]) {
      const req: Record<string, unknown> = {
        method: 'POST',
        url,
        tenantId: 'tenant-1',
        headers: {
          authorization: 'Bearer test-api-token-0123456789abcdef0123456789',
          'x-tenant-id': 'tenant-1',
        },
      };
      expect(guard.canActivate(createContext(req))).toBe(true);
      expect(req.user).toMatchObject({ sub: 'api-token', tenantId: 'tenant-1' });
    }
  });
});
