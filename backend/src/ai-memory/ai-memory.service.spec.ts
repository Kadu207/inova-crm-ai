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
}

function makePrisma(over: Partial<Delegate> = {}) {
  const aiMemoryItem: Delegate = {
    findFirst: over.findFirst ?? jest.fn(),
    findMany: over.findMany ?? jest.fn().mockResolvedValue([]),
    create: over.create ?? jest.fn().mockResolvedValue({ id: 'm1' }),
    update: over.update ?? jest.fn().mockResolvedValue({ id: 'm1' }),
    updateMany: over.updateMany ?? jest.fn().mockResolvedValue({ count: 0 }),
  };
  const aiMemoryAccessLog = { create: jest.fn().mockResolvedValue({}) };
  const tx = { aiMemoryItem, $queryRaw: jest.fn().mockResolvedValue([]) };
  const prisma = {
    aiMemoryItem,
    aiMemoryAccessLog,
    withTenant: jest.fn((_t: string, fn: (tx: unknown) => unknown) => fn(tx)),
  };
  return { prisma: prisma as unknown as PrismaService, aiMemoryItem, aiMemoryAccessLog };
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
      expect(aiMemoryItem.update).toHaveBeenCalledTimes(1);
      const data = aiMemoryItem.update.mock.calls[0][0].data;
      expect(data.occurrences).toEqual({ increment: 1 });
      expect(data.importance).toBe(10);
      expect(data.status).toBe(MemoryStatus.ACTIVE);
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

  describe('forgetSubjectsInTx (spec 072 fatia 2 — forget em lote no purge)', () => {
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

  describe('embeddings (spec 072 fatia 3 — busca semântica, off por default)', () => {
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
});
