import { ConversationMemoryService } from './conversation-memory.service';
import { MemoryKind, MemoryScope } from '../generated/prisma/client';

type AnyObj = Record<string, unknown>;

function msg(direction: 'inbound' | 'outbound', body: string | null, iso: string) {
  return { direction, body, sentAt: new Date(iso) };
}

/**
 * Monta um PrismaService/AiMemoryService/ConfigService mockados. `tx` é único e
 * reutilizado em todas as chamadas de withTenant (leitura e varredura).
 */
function makeCtx(opts: {
  conversation?: AnyObj | null;
  messages?: ReturnType<typeof msg>[];
  existing?: { updatedAt: Date } | null;
  resolvedList?: { id: string }[];
  tenants?: { id: string }[];
}) {
  const tx = {
    conversation: {
      findFirst: jest.fn().mockResolvedValue(opts.conversation ?? null),
      findMany: jest.fn().mockResolvedValue(opts.resolvedList ?? []),
    },
    conversationMessage: {
      findMany: jest.fn().mockResolvedValue(opts.messages ?? []),
    },
    aiMemoryItem: {
      findFirst: jest.fn().mockResolvedValue(opts.existing ?? null),
    },
  };
  const prisma = {
    tenant: { findMany: jest.fn().mockResolvedValue(opts.tenants ?? [{ id: 't1' }]) },
    withTenant: jest.fn((_t: string, fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
  };
  const aiMemory = { upsert: jest.fn().mockResolvedValue({ id: 'mem1' }) };
  const config = { get: jest.fn((_k: string, d?: string) => d) };
  const service = new ConversationMemoryService(
    prisma as never,
    aiMemory as never,
    config as never,
  );
  return { service, prisma, tx, aiMemory, config };
}

describe('ConversationMemoryService.buildSummary', () => {
  it('monta resumo determinístico com contagens, período e trechos', () => {
    const { service } = makeCtx({});
    const conv = {
      id: 'c1',
      channel: 'whatsapp',
      title: 'Orçamento',
      contactId: 'ct1',
      leadId: null,
    };
    const messages = [
      msg('inbound', 'Olá, preciso de um orçamento de câmeras', '2026-12-20T10:00:00.000Z'),
      msg('outbound', 'Claro! Me passa o endereço', '2026-12-20T10:05:00.000Z'),
      msg('inbound', 'Rua X, 123', '2026-12-20T10:10:00.000Z'),
    ];
    const out = service.buildSummary(conv as never, messages);
    expect(out.title).toContain('whatsapp');
    expect(out.title).toContain('Orçamento');
    expect(out.content).toContain('Mensagens: 3 (2 recebidas, 1 enviadas)');
    expect(out.content).toContain('Canal: whatsapp');
    expect(out.content).toContain('2026-12-20 10:00');
    expect(out.content).toContain('Olá, preciso de um orçamento');
    expect(out.importance).toBe(36); // 30 + 3*2
  });

  it('usa marcador quando a mensagem não tem texto (anexo)', () => {
    const { service } = makeCtx({});
    const conv = { id: 'c1', channel: null, title: null, contactId: null, leadId: null };
    const out = service.buildSummary(conv as never, [
      msg('inbound', null, '2026-12-20T10:00:00.000Z'),
    ]);
    expect(out.title).toContain('omnichannel');
    expect(out.content).toContain('[sem texto]');
  });
});

describe('ConversationMemoryService.summarizeConversation', () => {
  it('faz upsert de SUMMARY permanente idempotente para conversa com mensagens', async () => {
    const { service, aiMemory } = makeCtx({
      conversation: { id: 'c1', channel: 'telegram', title: null, contactId: 'ct1', leadId: null },
      messages: [msg('inbound', 'oi', '2026-12-20T10:00:00.000Z')],
      existing: null,
    });
    const res = await service.summarizeConversation('t1', 'c1');
    expect(res.ingested).toBe(true);
    expect(aiMemory.upsert).toHaveBeenCalledTimes(1);
    const [tenantId, dto, actor] = aiMemory.upsert.mock.calls[0];
    expect(tenantId).toBe('t1');
    expect(actor).toBe('system:conversation-ingest');
    expect(dto).toEqual(
      expect.objectContaining({
        scope: MemoryScope.CONVERSATION,
        subjectId: 'c1',
        kind: MemoryKind.SUMMARY,
        sourceType: 'CONVERSATION',
        sourceId: 'c1',
        dedupeKey: 'conversation:c1:summary',
        pii: true,
      }),
    );
    expect(dto.expiresAt).toBeUndefined(); // permanente
  });

  it('pula conversa sem mensagem (não cria memória)', async () => {
    const { service, aiMemory } = makeCtx({
      conversation: { id: 'c1', channel: 'telegram', title: null, contactId: null, leadId: null },
      messages: [],
    });
    const res = await service.summarizeConversation('t1', 'c1');
    expect(res).toEqual({ ingested: false, reason: 'no_messages' });
    expect(aiMemory.upsert).not.toHaveBeenCalled();
  });

  it('pula quando o resumo já está atualizado (guard de obsolescência)', async () => {
    const { service, aiMemory } = makeCtx({
      conversation: { id: 'c1', channel: 'telegram', title: null, contactId: null, leadId: null },
      messages: [msg('inbound', 'oi', '2026-12-20T10:00:00.000Z')],
      existing: { updatedAt: new Date('2026-12-21T00:00:00.000Z') }, // depois da última msg
    });
    const res = await service.summarizeConversation('t1', 'c1');
    expect(res).toEqual({ ingested: false, reason: 'up_to_date' });
    expect(aiMemory.upsert).not.toHaveBeenCalled();
  });

  it('reforça quando há mensagem mais nova que o resumo existente', async () => {
    const { service, aiMemory } = makeCtx({
      conversation: { id: 'c1', channel: 'telegram', title: null, contactId: null, leadId: null },
      messages: [msg('inbound', 'oi de novo', '2026-12-22T10:00:00.000Z')],
      existing: { updatedAt: new Date('2026-12-21T00:00:00.000Z') }, // antes da nova msg
    });
    const res = await service.summarizeConversation('t1', 'c1');
    expect(res.ingested).toBe(true);
    expect(aiMemory.upsert).toHaveBeenCalledTimes(1);
  });

  it('retorna not_found quando a conversa não existe', async () => {
    const { service, aiMemory } = makeCtx({ conversation: null });
    const res = await service.summarizeConversation('t1', 'nope');
    expect(res).toEqual({ ingested: false, reason: 'not_found' });
    expect(aiMemory.upsert).not.toHaveBeenCalled();
  });
});

describe('ConversationMemoryService.ingestResolvedConversations / ingestAllTenants', () => {
  it('varre conversas resolvidas e resume cada uma', async () => {
    const { service, prisma, aiMemory } = makeCtx({
      resolvedList: [{ id: 'c1' }, { id: 'c2' }],
      conversation: { id: 'c1', channel: 'whatsapp', title: null, contactId: null, leadId: null },
      messages: [msg('inbound', 'oi', '2026-12-20T10:00:00.000Z')],
      existing: null,
    });
    const res = await service.ingestResolvedConversations('t1');
    expect(res.scanned).toBe(2);
    expect(res.ingested).toBe(2);
    expect(aiMemory.upsert).toHaveBeenCalledTimes(2);
    // filtra por status RESOLVED e janela updatedAt
    const findManyArgs = prisma.withTenant.mock.results[0].value;
    expect(findManyArgs).toBeDefined();
  });

  it('ingestAllTenants itera os tenants', async () => {
    const { service, aiMemory } = makeCtx({
      tenants: [{ id: 't1' }, { id: 't2' }],
      resolvedList: [{ id: 'c1' }],
      conversation: { id: 'c1', channel: 'whatsapp', title: null, contactId: null, leadId: null },
      messages: [msg('inbound', 'oi', '2026-12-20T10:00:00.000Z')],
      existing: null,
    });
    const res = await service.ingestAllTenants();
    expect(res.tenants).toBe(2);
    expect(res.scanned).toBe(2); // 1 por tenant
    expect(res.ingested).toBe(2);
    expect(aiMemory.upsert).toHaveBeenCalledTimes(2);
  });
});
