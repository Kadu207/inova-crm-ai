import { ServiceUnavailableException } from '@nestjs/common';
import { MemoryKind, MemoryScope, MemoryStatus, Prisma } from '../generated/prisma/client';
import { AiMemoryService } from './ai-memory.service';
import { effectiveExpiresAt, isAiMemoryEnabled } from './memory-policy';

/**
 * Spec 075 — regressões LGPD da revisão do PR #98: FORGOTTEN terminal,
 * forget/export alcançando resumo CONVERSATION + metadata, retenção b3,
 * kill-switch e repetição (upsert/forget idempotentes).
 */
const tenantId = 't1';

function makeService(tx: Record<string, unknown>, over: Record<string, unknown> = {}) {
  const prisma = {
    aiMemoryItem: (tx.aiMemoryItem as Record<string, unknown>) ?? {},
    aiMemoryAccessLog: { create: jest.fn().mockResolvedValue({}) },
    tenant: { findMany: jest.fn().mockResolvedValue([]) },
    withTenant: jest.fn((_t: string, fn: (t: unknown) => unknown) => fn(tx)),
    ...over,
  };
  return { service: new AiMemoryService(prisma as never), prisma };
}

describe('Spec 075 — FORGOTTEN terminal', () => {
  it('upsert por dedupeKey não reativa tombstone nem gera embedding', async () => {
    const tombstone = {
      id: 'm1',
      status: MemoryStatus.FORGOTTEN,
      content: '',
      title: null,
      importance: 0,
      pii: true,
      scope: MemoryScope.CONVERSATION,
    };
    const aiMemoryItem = {
      findFirst: jest.fn().mockResolvedValue(tombstone),
      create: jest.fn(),
      updateMany: jest.fn(),
    };
    const { service } = makeService({ aiMemoryItem });
    const provider = {
      isEnabled: true,
      model: 'fake',
      embed: jest.fn().mockResolvedValue([0.1]),
    };
    const svc = new AiMemoryService(
      (service as unknown as { prisma: unknown }).prisma as never,
      provider as never,
    );
    const res = await svc.upsert(tenantId, {
      scope: MemoryScope.CONVERSATION,
      subjectId: 'cv1',
      kind: MemoryKind.SUMMARY,
      title: 'Resumo',
      content: 'trecho pré-forget',
      dedupeKey: 'conversation:cv1:summary',
      sourceType: 'CONVERSATION',
      sourceId: 'cv1',
    });
    expect(res).toBe(tombstone);
    expect(provider.embed).not.toHaveBeenCalled();
    expect(aiMemoryItem.create).not.toHaveBeenCalled();
    expect(aiMemoryItem.updateMany).not.toHaveBeenCalled();
  });

  it('PATCH status=FORGOTTEN zera conteúdo/título/embedding e limpa metadata; repetir é idempotente', async () => {
    const active = {
      id: 'm1',
      tenantId,
      status: MemoryStatus.ACTIVE,
      scope: MemoryScope.CONTACT,
      pii: true,
      content: 'dado',
      title: 'título',
    };
    const forgotten = { ...active, status: MemoryStatus.FORGOTTEN, content: '', title: null };
    const aiMemoryItem = {
      findFirst: jest
        .fn()
        .mockResolvedValueOnce(active) // getOrThrow
        .mockResolvedValue(forgotten), // leitura pós-update / repetição
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    };
    const aiSuggestion = { update: jest.fn().mockResolvedValue({}) };
    const tx = {
      aiMemoryItem,
      aiSuggestion,
      $queryRaw: jest.fn().mockResolvedValue([
        {
          id: 's1',
          metadata: { memoryContext: [{ id: 'm1', title: 'título' }, { id: 'm2' }] },
        },
      ]),
    };
    const { service, prisma } = makeService(tx);
    (prisma as { aiMemoryItem: unknown }).aiMemoryItem = aiMemoryItem;

    const res = await service.update(tenantId, 'm1', {
      status: MemoryStatus.FORGOTTEN,
      content: 'tentativa de regravar',
      title: 'novo título',
    });
    expect(res.status).toBe(MemoryStatus.FORGOTTEN);
    const data = aiMemoryItem.updateMany.mock.calls[0][0].data;
    expect(data.content).toBe('');
    expect(data.title).toBeNull();
    expect(data.embedding).toBe(Prisma.DbNull);
    expect(data.embeddingModel).toBeNull();
    expect(aiMemoryItem.updateMany.mock.calls[0][0].where.status).toEqual({
      not: MemoryStatus.FORGOTTEN,
    });
    // cópia em metadata perdeu a entrada esquecida, manteve a outra
    const meta = aiSuggestion.update.mock.calls[0][0].data.metadata;
    expect(meta.memoryContext).toEqual([{ id: 'm2' }]);

    // repetição: sucesso no-op, sem nova escrita
    aiMemoryItem.updateMany.mockClear();
    const again = await service.update(tenantId, 'm1', { status: MemoryStatus.FORGOTTEN });
    expect(again.status).toBe(MemoryStatus.FORGOTTEN);
    expect(aiMemoryItem.updateMany).not.toHaveBeenCalled();
  });

  it('reinforce escreve com where status!=FORGOTTEN e não expirado', async () => {
    const aiMemoryItem = {
      findFirst: jest.fn().mockResolvedValue({
        id: 'm1',
        status: MemoryStatus.ACTIVE,
        scope: MemoryScope.CONTACT,
        subjectId: 'c1',
      }),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    };
    const { service, prisma } = makeService({ aiMemoryItem });
    (prisma as { aiMemoryItem: unknown }).aiMemoryItem = aiMemoryItem;
    await service.reinforce(tenantId, 'm1', 'u1');
    const where = aiMemoryItem.updateMany.mock.calls[0][0].where;
    expect(where.status).toEqual({ not: MemoryStatus.FORGOTTEN });
    expect(where.OR).toEqual(
      expect.arrayContaining([{ expiresAt: null }, expect.objectContaining({ expiresAt: expect.anything() })]),
    );
  });
});

