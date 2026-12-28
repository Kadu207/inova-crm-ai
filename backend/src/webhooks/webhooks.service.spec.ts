import { ConflictException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { createHmac } from 'node:crypto';
import { WebhooksService, extractConfigSecret } from './webhooks.service';
import { AuditService } from '../audit/audit.service';
import { LeadsService } from '../leads/leads.service';
import { ConversationsService } from '../conversations/conversations.service';
import { TenantConfigService } from '../config/config.service';
import { PrismaService } from '../prisma/prisma.service';

interface InboundRow {
  id: string;
  tenantId: string;
  provider: string;
  eventId: string;
  state: string;
  ownerToken: string;
  attemptCount: number;
  leaseExpiresAt: Date | null;
  completedAt: Date | null;
}
function makeInboundFake() {
  const rows: InboundRow[] = [];
  let seq = 0;
  const match = (r: InboundRow, where: Record<string, unknown>): boolean =>
    Object.entries(where).every(([k, v]) => {
      if (k === 'OR') return (v as Record<string, unknown>[]).some((w) => match(r, w));
      const value = (r as unknown as Record<string, unknown>)[k];
      if (v !== null && typeof v === 'object' && !(v instanceof Date)) {
        const c = v as Record<string, unknown>;
        if ('lt' in c) return value instanceof Date && value.getTime() < (c.lt as Date).getTime();
        return false;
      }
      return value === v;
    });
  const apply = (r: InboundRow, data: Record<string, unknown>) => {
    for (const [k, v] of Object.entries(data)) {
      if (v !== null && typeof v === 'object' && !(v instanceof Date) && 'increment' in v) {
        (r as unknown as Record<string, number>)[k] += (v as { increment: number }).increment;
      } else (r as unknown as Record<string, unknown>)[k] = v;
    }
  };
  const prisma = {
    webhookInboundEvent: {
      create: jest.fn(
        async ({
          data,
        }: {
          data: Omit<InboundRow, 'id' | 'state' | 'attemptCount' | 'completedAt'>;
        }) => {
          if (
            rows.some(
              (r) =>
                r.tenantId === data.tenantId &&
                r.provider === data.provider &&
                r.eventId === data.eventId,
            )
          ) {
            const err = new Error('unique') as Error & { code: string };
            err.code = 'P2002';
            throw err;
          }
          const row: InboundRow = {
            ...data,
            id: `in-${++seq}`,
            state: 'processing',
            attemptCount: 1,
            completedAt: null,
          };
          rows.push(row);
          return row;
        },
      ),
      findFirst: jest.fn(
        async ({ where }: { where: Record<string, unknown> }) =>
          rows.find((r) => match(r, where)) ?? null,
      ),
      updateMany: jest.fn(
        async ({
          where,
          data,
        }: {
          where: Record<string, unknown>;
          data: Record<string, unknown>;
        }) => {
          let count = 0;
          for (const r of rows)
            if (match(r, where)) {
              apply(r, data);
              count++;
            }
          return { count };
        },
      ),
      deleteMany: jest.fn(async ({ where }: { where: Record<string, unknown> }) => {
        const before = rows.length;
        for (let i = rows.length - 1; i >= 0; i--) if (match(rows[i], where)) rows.splice(i, 1);
        return { count: before - rows.length };
      }),
    },
  };
  return { prisma, rows };
}

function sign(body: string, secret: string): string {
  return createHmac('sha256', secret).update(body).digest('hex');
}

describe('WebhooksService', () => {
  let service: WebhooksService;
  const config = { get: jest.fn() };
  const tenantConfig = { get: jest.fn() };
  const audit = { log: jest.fn() };
  const leads = { create: jest.fn() };
  const conversations = { create: jest.fn() };
  let inbound = makeInboundFake();

  beforeEach(async () => {
    jest.clearAllMocks();
    inbound = makeInboundFake();
    config.get.mockReturnValue('global-secret');
    tenantConfig.get.mockResolvedValue(null);
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        WebhooksService,
        { provide: ConfigService, useValue: config },
        { provide: TenantConfigService, useValue: tenantConfig },
        { provide: AuditService, useValue: audit },
        { provide: LeadsService, useValue: leads },
        { provide: ConversationsService, useValue: conversations },
        { provide: PrismaService, useValue: inbound.prisma },
      ],
    }).compile();
    service = module.get(WebhooksService);
  });

  describe('extractConfigSecret', () => {
    it('reads string or nested secret', () => {
      expect(extractConfigSecret('abc')).toBe('abc');
      expect(extractConfigSecret({ secret: 'xyz' })).toBe('xyz');
      expect(extractConfigSecret(null)).toBeNull();
    });
  });

  it('uses per-tenant Chatwoot secret when configured', async () => {
    tenantConfig.get.mockResolvedValue({ value: 'tenant-secret' });
    const body = '{"event":"noop"}';
    const result = await service.handleChatwoot(body, sign(body, 'tenant-secret'), 't1', {
      event: 'noop',
    });
    expect(result.received).toBe(true);
    expect(tenantConfig.get).toHaveBeenCalledWith('t1', 'chatwootWebhookSecret');
    // Fatia 2b: config só é lida para a flag opt-in de event id, nunca
    // para o segredo global quando o tenant tem segredo próprio.
    expect(config.get).not.toHaveBeenCalledWith('CHATWOOT_WEBHOOK_SECRET', '');
    expect(config.get).toHaveBeenCalledWith('WEBHOOK_CHATWOOT_REQUIRE_EVENT_ID');
  });

  it('falls back to global env secret when tenant config missing', async () => {
    tenantConfig.get.mockResolvedValue(null);
    config.get.mockReturnValue('global-secret');
    const body = '{"workflowId":"w1"}';
    await service.handleN8n(body, sign(body, 'global-secret'), 't1', {
      workflowId: 'w1',
    });
    expect(config.get).toHaveBeenCalledWith('N8N_WEBHOOK_SECRET', '');
  });

  it('rejects invalid signature', async () => {
    await expect(
      service.handleChatwoot('{}', 'sha256=dead', 't1', { event: 'noop' }),
    ).rejects.toThrow(UnauthorizedException);
  });

  describe('dedup de entrada (fatia 2a)', () => {
    it('message_created repetida (mesmo id) cria um lead só', async () => {
      const payload = { event: 'message_created', id: 42, content: 'oi' };
      const body = JSON.stringify(payload);
      const first = await service.handleChatwoot(body, sign(body, 'global-secret'), 't1', payload);
      const second = await service.handleChatwoot(body, sign(body, 'global-secret'), 't1', payload);
      expect(first.duplicate).toBeUndefined();
      expect(second.duplicate).toBe(true);
      expect(leads.create).toHaveBeenCalledTimes(1);
    });

    it('mesmo event id em outro tenant é independente', async () => {
      const payload = { event: 'message_created', id: 42, content: 'oi' };
      const body = JSON.stringify(payload);
      await service.handleChatwoot(body, sign(body, 'global-secret'), 't1', payload);
      const other = await service.handleChatwoot(body, sign(body, 'global-secret'), 't2', payload);
      expect(other.duplicate).toBeUndefined();
      expect(leads.create).toHaveBeenCalledTimes(2);
    });

    it('conversation_created repetida não reexecuta nem estoura P2002', async () => {
      const payload = {
        event: 'conversation_created',
        conversation: { id: 7, channel: 'web' },
      };
      const body = JSON.stringify(payload);
      await service.handleChatwoot(body, sign(body, 'global-secret'), 't1', payload);
      const second = await service.handleChatwoot(body, sign(body, 'global-secret'), 't1', payload);
      expect(second.duplicate).toBe(true);
      expect(conversations.create).toHaveBeenCalledTimes(1);
    });

    it('assinatura inválida não grava claim (acesso negado antes do dedup)', async () => {
      const payload = { event: 'message_created', id: 99, content: 'oi' };
      await expect(service.handleChatwoot('{}', 'sha256=dead', 't1', payload)).rejects.toThrow(
        UnauthorizedException,
      );
      expect(inbound.rows).toHaveLength(0);
      expect(leads.create).not.toHaveBeenCalled();
    });

    it('falha do handler libera o claim e o retry reprocessa', async () => {
      const payload = { event: 'message_created', id: 55, content: 'oi' };
      const body = JSON.stringify(payload);
      leads.create.mockRejectedValueOnce(new Error('db down'));
      await expect(
        service.handleChatwoot(body, sign(body, 'global-secret'), 't1', payload),
      ).rejects.toThrow('db down');
      const retry = await service.handleChatwoot(body, sign(body, 'global-secret'), 't1', payload);
      expect(retry.duplicate).toBeUndefined();
      expect(leads.create).toHaveBeenCalledTimes(2);
    });

    it('processing com lease vigente responde 409; lease expirado assume', async () => {
      const payload = { event: 'message_created', id: 77, content: 'oi' };
      const body = JSON.stringify(payload);
      inbound.rows.push({
        id: 'in-x',
        tenantId: 't1',
        provider: 'chatwoot',
        eventId: 'message_created:77',
        state: 'processing',
        ownerToken: 'dono',
        attemptCount: 1,
        leaseExpiresAt: new Date(Date.now() + 60_000),
        completedAt: null,
      });
      await expect(
        service.handleChatwoot(body, sign(body, 'global-secret'), 't1', payload),
      ).rejects.toThrow(ConflictException);
      expect(leads.create).not.toHaveBeenCalled();

      inbound.rows[0].leaseExpiresAt = new Date(Date.now() - 1000);
      const assumed = await service.handleChatwoot(
        body,
        sign(body, 'global-secret'),
        't1',
        payload,
      );
      expect(assumed.duplicate).toBeUndefined();
      expect(leads.create).toHaveBeenCalledTimes(1);
      expect(inbound.rows[0].state).toBe('completed');
      expect(inbound.rows[0].attemptCount).toBe(2);
    });

    it('n8n com eventId repetido deduplica; sem eventId mantém compat', async () => {
      const withId = { workflowId: 'w1', eventId: 'evt-1' };
      const body = JSON.stringify(withId);
      await service.handleN8n(body, sign(body, 'global-secret'), 't1', withId);
      const dup = await service.handleN8n(body, sign(body, 'global-secret'), 't1', withId);
      expect(dup.duplicate).toBe(true);
      expect(audit.log).toHaveBeenCalledTimes(1);

      const legacy = { workflowId: 'w1' };
      const legacyBody = JSON.stringify(legacy);
      await service.handleN8n(legacyBody, sign(legacyBody, 'global-secret'), 't1', legacy);
      await service.handleN8n(legacyBody, sign(legacyBody, 'global-secret'), 't1', legacy);
      expect(audit.log).toHaveBeenCalledTimes(3);
    });
  });
});

