import { LgpdService } from './lgpd.service';
import { MemoryScope } from '../generated/prisma/client';

/**
 * Spec 075 fatia 2 — o purge LGPD esquece a memória de IA do titular expurgado
 * (direito ao esquecimento, incl. resumos de conversa), apaga memória expirada
 * e access_log >12 meses (retenção b3). Conversa/mensagem fonte não são
 * apagadas por ESTE purge (soft-delete); a retenção delas é política própria,
 * e o resumo derivado expira em 12 meses — sem retenção ilimitada da memória.
 * Mocks tipados (sem `any`) para passar no eslint `--max-warnings 0`.
 */
function buildTx() {
  const deleteMany = jest.fn().mockResolvedValue({ count: 0 });
  const conversationDelete = jest.fn().mockResolvedValue({ count: 0 });
  const messageDelete = jest.fn().mockResolvedValue({ count: 0 });
  const tx = {
    company: { deleteMany, findMany: jest.fn().mockResolvedValue([]) },
    contact: {
      deleteMany,
      findMany: jest.fn().mockResolvedValue([{ id: 'ct1' }, { id: 'ct2' }]),
    },
    lead: { deleteMany, findMany: jest.fn().mockResolvedValue([{ id: 'ld1' }]) },
    opportunity: { deleteMany },
    task: { deleteMany },
    product: { deleteMany },
    service: { deleteMany },
    refreshToken: { deleteMany },
    auditLog: { deleteMany },
    fieldClientLink: { deleteMany },
    proposal: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
    serviceOrder: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
    notificationDelivery: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
    idempotencyRecord: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
    fieldSyncOperation: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
    // Fonte omnichannel: este purge (soft-delete) não apaga conversa/mensagem.
    conversation: { deleteMany: conversationDelete },
    conversationMessage: { deleteMany: messageDelete },
  };
  return { tx, conversationDelete, messageDelete };
}

function makePrisma(tx: ReturnType<typeof buildTx>['tx']) {
  return {
    tenant: { findMany: jest.fn().mockResolvedValue([{ id: 't1' }]) },
    withTenant: jest.fn((_t: string, fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
  };
}

const config = { get: jest.fn((_k: string, d?: string) => d) };

describe('LgpdService spec 075 fatia 2 — forget de memória + retenção b3', () => {
  it('esquece a memória de IA dos titulares expurgados na mesma tx e conta o total', async () => {
    const { tx } = buildTx();
    const prisma = makePrisma(tx);
    const aiMemory = {
      forgetSubjectsInTx: jest.fn((_tx: unknown, _t: string, _scope: MemoryScope, ids: string[]) =>
        Promise.resolve({ forgotten: ids.length }),
      ),
      purgeExpiredInTx: jest
        .fn()
        .mockResolvedValue({
          expiredItemsDeleted: 4,
          accessLogsDeleted: 5,
          metadataCopiesCleaned: 1,
        }),
    };
    const svc = new LgpdService(prisma as never, config as never, aiMemory as never);
    const result = await svc.purgeExpired();

    expect(tx.contact.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ tenantId: 't1' }) }),
    );
    expect(aiMemory.forgetSubjectsInTx).toHaveBeenCalledWith(tx, 't1', MemoryScope.CONTACT, [
      'ct1',
      'ct2',
    ]);
    expect(aiMemory.forgetSubjectsInTx).toHaveBeenCalledWith(tx, 't1', MemoryScope.LEAD, ['ld1']);
    expect(aiMemory.forgetSubjectsInTx).toHaveBeenCalledWith(tx, 't1', MemoryScope.COMPANY, []);
    // 2 (contact) + 1 (lead) + 0 (company)
    expect(result.purged.aiMemoriesForgotten).toBe(3);
    expect(aiMemory.purgeExpiredInTx).toHaveBeenCalledWith(tx, 't1');
    expect(result.purged.aiMemoriesExpiredDeleted).toBe(4);
    expect(result.purged.aiMemoryAccessLogsDeleted).toBe(5);
  });

  it('purge de soft-deleted não deleta conversa/mensagem fonte (memória expira via b3)', async () => {
    const { tx, conversationDelete, messageDelete } = buildTx();
    const prisma = makePrisma(tx);
    const aiMemory = {
      forgetSubjectsInTx: jest.fn().mockResolvedValue({ forgotten: 0 }),
      purgeExpiredInTx: jest
        .fn()
        .mockResolvedValue({
          expiredItemsDeleted: 0,
          accessLogsDeleted: 0,
          metadataCopiesCleaned: 0,
        }),
    };
    const svc = new LgpdService(prisma as never, config as never, aiMemory as never);
    await svc.purgeExpired();
    expect(conversationDelete).not.toHaveBeenCalled();
    expect(messageDelete).not.toHaveBeenCalled();
  });

  it('sem AiMemoryService injetado, o purge não coleta ids nem esquece (compat)', async () => {
    const { tx } = buildTx();
    const prisma = makePrisma(tx);
    const svc = new LgpdService(prisma as never, config as never);
    const result = await svc.purgeExpired();
    expect(tx.contact.findMany).not.toHaveBeenCalled();
    expect(result.purged.aiMemoriesForgotten).toBe(0);
  });
});