describe('Spec 075 — forget/export alcançam conversa do titular', () => {
  function forgetTx() {
    const aiMemoryItem = {
      findMany: jest
        .fn()
        .mockResolvedValueOnce([{ id: 'm-contact' }, { id: 'm-summary' }])
        .mockResolvedValueOnce([{ subjectId: 'cv1' }]),
      findFirst: jest.fn().mockResolvedValue({ id: 'm-contact' }),
      updateMany: jest.fn().mockResolvedValue({ count: 2 }),
      create: jest.fn().mockResolvedValue({}),
    };
    const aiSuggestion = { update: jest.fn().mockResolvedValue({}) };
    const tx = {
      aiMemoryItem,
      aiSuggestion,
      lead: { findMany: jest.fn().mockResolvedValue([{ id: 'ld1' }]) },
      conversation: { findMany: jest.fn().mockResolvedValue([{ id: 'cv1' }]) },
      $queryRaw: jest.fn().mockResolvedValue([
        { id: 's1', metadata: { memoryContext: [{ id: 'm-summary', title: 'Resumo' }] } },
      ]),
    };
    return { tx, aiMemoryItem, aiSuggestion };
  }

  it('forget CONTACT esquece resumo CONVERSATION mapeado e limpa metadata', async () => {
    const { tx, aiMemoryItem, aiSuggestion } = forgetTx();
    const { service } = makeService(tx);
    const res = await service.forgetSubject(
      tenantId,
      { scope: MemoryScope.CONTACT, subjectId: 'ct1' },
      'admin1',
    );
    expect(res).toEqual({ forgotten: 2 });
    const where = aiMemoryItem.findMany.mock.calls[0][0].where;
    expect(where.OR).toEqual(
      expect.arrayContaining([
        { scope: MemoryScope.CONTACT, subjectId: 'ct1' },
        { scope: MemoryScope.LEAD, subjectId: { in: ['ld1'] } },
        { scope: MemoryScope.CONVERSATION, subjectId: { in: ['cv1'] } },
      ]),
    );
    expect(aiSuggestion.update).toHaveBeenCalled();
    expect(aiSuggestion.update.mock.calls[0][0].data.metadata.memoryContext).toEqual([]);
  });

  it('forget sem resumo cria tombstone da conversa; repetir não cria nem conta de novo', async () => {
    const aiMemoryItem = {
      findMany: jest.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([]),
      findFirst: jest.fn().mockResolvedValue(null),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      create: jest.fn().mockResolvedValue({}),
    };
    const tx = {
      aiMemoryItem,
      lead: { findMany: jest.fn().mockResolvedValue([]) },
      conversation: { findMany: jest.fn().mockResolvedValue([{ id: 'cv9' }]) },
    };
    const { service } = makeService(tx);
    const res = await service.forgetSubject(tenantId, {
      scope: MemoryScope.CONTACT,
      subjectId: 'ct9',
    });
    expect(res).toEqual({ forgotten: 0 });
    const created = aiMemoryItem.create.mock.calls.map((c) => c[0].data);
    expect(created).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          scope: MemoryScope.CONVERSATION,
          subjectId: 'cv9',
          status: MemoryStatus.FORGOTTEN,
          content: '',
          dedupeKey: 'conversation:cv9:summary',
        }),
        expect.objectContaining({ dedupeKey: 'forget:CONTACT:ct9' }),
      ]),
    );

    // repetição com tombstones já existentes: no-op
    aiMemoryItem.findMany
      .mockReset()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ subjectId: 'cv9' }]);
    aiMemoryItem.findFirst.mockResolvedValue({ id: 'tomb' });
    aiMemoryItem.create.mockClear();
    const again = await service.forgetSubject(tenantId, {
      scope: MemoryScope.CONTACT,
      subjectId: 'ct9',
    });
    expect(again).toEqual({ forgotten: 0 });
    expect(aiMemoryItem.create).not.toHaveBeenCalled();
  });

  it('export CONTACT inclui resumo CONVERSATION do titular', async () => {
    const items = [{ id: 'm-contact' }, { id: 'm-summary', scope: MemoryScope.CONVERSATION }];
    const aiMemoryItem = { findMany: jest.fn().mockResolvedValue(items) };
    const tx = {
      aiMemoryItem,
      lead: { findMany: jest.fn().mockResolvedValue([{ id: 'ld1' }]) },
      conversation: { findMany: jest.fn().mockResolvedValue([{ id: 'cv1' }]) },
    };
    const { service } = makeService(tx);
    const res = await service.exportSubject(tenantId, MemoryScope.CONTACT, 'ct1', 'admin1');
    expect(res.count).toBe(2);
    const where = aiMemoryItem.findMany.mock.calls[0][0].where;
    expect(where.OR).toEqual(
      expect.arrayContaining([
        { scope: MemoryScope.CONVERSATION, subjectId: { in: ['cv1'] } },
      ]),
    );
  });
});