describe('WebhooksService — anti-replay com timestamp (spec 049)', () => {
  function signTs(body: string, secret: string, ts: string): string {
    return createHmac('sha256', secret).update(`v1:${ts}:${body}`).digest('hex');
  }

  it('aceita assinatura com timestamp dentro da janela e recusa replay da mesma', async () => {
    const config = { get: jest.fn().mockReturnValue('global-secret') };
    const tenantConfig = { get: jest.fn().mockResolvedValue(null) };
    const audit = { log: jest.fn() };
    const svc = new WebhooksService(
      config as never,
      tenantConfig as never,
      audit as never,
      { create: jest.fn() } as never,
      { create: jest.fn() } as never,
      makeInboundFake().prisma as never,
    );
    const body = '{"workflowId":"w-replay"}';
    const ts = String(Math.floor(Date.now() / 1000));
    const sig = signTs(body, 'global-secret', ts);
    const first = await svc.handleN8n(body, sig, 't1', { workflowId: 'w-replay' }, ts);
    expect(first.received).toBe(true);
    await expect(svc.handleN8n(body, sig, 't1', { workflowId: 'w-replay' }, ts)).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it('recusa timestamp fora da janela de 300s mesmo com assinatura válida', async () => {
    const config = { get: jest.fn().mockReturnValue('global-secret') };
    const tenantConfig = { get: jest.fn().mockResolvedValue(null) };
    const svc = new WebhooksService(
      config as never,
      tenantConfig as never,
      { log: jest.fn() } as never,
      { create: jest.fn() } as never,
      { create: jest.fn() } as never,
      makeInboundFake().prisma as never,
    );
    const body = '{"workflowId":"w-old"}';
    const ts = String(Math.floor(Date.now() / 1000) - 3600);
    await expect(
      svc.handleN8n(body, signTs(body, 'global-secret', ts), 't1', { workflowId: 'w-old' }, ts),
    ).rejects.toThrow(UnauthorizedException);
  });
});
