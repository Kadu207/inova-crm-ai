import { BadRequestException } from '@nestjs/common';
import { MemoryKind, MemoryScope, MemoryStatus } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AiMemoryService } from './ai-memory.service';

interface Delegate {
  findFirst: jest.Mock;
  findMany: jest.Mock;
  create: jest.Mock;
  update: jest.Mock;
  updateMany: jest.Mock;
  count: jest.Mock;
}

function makePrisma(over: Partial<Delegate> & { tenantFindMany?: jest.Mock } = {}) {
  const aiMemoryItem: Delegate = {
    findFirst: over.findFirst ?? jest.fn(),
    findMany: over.findMany ?? jest.fn().mockResolvedValue([]),
    create: over.create ?? jest.fn().mockResolvedValue({ id: 'm1' }),
    update: over.update ?? jest.fn().mockResolvedValue({ id: 'm1' }),
    updateMany: over.updateMany ?? jest.fn().mockResolvedValue({ count: 0 }),
    count: over.count ?? jest.fn().mockResolvedValue(0),
  };
  const aiMemoryAccessLog = { create: jest.fn().mockResolvedValue({}) };
  const tenant = { findMany: over.tenantFindMany ?? jest.fn().mockResolvedValue([]) };
  const tx = { aiMemoryItem, $queryRaw: jest.fn().mockResolvedValue([]) };
  const prisma = {
    aiMemoryItem,
    aiMemoryAccessLog,
    tenant,
    withTenant: jest.fn((_t: string, fn: (tx: unknown) => unknown) => fn(tx)),
  };
  return { prisma: prisma as unknown as PrismaService, aiMemoryItem, aiMemoryAccessLog, tenant };
}

