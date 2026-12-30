import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import {
  PaymentMethod,
  ServiceOrderEntryStatus,
  ServiceOrderItemKind,
  ServiceOrderStatus,
  ServiceOrderType,
  UserRole,
} from '../generated/prisma/client';
import { FakeDocumentPrisma } from '../common/testing/fake-document-prisma';
import { ProposalsService } from '../proposals/proposals.service';
import { ProposalItemKind } from '../generated/prisma/client';
import { ServiceOrdersService } from './service-orders.service';

const TENANT = 'tenant-a';
const diretor = { sub: 'admin-1', role: UserRole.ADMIN };
const gestor = { sub: 'manager-1', role: UserRole.MANAGER };
const comercial = { sub: 'sales-1', role: UserRole.SALES };
const tecnico = { sub: 'tech-1', role: UserRole.SUPPORT };
const outroTecnico = { sub: 'tech-2', role: UserRole.SUPPORT };
const leitura = { sub: 'viewer-1', role: UserRole.VIEWER };

function makeServices() {
  const prisma = new FakeDocumentPrisma();
  return {
    prisma,
    orders: new ServiceOrdersService(prisma as never),
    proposals: new ProposalsService(prisma as never),
  };
}

async function manualOrder(orders: ServiceOrdersService) {
  return orders.create(TENANT, gestor, {
    title: 'Troca de switch',
    companyId: 'company-1',
    assignedToId: 'tech-1',
    type: ServiceOrderType.CORRECTIVE_MAINTENANCE,
    areas: ['Redes estruturadas', 'CFTV'],
    problem: 'Rede caindo',
    travelValue: 80,
    discountPercent: 10,
    paymentMethod: PaymentMethod.PIX,
    pixKey: 'financeiro@exemplo.com.br',
    pixBeneficiary: 'Inova TI',
    warrantyDays: 90,
    items: [
      {
        kind: ServiceOrderItemKind.SERVICE,
        description: 'Diagnóstico e troca',
        quantity: 2,
        unitValue: 150,
        unitCost: 80,
      },
      {
        kind: ServiceOrderItemKind.MATERIAL,
        description: 'Switch 24 portas',
        quantity: 1,
        unitValue: 900,
        unitCost: 600,
      },
      {
        kind: ServiceOrderItemKind.EQUIPMENT,
        description: 'Switch antigo do cliente',
        brandModel: 'Genérico 16p',
        serialNumber: 'SN-123',
        accessories: 'Fonte',
      },
    ],
  });
}

// Spec 072: cliente completo + pagamento para passar no portão.
const clienteCompleto = {
  clientType: 'PJ' as const,
  clientName: 'Empresa Exemplo LTDA',
  clientDocument: '11.222.333/0001-81',
  clientContactName: 'Maria Responsável',
  clientPhone: '(31) 3333-4444',
  clientWhatsapp: '(31) 99999-8888',
  clientEmail: 'contato@empresaexemplo.com.br',
  clientPostalCode: '36400-000',
  clientAddressLine: 'Rua Exemplo',
  clientAddressNumber: '123',
  clientNeighborhood: 'Centro',
  clientCity: 'Conselheiro Lafaiete',
  clientState: 'MG',
  paymentMethod: 'PIX' as const,
  paymentOptions: [{ method: 'PIX' as const }, { method: 'CASH' as const }],
};

async function orderFromProposal() {
  const { prisma, orders, proposals } = makeServices();
  const draft = await proposals.create(TENANT, comercial, {
    title: 'CFTV',
    ...clienteCompleto,
    items: [
      { kind: ProposalItemKind.EQUIPMENT, description: 'Câmera', quantity: 2, unitValue: 500 },
      { kind: ProposalItemKind.SERVICE, description: 'Instalação', quantity: 1, unitValue: 800 },
    ],
  });
  await proposals.submitForApproval(TENANT, comercial, draft.id as string);
  await proposals.approve(TENANT, diretor, draft.id as string, {});
  const sent = await proposals.send(TENANT, comercial, draft.id as string);
  await proposals.publicAccept('inova', {
    token: sent.acceptanceToken as string,
    acceptedByName: 'Maria',
  });
  const order = await proposals.convertToServiceOrder(TENANT, gestor, draft.id as string, {
    assignedToId: 'tech-1',
  });
  return { prisma, orders, proposals, order };
}