describe('Spec 075 — retenção b3 e purge', () => {
  it('expiresAt padrão 12 meses p/ lead/conversa/contato; TENANT sem PII é a única exceção', () => {
    const now = new Date('2026-12-30T00:00:00.000Z');
    for (const scope of [MemoryScope.LEAD, MemoryScope.CONVERSATION, MemoryScope.CONTACT]) {
      expect(effectiveExpiresAt(scope, true, null, now)?.toISOString()).toBe(
        '2027-12-30T00:00:00.000Z',
      );
    }
    expect(effectiveExpiresAt(MemoryScope.TENANT, false, null, now)).toBeNull();
    expect(effectiveExpiresAt(MemoryScope.TENANT, true, null, now)).not.toBeNull();
    // explícito acima do teto é limitado no backend
    expect(
      effectiveExpiresAt(MemoryScope.LEAD, true, '2035-01-01T00:00:00.000Z', now)?.toISOString(),
    ).toBe('2027-12-30T00:00:00.000Z');
  });

  it('busca/contexto filtram expirados', async () => {
    const aiMemoryItem = { findMany: jest.fn().mockResolvedValue([]) };
    const { service, prisma } = makeService({ aiMemoryItem });
    (prisma as { aiMemoryItem: unknown }).aiMemoryItem = aiMemoryItem;
    await service.findAll(tenantId, {}, 'u1');
    await service.context(tenantId, { scope: MemoryScope.CONVERSATION, subjectId: 'cv1' }, 'u1');
    for (const call of aiMemoryItem.findMany.mock.calls) {
      expect(call[0].where.OR).toEqual(
        expect.arrayContaining([
          { expiresAt: null },
          expect.objectContaining({ expiresAt: expect.objectContaining({ gt: expect.any(Date) }) }),
        ]),
      );
    }
  });

  it('purge apaga expirados + metadata e access_log >12 meses; repetir é no-op', async () => {
    const aiMemoryItem = {
      findMany: jest.fn().mockResolvedValueOnce([{ id: 'e1' }]).mockResolvedValue([]),
      deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
    };
    const aiMemoryAccessLog = { deleteMany: jest.fn().mockResolvedValue({ count: 7 }) };
    const tx = {
      aiMemoryItem,
      aiMemoryAccessLog,
      aiSuggestion: { update: jest.fn().mockResolvedValue({}) },
      $queryRaw: jest.fn().mockResolvedValue([
        { id: 's1', metadata: { memoryContext: [{ id: 'e1' }] } },
      ]),
    };
    const { service } = makeService(tx);
    const now = new Date('2026-12-30T00:00:00.000Z');
    const res = await service.purgeExpiredInTx(tx as never, tenantId, now);
    expect(res).toEqual({ expiredItemsDeleted: 1, accessLogsDeleted: 7, metadataCopiesCleaned: 1 });
    const logWhere = aiMemoryAccessLog.deleteMany.mock.calls[0][0].where;
    expect(logWhere.createdAt.lt.toISOString()).toBe('2025-12-30T00:00:00.000Z');

    aiMemoryAccessLog.deleteMany.mockResolvedValue({ count: 0 });
    const again = await service.purgeExpiredInTx(tx as never, tenantId, now);
    expect(again.expiredItemsDeleted).toBe(0);
    expect(again.accessLogsDeleted).toBe(0);
  });
});

