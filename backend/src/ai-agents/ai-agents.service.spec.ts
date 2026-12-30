import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { MemoryKind, MemoryScope, UserRole } from '../generated/prisma/client';
import { AiAgentsService } from './ai-agents.service';

describe('AiAgentsService (Spec 039)', () => {
  const tenantA = 'tenant-a';
  const prisma = {
    aiSuggestion: {
      create: jest.fn(),
      findMany: jest.fn(),
      findFirst: jest.fn(),
      update: jest.fn(),
    },
    auditLog: { create: jest.fn() },
    lead: { count: jest.fn() },
    conversation: { count: jest.fn() },
    proposal: { count: jest.fn() },
  };
  const events = {
    publish: jest.fn(),
    publishInTx: jest.fn().mockResolvedValue({ eventId: 'ev-1', duplicate: false }),
    dispatchAfterCommit: jest.fn().mockResolvedValue(undefined),
  };
  // Spec 061 fatia 3: run/decide na transação do núcleo (fake = tx).
  (prisma as Record<string, unknown>).withTenant = jest.fn(
    (_t: string, fn: (tx: unknown) => Promise<unknown>) => fn(prisma),
  );
  (prisma as Record<string, unknown>).$queryRaw = jest.fn().mockResolvedValue([{ id: 'claim-1' }]);
  (prisma as Record<string, unknown>).$executeRaw = jest.fn().mockResolvedValue(1);
  let service: AiAgentsService;

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.aiSuggestion.create.mockImplementation(({ data }: never) =>
      Promise.resolve({
        id: 'run-1',
        createdAt: new Date(),
        ...(data as object),
      }),
    );
    prisma.auditLog.create.mockResolvedValue({});
    events.publish.mockResolvedValue(undefined);
    service = new AiAgentsService(prisma as never, events as never);
  });

  it('atendimento sugere rascunho pendente de aprovação, sem enviar nada', async () => {
    const run = await service.run(tenantA, UserRole.SALES, 'user-1', 'atendimento', {
      context: 'Cliente quer orçamento de câmeras para a loja',
    });
    expect(run.status).toBe('pending_approval');
    expect(run.action).toBe('draft_reply');
    expect(run.content).toContain('orçamento');
    expect(prisma.aiSuggestion.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          tenantId: tenantA,
          kind: 'agent:atendimento',
        }),
      }),
    );
  });

  it('comercial nunca define preço na sugestão', async () => {
    const run = await service.run(tenantA, UserRole.SALES, 'user-1', 'comercial', {
      context: 'Lead pediu proposta de rede estruturada',
    });
    expect(run.content).not.toMatch(/R\$\s?\d/);
    expect(run.action).toBe('draft_proposal_outline');
  });

  it('VIEWER e papel fora da matriz são barrados no backend', async () => {
    await expect(
      service.run(tenantA, UserRole.VIEWER, 'u', 'atendimento', {
        context: 'oi',
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    // Spec 048: técnico (SUPPORT) não acessa agentes de IA.
    await expect(
      service.run(tenantA, UserRole.SUPPORT, 'u', 'atendimento', {
        context: 'oi',
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.run(tenantA, UserRole.SUPPORT, 'u', 'tecnico', { context: 'oi' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.run(tenantA, UserRole.SALES, 'u', 'gestor', { context: 'oi' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.aiSuggestion.create).not.toHaveBeenCalled();
  });

  it('contexto com segredo é recusado e não persistido', async () => {
    await expect(
      service.run(tenantA, UserRole.ADMIN, 'u', 'atendimento', {
        context: 'minha senha: abc123456',
      }),
    ).rejects.toThrow();
    expect(prisma.aiSuggestion.create).not.toHaveBeenCalled();
  });

  it('gestor resume contagens só do tenant', async () => {
    prisma.lead.count.mockResolvedValue(3);
    prisma.conversation.count.mockResolvedValue(2);
    prisma.proposal.count.mockResolvedValue(1);
    const run = await service.run(tenantA, UserRole.MANAGER, 'u', 'gestor', {
      context: 'dia',
    });
    expect(run.content).toContain('3');
    expect(prisma.lead.count).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ tenantId: tenantA }),
      }),
    );
  });

  it('aprovação humana decide uma vez; segunda decisão é 409', async () => {
    prisma.aiSuggestion.findFirst.mockResolvedValue({
      id: 'run-1',
      tenantId: tenantA,
      kind: 'agent:atendimento',
      content: 'rascunho',
      metadata: {
        agentId: 'atendimento',
        action: 'draft_reply',
        status: 'pending_approval',
      },
    });
    prisma.aiSuggestion.update.mockImplementation(({ data }: never) =>
      Promise.resolve({
        id: 'run-1',
        kind: 'agent:atendimento',
        content: 'rascunho',
        ...(data as object),
      }),
    );
    const decided = await service.decide(tenantA, UserRole.MANAGER, 'boss', 'run-1', 'approve');
    expect(decided.status).toBe('approved_for_human_execution');
    expect(prisma.aiSuggestion.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ tenantId: tenantA }),
      }),
    );

    prisma.aiSuggestion.findFirst.mockResolvedValue({
      id: 'run-1',
      tenantId: tenantA,
      kind: 'agent:atendimento',
      content: 'rascunho',
      metadata: {
        agentId: 'atendimento',
        action: 'draft_reply',
        status: 'approved_for_human_execution',
      },
    });
    await expect(
      service.decide(tenantA, UserRole.MANAGER, 'boss', 'run-1', 'reject'),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('corrida de outro tenant não é encontrada', async () => {
    prisma.aiSuggestion.findFirst.mockResolvedValue(null);
    await expect(
      service.decide('tenant-b', UserRole.ADMIN, 'u', 'run-1', 'approve'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  describe('memória como contexto (spec 075 fatia 4)', () => {
    const mem = (id: string, over: Partial<Record<string, unknown>> = {}) => ({
      id,
      scope: MemoryScope.TENANT,
      kind: MemoryKind.FACT,
      title: `fato ${id}`,
      importance: 50,
      ...over,
    });

    it('sem AiMemoryService injetado, o run segue igual e memory vem vazio', async () => {
      const run = await service.run(tenantA, UserRole.SALES, 'user-1', 'atendimento', {
        context: 'Cliente quer orçamento de câmeras',
      });
      expect(run.status).toBe('pending_approval');
      expect(run.memory).toEqual([]);
    });

    it('recupera memória nos escopos certos e anexa ao resultado e ao metadata', async () => {
      const memory = {
        context: jest
          .fn()
          .mockResolvedValueOnce([mem('t1', { importance: 90 })])
          .mockResolvedValueOnce([mem('c1', { scope: MemoryScope.CONVERSATION, importance: 10 })]),
      };
      const svc = new AiAgentsService(prisma as never, events as never, undefined, memory as never);
      const run = await svc.run(tenantA, UserRole.ADMIN, 'user-1', 'atendimento', {
        context: 'Cliente quer agendar visita',
        conversationId: 'conv-9',
      });
      // dois escopos: TENANT (sem subjectId) e CONVERSATION (subjectId = conversationId)
      expect(memory.context).toHaveBeenCalledTimes(2);
      expect(memory.context).toHaveBeenNthCalledWith(
        1,
        tenantA,
        expect.objectContaining({ scope: MemoryScope.TENANT, q: 'Cliente quer agendar visita' }),
        'user-1',
      );
      expect(memory.context).toHaveBeenNthCalledWith(
        2,
        tenantA,
        expect.objectContaining({ scope: MemoryScope.CONVERSATION, subjectId: 'conv-9' }),
        'user-1',
      );
      // ordenado por importância desc; forma compacta (sem conteúdo cru)
      expect(run.memory?.map((m) => m.id)).toEqual(['t1', 'c1']);
      expect(run.memory?.[0]).toEqual(
        expect.objectContaining({ id: 't1', scope: MemoryScope.TENANT, importance: 90 }),
      );
      const data = prisma.aiSuggestion.create.mock.calls[0][0].data;
      expect(data.metadata.memoryContext.map((m: { id: string }) => m.id)).toEqual(['t1', 'c1']);
      // cópia persistida nunca leva título (Spec 075)
      for (const entry of data.metadata.memoryContext) {
        expect(entry).not.toHaveProperty('title');
      }
    });

    it('memória não entra no rascunho enviável (preço na memória não quebra a guarda)', async () => {
      const memory = {
        context: jest.fn().mockResolvedValue([mem('p1', { title: 'orçamento anterior R$ 500' })]),
      };
      const svc = new AiAgentsService(prisma as never, events as never, undefined, memory as never);
      const run = await svc.run(tenantA, UserRole.MANAGER, 'user-1', 'comercial', {
        context: 'Lead pediu proposta de rede',
      });
      expect(run.content).not.toMatch(/R\$\s?\d/);
      expect(run.memory?.[0].title).toContain('R$ 500');
    });

    it('busca de memória que lança degrada honesto: run segue, memory vazio', async () => {
      const memory = { context: jest.fn().mockRejectedValue(new Error('memória fora do ar')) };
      const svc = new AiAgentsService(prisma as never, events as never, undefined, memory as never);
      const run = await svc.run(tenantA, UserRole.ADMIN, 'user-1', 'atendimento', {
        context: 'Cliente quer orçamento',
      });
      expect(run.status).toBe('pending_approval');
      expect(run.memory).toEqual([]);
    });

    it('SALES não recebe memória nem título via agente (Spec 075)', async () => {
      const memory = {
        context: jest.fn().mockResolvedValue([mem('t1', { title: 'segredo comercial' })]),
      };
      const svc = new AiAgentsService(prisma as never, events as never, undefined, memory as never);
      const run = await svc.run(tenantA, UserRole.SALES, 'user-1', 'atendimento', {
        context: 'Cliente quer orçamento',
        conversationId: 'conv-9',
      });
      expect(memory.context).not.toHaveBeenCalled();
      expect(run.memory).toEqual([]);
      const data = prisma.aiSuggestion.create.mock.calls[0][0].data;
      expect(data.metadata.memoryContext).toEqual([]);
    });

    it('replay/listagem reconstrói memory a partir do metadata.memoryContext', async () => {
      prisma.aiSuggestion.findMany.mockResolvedValue([
        {
          id: 'run-9',
          kind: 'agent:atendimento',
          content: 'rascunho',
          createdAt: new Date(),
          metadata: {
            agentId: 'atendimento',
            action: 'draft_reply',
            status: 'pending_approval',
            memoryContext: [
              {
                id: 'm1',
                scope: MemoryScope.TENANT,
                kind: MemoryKind.PREFERENCE,
                title: 'pref',
                importance: 70,
              },
            ],
          },
        },
      ]);
      const runs = await service.listRuns(tenantA, UserRole.ADMIN);
      expect(runs[0].memory).toEqual([
        expect.objectContaining({ id: 'm1', scope: MemoryScope.TENANT, title: 'pref' }),
      ]);
      // cópia antiga com título não vaza para SALES na listagem
      const salesRuns = await service.listRuns(tenantA, UserRole.SALES);
      expect(salesRuns[0].memory?.[0].title).toBeNull();
    });
  });
});