describe('OS — criação e valores (backend calcula)', () => {
  it('calcula mão de obra, materiais, deslocamento e desconto %; equipamento é registro', async () => {
    const { orders } = makeServices();
    const order = await manualOrder(orders);
    expect(order.number).toMatch(/^OS-\d{4}-0001$/);
    expect(String(order.laborTotal)).toBe('300');
    expect(String(order.materialsTotal)).toBe('900');
    expect(String(order.subtotal)).toBe('1280'); // 300+900+80
    expect(String(order.discountValue)).toBe('128');
    expect(String(order.totalValue)).toBe('1152');
    expect(String(order.marginValue)).toBe('392'); // 1152 - (160+600)
  });

  it('recusa área fora da lista do backend e desconto % + R$ juntos', async () => {
    const { orders } = makeServices();
    await expect(
      orders.create(TENANT, gestor, { title: 'X', areas: ['Área inventada'] }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      orders.create(TENANT, gestor, { title: 'X', discountPercent: 10, discountValue: 50 }),
    ).rejects.toThrow(BadRequestException);
  });

  it('técnico e leitura não criam OS', async () => {
    const { orders } = makeServices();
    await expect(orders.create(TENANT, tecnico, { title: 'X' })).rejects.toThrow(
      ForbiddenException,
    );
    await expect(orders.create(TENANT, leitura, { title: 'X' })).rejects.toThrow(
      ForbiddenException,
    );
  });
});

describe('OS — técnico executa sem margem e sem alterar valor', () => {
  it('técnico vê só a OS dele, sem custo/margem; OS de outro técnico é 404', async () => {
    const { orders } = makeServices();
    const order = await manualOrder(orders);
    const seen = await orders.findOne(TENANT, tecnico, order.id as string);
    expect(seen).not.toHaveProperty('totalCost');
    expect(seen).not.toHaveProperty('marginValue');
    expect((seen.items as Record<string, unknown>[])[0]).not.toHaveProperty('unitCost');
    await expect(orders.findOne(TENANT, outroTecnico, order.id as string)).rejects.toThrow(
      NotFoundException,
    );
    const queue = await orders.findAll(TENANT, outroTecnico, { assignedToId: 'tech-1' });
    expect(queue).toHaveLength(0);
  });

  it('técnico registra diagnóstico, checklist, fotos, registro e conclui', async () => {
    const { orders } = makeServices();
    const order = await manualOrder(orders);
    await orders.updateExecution(TENANT, tecnico, order.id as string, {
      status: ServiceOrderStatus.IN_PROGRESS,
      diagnosis: 'Switch com porta queimada',
      checklist: { testesComCliente: true, fotosAntesDepois: true },
      photoUrls: ['https://exemplo.com/foto.jpg'],
    });
    const withEntry = await orders.addEntry(TENANT, tecnico, order.id as string, {
      arrivedAt: '2026-12-24T11:00:00.000Z',
      leftAt: '2026-12-24T13:00:00.000Z',
      status: ServiceOrderEntryStatus.COMPLETED,
      notes: 'Trocado e testado',
    });
    expect(withEntry.entries as unknown[]).toHaveLength(1);
    const completed = await orders.updateExecution(TENANT, tecnico, order.id as string, {
      status: ServiceOrderStatus.COMPLETED,
    });
    expect(completed.status).toBe(ServiceOrderStatus.COMPLETED);
    expect(completed.completedAt).toBeTruthy();
    // Valor não muda na execução.
    expect(String(completed.totalValue)).toBe('1152');
  });

  it('técnico não cancela, não pula transição e outro técnico não executa', async () => {
    const { orders } = makeServices();
    const order = await manualOrder(orders);
    await expect(
      orders.updateExecution(TENANT, tecnico, order.id as string, {
        status: ServiceOrderStatus.CANCELLED,
      }),
    ).rejects.toThrow(ConflictException);
    await expect(
      orders.updateExecution(TENANT, tecnico, order.id as string, {
        status: ServiceOrderStatus.COMPLETED,
      }),
    ).rejects.toThrow(ConflictException);
    await expect(
      orders.updateExecution(TENANT, outroTecnico, order.id as string, {
        diagnosis: 'invasão',
      }),
    ).rejects.toThrow(NotFoundException);
    await expect(
      orders.update(TENANT, tecnico, order.id as string, { travelValue: 0 }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('comercial não executa OS; leitura não escreve', async () => {
    const { orders } = makeServices();
    const order = await manualOrder(orders);
    await expect(
      orders.updateExecution(TENANT, comercial, order.id as string, { diagnosis: 'x' }),
    ).rejects.toThrow(ForbiddenException);
    await expect(orders.addEntry(TENANT, leitura, order.id as string, {})).rejects.toThrow(
      ForbiddenException,
    );
  });

  it('spec 050: addEntry do SUPPORT força o próprio técnico, ignorando dto.technicianId', async () => {
    const { orders } = makeServices();
    const order = await manualOrder(orders);
    const withEntry = await orders.addEntry(TENANT, tecnico, order.id as string, {
      technicianId: 'tech-2',
      notes: 'tentando lançar em nome de outro',
    });
    const entries = withEntry.entries as Record<string, unknown>[];
    expect(entries).toHaveLength(1);
    expect(entries[0]?.technicianId).toBe('tech-1');
  });

  it('spec 050: gestor pode registrar apontamento em nome do técnico', async () => {
    const { orders } = makeServices();
    const order = await manualOrder(orders);
    const withEntry = await orders.addEntry(TENANT, gestor, order.id as string, {
      technicianId: 'tech-1',
      notes: 'relato em papel conferido',
    });
    const entries = withEntry.entries as Record<string, unknown>[];
    expect(entries[0]?.technicianId).toBe('tech-1');
  });

  it('spec 050: VIEWER lê a OS sem photoUrls; técnico mantém as fotos da dele', async () => {
    const { orders } = makeServices();
    const order = await manualOrder(orders);
    await orders.updateExecution(TENANT, tecnico, order.id as string, {
      photoUrls: ['/service-orders/x/photos/foto.jpg'],
    });
    const viewerSeen = await orders.findOne(TENANT, leitura, order.id as string);
    expect(viewerSeen.photoUrls).toEqual([]);
    const techSeen = await orders.findOne(TENANT, tecnico, order.id as string);
    expect(techSeen.photoUrls).toEqual(['/service-orders/x/photos/foto.jpg']);
  });
});

describe('OS — valor aprovado travado e aceite do cliente', () => {
  it('gestor/comercial não alteram total de OS vinda de proposta; diretor altera auditado', async () => {
    const { prisma, orders, order } = await orderFromProposal();
    expect(String(order.totalValue)).toBe('1800');
    await expect(
      orders.update(TENANT, gestor, order.id as string, { travelValue: 100 }),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      orders.update(TENANT, comercial, order.id as string, { discountValue: 100 }),
    ).rejects.toThrow(ForbiddenException);
    const changed = await orders.update(TENANT, diretor, order.id as string, {
      travelValue: 100,
    });
    expect(String(changed.totalValue)).toBe('1900');
    expect(String(changed.approvedTotalValue)).toBe('1800');
    expect(
      prisma.auditLogs.some(
        (log) =>
          (log.metadata as Record<string, unknown>)?.event === 'approved_total_changed_by_director',
      ),
    ).toBe(true);
  });

  it('cliente aceita OS concluída por link, sem ver margem; token morre', async () => {
    const { orders } = makeServices();
    const order = await manualOrder(orders);
    await expect(orders.sendAcceptance(TENANT, gestor, order.id as string)).rejects.toThrow(
      ConflictException,
    );
    await orders.updateExecution(TENANT, tecnico, order.id as string, {
      status: ServiceOrderStatus.IN_PROGRESS,
    });
    await orders.updateExecution(TENANT, tecnico, order.id as string, {
      status: ServiceOrderStatus.COMPLETED,
      checklist: { garantiaExplicada: true, clienteOrientado: true },
    });
    const sent = await orders.sendAcceptance(TENANT, gestor, order.id as string);
    const view = await orders.publicView('inova', sent.acceptanceToken as string);
    expect(view).not.toHaveProperty('totalCost');
    expect(view).not.toHaveProperty('marginValue');
    expect(view.pixKey).toBe('financeiro@exemplo.com.br');
    expect(String(view.totalValue)).toBe('1152');

    const accepted = await orders.publicAccept('inova', {
      token: sent.acceptanceToken as string,
      acceptedByName: 'Maria Cliente',
    });
    expect(accepted.status).toBe(ServiceOrderStatus.DELIVERED);
    await expect(orders.publicView('inova', sent.acceptanceToken as string)).rejects.toThrow(
      NotFoundException,
    );
  });

  it('OS de outro tenant responde 404', async () => {
    const { orders } = makeServices();
    const order = await manualOrder(orders);
    await expect(orders.findOne('tenant-b', diretor, order.id as string)).rejects.toThrow(
      NotFoundException,
    );
  });
});

describe('OS — endereço do cliente (BuscaCEP)', () => {
  it('cria e edita endereço normalizado; edição parcial preserva o restante', async () => {
    const { orders } = makeServices();
    const order = await orders.create(TENANT, gestor, {
      title: 'Visita com endereço',
      clientPostalCode: '36400000',
      clientAddressLine: 'Rua Exemplo',
      clientCity: 'Conselheiro Lafaiete',
      clientState: 'mg',
      items: [],
    });
    expect(order.clientPostalCode).toBe('36400-000');
    expect(order.clientState).toBe('MG');

    const updated = await orders.update(TENANT, gestor, order.id as string, {
      clientAddressNumber: '456',
    });
    expect(updated.clientAddressNumber).toBe('456');
    expect(updated.clientAddressLine).toBe('Rua Exemplo');
    expect(updated.clientPostalCode).toBe('36400-000');
  });

  it('backend recusa CEP inválido na OS', async () => {
    const { orders } = makeServices();
    await expect(
      orders.create(TENANT, gestor, { title: 'X', clientPostalCode: 'abc', items: [] }),
    ).rejects.toThrow(BadRequestException);
  });
});

describe('OS — aceite com token idempotente (spec 061 fatia 5)', () => {
  const KEY = '11111111-2222-4333-8444-555555555555';
  const KEY2 = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

  async function completedOrder(orders: ServiceOrdersService) {
    const order = await manualOrder(orders);
    await orders.updateExecution(TENANT, tecnico, order.id as string, {
      status: ServiceOrderStatus.IN_PROGRESS,
    });
    await orders.updateExecution(TENANT, tecnico, order.id as string, {
      status: ServiceOrderStatus.COMPLETED,
      checklist: { garantiaExplicada: true, clienteOrientado: true },
    });
    return order.id as string;
  }

  it('retry com a mesma chave não rotaciona o token; replay sem token cru e sem nova auditoria', async () => {
    const { prisma, orders } = makeServices();
    const id = await completedOrder(orders);
    const attempt = { actorId: gestor.sub, idempotencyKey: KEY };
    const first = await orders.sendAcceptance(TENANT, gestor, id, attempt);
    expect(first.acceptanceToken).toBeTruthy();
    expect(first.idempotencyReplayed).toBe(false);

    const replay = await orders.sendAcceptance(TENANT, gestor, id, attempt);
    expect(replay.idempotencyReplayed).toBe(true);
    expect(replay.acceptanceToken).toBeNull();
    const view = await orders.publicView('inova', first.acceptanceToken as string);
    expect(view.status).toBe(ServiceOrderStatus.COMPLETED);
    const audits = prisma.auditLogs.filter(
      (log) => (log.metadata as Record<string, unknown>)?.event === 'acceptance_sent',
    );
    expect(audits).toHaveLength(1);
    expect(JSON.stringify(prisma.idempotencyRecords)).not.toContain(
      first.acceptanceToken as string,
    );
  });

  it('chave nova rotaciona; mesma chave em outra OS é 422; replay após rebaixamento é negado', async () => {
    const { prisma, orders } = makeServices();
    const id = await completedOrder(orders);
    const otherId = await completedOrder(orders);
    const attempt = { actorId: gestor.sub, idempotencyKey: KEY };
    const first = await orders.sendAcceptance(TENANT, gestor, id, attempt);
    await expect(orders.sendAcceptance(TENANT, gestor, otherId, attempt)).rejects.toMatchObject({
      status: 422,
    });
    const second = await orders.sendAcceptance(TENANT, gestor, id, {
      actorId: gestor.sub,
      idempotencyKey: KEY2,
    });
    expect(second.acceptanceToken).not.toBe(first.acceptanceToken);
    await expect(orders.publicView('inova', first.acceptanceToken as string)).rejects.toThrow(
      NotFoundException,
    );
    const user = prisma.users.find((u) => u.id === gestor.sub);
    if (user) user.role = UserRole.SUPPORT;
    await expect(orders.sendAcceptance(TENANT, gestor, id, attempt)).rejects.toThrow(
      ForbiddenException,
    );
  });
});