describe('Spec 075 — kill-switch e repetição', () => {
  afterEach(() => {
    delete process.env.AI_MEMORY_ENABLED;
  });

  it('AI_MEMORY_ENABLED=false: leitura/injeção/escrita inertes, forget/export seguem', async () => {
    process.env.AI_MEMORY_ENABLED = 'false';
    expect(isAiMemoryEnabled()).toBe(false);
    const aiMemoryItem = {
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn().mockResolvedValue({ id: 'm1' }),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      create: jest.fn().mockResolvedValue({}),
    };
    const tx = { aiMemoryItem, lead: { findMany: jest.fn().mockResolvedValue([]) }, conversation: { findMany: jest.fn().mockResolvedValue([]) } };
    const { service, prisma } = makeService(tx);
    (prisma as { aiMemoryItem: unknown }).aiMemoryItem = aiMemoryItem;

    await expect(service.findAll(tenantId, {}, 'u1')).resolves.toEqual([]);
    await expect(
      service.context(tenantId, { scope: MemoryScope.TENANT }, 'u1'),
    ).resolves.toEqual([]);
    await expect(
      service.upsert(tenantId, {
        scope: MemoryScope.TENANT,
        kind: MemoryKind.FACT,
        content: 'x',
      }),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    await expect(service.backfillEmbeddings(tenantId, {}, 'admin1')).resolves.toEqual(
      expect.objectContaining({ enabled: false }),
    );
    // LGPD não depende da feature ligada
    await expect(
      service.forgetSubject(tenantId, { scope: MemoryScope.CONTACT, subjectId: 'ct1' }, 'admin1'),
    ).resolves.toEqual({ forgotten: 0 });
    await expect(
      service.exportSubject(tenantId, MemoryScope.CONTACT, 'ct1', 'admin1'),
    ).resolves.toEqual(expect.objectContaining({ count: 0 }));
  });

  it('upsert repetido com mesma dedupeKey reforça sem duplicar (idempotência)', async () => {
    const existing = {
      id: 'm1',
      status: MemoryStatus.ACTIVE,
      scope: MemoryScope.LEAD,
      importance: 10,
      pii: true,
      sourceType: 'MANUAL',
      sourceId: null,
    };
    const aiMemoryItem = {
      findFirst: jest.fn().mockResolvedValue(existing),
      create: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    };
    const { service } = makeService({ aiMemoryItem });
    const dto = {
      scope: MemoryScope.LEAD,
      subjectId: 'ld1',
      kind: MemoryKind.FACT,
      content: 'prefere WhatsApp',
      dedupeKey: 'lead:ld1:pref',
    };
    await service.upsert(tenantId, dto);
    await service.upsert(tenantId, dto);
    expect(aiMemoryItem.create).not.toHaveBeenCalled();
    expect(aiMemoryItem.updateMany).toHaveBeenCalledTimes(2);
    for (const call of aiMemoryItem.updateMany.mock.calls) {
      expect(call[0].data.occurrences).toEqual({ increment: 1 });
      expect(call[0].data.expiresAt).toBeInstanceOf(Date);
    }
  });
});