describe('AiMemoryService', () => {
  const tenantId = 't1';

  describe('upsert', () => {
    it('cria item novo (sem dedupeKey) com conteúdo sanitizado', async () => {
      const { prisma, aiMemoryItem } = makePrisma();
      const service = new AiMemoryService(prisma);
      await service.upsert(
        tenantId,
        {
          scope: MemoryScope.CONTACT,
          subjectId: 'c1',
          kind: MemoryKind.FACT,
          content: 'token: abc12345678 e senha=hunter2',
        },
        'u1',
      );
      expect(aiMemoryItem.create).toHaveBeenCalledTimes(1);
      const data = aiMemoryItem.create.mock.calls[0][0].data;
      expect(data.content).toContain('[REDACTED]');
      expect(data.content).not.toContain('hunter2');
      expect(data.pii).toBe(true);
      expect(data.createdById).toBe('u1');
      expect(data.expiresAt).toBeInstanceOf(Date); // 12 meses (b3)
    });

    it('com dedupeKey existente, reforça (não duplica) e mantém a maior importância', async () => {
      const existing = {
        id: 'm1',
        importance: 10,
        sourceType: 'MANUAL',
        sourceId: null,
        pii: true,
        expiresAt: null,
      };
      const { prisma, aiMemoryItem } = makePrisma({
        findFirst: jest.fn().mockResolvedValue(existing),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      });
      const service = new AiMemoryService(prisma);
      await service.upsert(tenantId, {
        scope: MemoryScope.CONTACT,
        kind: MemoryKind.PREFERENCE,
        content: 'prefere tarde',
        dedupeKey: 'k1',
        importance: 5,
      });
      expect(aiMemoryItem.create).not.toHaveBeenCalled();
      expect(aiMemoryItem.updateMany).toHaveBeenCalledTimes(1);
      const arg = aiMemoryItem.updateMany.mock.calls[0][0];
      expect(arg.where.status).toEqual({ not: MemoryStatus.FORGOTTEN });
      const data = arg.data;
      expect(data.occurrences).toEqual({ increment: 1 });
      expect(data.importance).toBe(10);
      expect(data.status).toBe(MemoryStatus.ACTIVE);
      // retenção b3: CONTACT expira em ~12 meses, nunca permanente
      expect(data.expiresAt).toBeInstanceOf(Date);
      expect(data.expiresAt.getTime()).toBeGreaterThan(Date.now() + 300 * 24 * 3600 * 1000);
    });

    it('com dedupeKey inexistente, cria com a chave', async () => {
      const { prisma, aiMemoryItem } = makePrisma({
        findFirst: jest.fn().mockResolvedValue(null),
      });
      const service = new AiMemoryService(prisma);
      await service.upsert(tenantId, {
        scope: MemoryScope.TENANT,
        kind: MemoryKind.FACT,
        content: 'política comercial',
        dedupeKey: 'k2',
      });
      expect(aiMemoryItem.create).toHaveBeenCalledTimes(1);
      expect(aiMemoryItem.create.mock.calls[0][0].data.dedupeKey).toBe('k2');
    });
  });

  describe('forgetSubject (LGPD)', () => {
    it('marca FORGOTTEN, zera conteúdo e registra acesso', async () => {
      const { prisma, aiMemoryItem, aiMemoryAccessLog } = makePrisma({
        findMany: jest
          .fn()
          .mockResolvedValueOnce([{ id: 'm1' }, { id: 'm2' }, { id: 'm3' }])
          .mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue({ id: 'm1' }),
        updateMany: jest.fn().mockResolvedValue({ count: 3 }),
      });
      const service = new AiMemoryService(prisma);
      const res = await service.forgetSubject(
        tenantId,
        { scope: MemoryScope.CONTACT, subjectId: 'c1' },
        'admin1',
      );
      expect(res).toEqual({ forgotten: 3 });
      const data = aiMemoryItem.updateMany.mock.calls[0][0].data;
      expect(data.status).toBe(MemoryStatus.FORGOTTEN);
      expect(data.content).toBe('');
      expect(data.title).toBeNull();
      expect(aiMemoryAccessLog.create).toHaveBeenCalled();
      const log = aiMemoryAccessLog.create.mock.calls[0][0].data;
      expect(log.action).toBe('FORGET');
      expect(log.resultCount).toBe(3);
    });
  });

  describe('update', () => {
    it('bloqueia edição de item esquecido (LGPD)', async () => {
      const { prisma } = makePrisma({
        findFirst: jest.fn().mockResolvedValue({ id: 'm1', status: MemoryStatus.FORGOTTEN }),
      });
      const service = new AiMemoryService(prisma);
      await expect(service.update(tenantId, 'm1', { content: 'x' })).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });
  });

  describe('findAll (sem q)', () => {
    it('exclui FORGOTTEN por default e registra leitura', async () => {
      const { prisma, aiMemoryItem, aiMemoryAccessLog } = makePrisma({
        findMany: jest.fn().mockResolvedValue([{ id: 'm1' }]),
      });
      const service = new AiMemoryService(prisma);
      const res = await service.findAll(tenantId, {}, 'u1');
      expect(res).toHaveLength(1);
      const where = aiMemoryItem.findMany.mock.calls[0][0].where;
      expect(where.status).toEqual({ not: MemoryStatus.FORGOTTEN });
      expect(aiMemoryAccessLog.create).toHaveBeenCalled();
      expect(aiMemoryAccessLog.create.mock.calls[0][0].data.action).toBe('READ');
    });
  });

  describe('forgetSubjectsInTx (spec 075 fatia 2 — forget em lote no purge)', () => {
    it('esquece em lote (tombstone) na tx do chamador e audita FORGOTTEN', async () => {
      const { prisma } = makePrisma();
      const service = new AiMemoryService(prisma);
      const updateMany = jest.fn().mockResolvedValue({ count: 2 });
      const logCreate = jest.fn().mockResolvedValue({});
      const tx = {
        aiMemoryItem: { updateMany },
        aiMemoryAccessLog: { create: logCreate },
      };
      const res = await service.forgetSubjectsInTx(tx as never, tenantId, MemoryScope.CONTACT, [
        'a',
        'b',
      ]);
      expect(res).toEqual({ forgotten: 2 });
      const arg = updateMany.mock.calls[0][0];
      expect(arg.where).toEqual(
        expect.objectContaining({
          tenantId,
          scope: MemoryScope.CONTACT,
          subjectId: { in: ['a', 'b'] },
          status: { not: MemoryStatus.FORGOTTEN },
        }),
      );
      expect(arg.data).toEqual(
        expect.objectContaining({
          status: MemoryStatus.FORGOTTEN,
          content: '',
          title: null,
          importance: 0,
        }),
      );
      expect(logCreate).toHaveBeenCalled();
      expect(logCreate.mock.calls[0][0].data.action).toBe('FORGET');
      expect(logCreate.mock.calls[0][0].data.actorId).toBe('system:lgpd-purge');
    });

    it('é no-op quando a lista de titulares está vazia', async () => {
      const { prisma } = makePrisma();
      const service = new AiMemoryService(prisma);
      const updateMany = jest.fn();
      const tx = { aiMemoryItem: { updateMany }, aiMemoryAccessLog: { create: jest.fn() } };
      const res = await service.forgetSubjectsInTx(tx as never, tenantId, MemoryScope.LEAD, []);
      expect(res).toEqual({ forgotten: 0 });
      expect(updateMany).not.toHaveBeenCalled();
    });
  });

  describe('embeddings (spec 075 fatia 3 — busca semântica, off por default)', () => {
    function fakeProvider(
      over: Partial<{ isEnabled: boolean; model: string | null; embed: jest.Mock }> = {},
    ) {
      return {
        isEnabled: over.isEnabled ?? true,
        model: over.model ?? 'fake-model',
        embed: over.embed ?? jest.fn().mockResolvedValue([0.5, 0.5]),
      };
    }

    it('grava embedding no upsert quando a porta está ativa', async () => {
      const { prisma, aiMemoryItem } = makePrisma();
      const provider = fakeProvider();
      const service = new AiMemoryService(prisma, provider as never);
      await service.upsert(tenantId, {
        scope: MemoryScope.CONTACT,
        subjectId: 'c1',
        kind: MemoryKind.FACT,
        content: 'oi',
      });
      expect(provider.embed).toHaveBeenCalledWith('oi', tenantId);
      const data = aiMemoryItem.create.mock.calls[0][0].data;
      expect(data.embedding).toEqual([0.5, 0.5]);
      expect(data.embeddingModel).toBe('fake-model');
    });

    it('porta desligada (default) não gera nem grava embedding', async () => {
      const { prisma, aiMemoryItem } = makePrisma();
      const service = new AiMemoryService(prisma); // sem provider → DisabledEmbeddingProvider
      await service.upsert(tenantId, {
        scope: MemoryScope.CONTACT,
        subjectId: 'c1',
        kind: MemoryKind.FACT,
        content: 'oi',
      });
      const data = aiMemoryItem.create.mock.calls[0][0].data;
      expect(data.embedding).toBeUndefined();
    });

    it('com q e porta ativa, reordena o pool por similaridade de cosseno', async () => {
      const pool = [
        {
          id: 'orto',
          embedding: [0, 1],
          importance: 0,
          lastReinforcedAt: null,
          createdAt: new Date('2026-01-01'),
        },
        {
          id: 'igual',
          embedding: [1, 0],
          importance: 0,
          lastReinforcedAt: null,
          createdAt: new Date('2026-01-01'),
        },
      ];
      const { prisma } = makePrisma({ findMany: jest.fn().mockResolvedValue(pool) });
      const provider = fakeProvider({ embed: jest.fn().mockResolvedValue([1, 0]) });
      const service = new AiMemoryService(prisma, provider as never);
      const res = await service.findAll(tenantId, { q: 'consulta', limit: 5 }, 'u1');
      expect(provider.embed).toHaveBeenCalledWith('consulta', tenantId);
      expect(res.map((i) => i.id)).toEqual(['igual', 'orto']);
    });

    it('porta ativa mas embedding indisponível → degrada para busca textual (FTS)', async () => {
      const { prisma } = makePrisma();
      const provider = fakeProvider({ embed: jest.fn().mockResolvedValue(null) });
      const service = new AiMemoryService(prisma, provider as never);
      const res = await service.findAll(tenantId, { q: 'consulta' }, 'u1');
      expect(provider.embed).toHaveBeenCalled();
      // FTS roda sob withTenant; pool semântico não é usado.
      expect(prisma.withTenant).toHaveBeenCalled();
      expect(res).toEqual([]);
    });
  });

  describe('backfill de embeddings (spec 075 fatia 5 — reprocessa o acervo antigo)', () => {
    function fakeProvider(
      over: Partial<{ isEnabled: boolean; model: string | null; embed: jest.Mock }> = {},
    ) {
      return {
        isEnabled: over.isEnabled ?? true,
        model: over.model ?? 'fake-model',
        embed: over.embed ?? jest.fn().mockResolvedValue([0.1, 0.2]),
      };
    }

    it('porta desligada (default): no-op honesto, sem tocar o banco', async () => {
      const { prisma, aiMemoryItem } = makePrisma();
      const service = new AiMemoryService(prisma); // DisabledEmbeddingProvider
      const res = await service.backfillEmbeddings(tenantId, {}, 'admin1');
      expect(res).toEqual({ enabled: false, scanned: 0, embedded: 0, failed: 0, remaining: 0 });
      expect(aiMemoryItem.findMany).not.toHaveBeenCalled();
      expect(aiMemoryItem.updateMany).not.toHaveBeenCalled();
      expect(aiMemoryItem.count).not.toHaveBeenCalled();
    });

    it('porta ativa: gera e grava o vetor dos itens sem embedding e conta o restante', async () => {
      const candidates = [
        { id: 'a', title: 'T', content: 'c1' },
        { id: 'b', title: null, content: 'c2' },
      ];
      const findMany = jest.fn().mockResolvedValue(candidates);
      const count = jest.fn().mockResolvedValue(0);
      const updateMany = jest.fn().mockResolvedValue({ count: 1 });
      const { prisma, aiMemoryItem, aiMemoryAccessLog } = makePrisma({
        findMany,
        count,
        updateMany,
      });
      const provider = fakeProvider();
      const service = new AiMemoryService(prisma, provider as never);
      const res = await service.backfillEmbeddings(tenantId, {}, 'admin1');
      expect(provider.embed).toHaveBeenCalledTimes(2);
      // texto montado como no upsert: `${title}\n${content}`.trim()
      expect(provider.embed).toHaveBeenNthCalledWith(1, 'T\nc1', tenantId);
      expect(provider.embed).toHaveBeenNthCalledWith(2, 'c2', tenantId);
      expect(updateMany).toHaveBeenCalledTimes(2);
      const data0 = updateMany.mock.calls[0][0].data;
      expect(data0.embedding).toEqual([0.1, 0.2]);
      expect(data0.embeddingModel).toBe('fake-model');
      // leitura/escrita/contagem sob RLS (GUC) — essencial para o contexto do cron.
      expect(prisma.withTenant).toHaveBeenCalled();
      expect(aiMemoryItem.count).toHaveBeenCalled();
      expect(res).toEqual({ enabled: true, scanned: 2, embedded: 2, failed: 0, remaining: 0 });
      expect(aiMemoryAccessLog.create).toHaveBeenCalled();
      expect(aiMemoryAccessLog.create.mock.calls[0][0].data.action).toBe('BACKFILL');
    });

    it('embedding indisponível em um item: conta em failed e não grava', async () => {
      const candidates = [{ id: 'a', title: null, content: 'c1' }];
      const findMany = jest.fn().mockResolvedValue(candidates);
      const count = jest.fn().mockResolvedValue(1);
      const updateMany = jest.fn();
      const { prisma } = makePrisma({ findMany, count, updateMany });
      const provider = fakeProvider({ embed: jest.fn().mockResolvedValue(null) });
      const service = new AiMemoryService(prisma, provider as never);
      const res = await service.backfillEmbeddings(tenantId, {}, 'admin1');
      expect(updateMany).not.toHaveBeenCalled();
      expect(res).toEqual({ enabled: true, scanned: 1, embedded: 0, failed: 1, remaining: 1 });
    });

    it('respeita o teto `max` por execução', async () => {
      const findMany = jest.fn().mockResolvedValue([]);
      const { prisma } = makePrisma({ findMany });
      const provider = fakeProvider();
      const service = new AiMemoryService(prisma, provider as never);
      await service.backfillEmbeddings(tenantId, { max: 7 }, 'admin1');
      expect(findMany.mock.calls[0][0].take).toBe(7);
    });

    it('backfillAllTenants: desligado → no-op (enabled:false, tenants:0)', async () => {
      const { prisma, tenant } = makePrisma();
      const service = new AiMemoryService(prisma);
      const res = await service.backfillAllTenants({});
      expect(res).toEqual({
        enabled: false,
        tenants: 0,
        scanned: 0,
        embedded: 0,
        failed: 0,
        remaining: 0,
      });
      expect(tenant.findMany).not.toHaveBeenCalled();
    });

    it('backfillAllTenants: ligado → itera tenants e agrega', async () => {
      const { prisma } = makePrisma({
        findMany: jest.fn().mockResolvedValue([]),
        count: jest.fn().mockResolvedValue(0),
        tenantFindMany: jest.fn().mockResolvedValue([{ id: 't1' }, { id: 't2' }]),
      });
      const provider = fakeProvider();
      const service = new AiMemoryService(prisma, provider as never);
      const res = await service.backfillAllTenants({});
      expect(res.enabled).toBe(true);
      expect(res.tenants).toBe(2);
    });
  });
});
