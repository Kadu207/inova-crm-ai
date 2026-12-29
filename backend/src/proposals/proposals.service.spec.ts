import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { ProposalItemKind, ProposalStatus, UserRole } from '../generated/prisma/client';
import { FakeDocumentPrisma } from '../common/testing/fake-document-prisma';
import { ProposalsService } from './proposals.service';

const TENANT = 'tenant-a';
const diretor = { sub: 'admin-1', role: UserRole.ADMIN };
const gestor = { sub: 'manager-1', role: UserRole.MANAGER };
const comercial = { sub: 'sales-1', role: UserRole.SALES };
const tecnico = { sub: 'tech-1', role: UserRole.SUPPORT };
const leitura = { sub: 'viewer-1', role: UserRole.VIEWER };

function makeService() {
  const prisma = new FakeDocumentPrisma();
  const service = new ProposalsService(prisma as never);
  return { prisma, service };
}

const items = [
  {
    kind: ProposalItemKind.EQUIPMENT,
    description: 'Câmera IP',
    quantity: 4,
    unitValue: 500,
    unitCost: 300,
  },
  {
    kind: ProposalItemKind.SERVICE,
    description: 'Instalação e configuração',
    quantity: 1,
    unitValue: 1200,
    unitCost: 600,
  },
  {
    kind: ProposalItemKind.OPTIONAL,
    description: 'Contrato de manutenção mensal',
    quantity: 1,
    unitValue: 350,
    unitCost: 150,
  },
];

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

async function draftProposal(service: ProposalsService) {
  return service.create(TENANT, comercial, {
    title: 'CFTV loja',
    ...clienteCompleto,
    leadId: 'lead-1',
    companyId: 'company-1',
    discountValue: 200,
    items,
  });
}

async function sentProposal(service: ProposalsService) {
  const draft = await draftProposal(service);
  await service.submitForApproval(TENANT, comercial, draft.id as string);
  await service.approve(TENANT, diretor, draft.id as string, { note: 'ok' });
  return service.send(TENANT, comercial, draft.id as string);
}

describe('Propostas — criação e totais (backend calcula)', () => {
  it('cria a partir do lead com número sequencial e totais dos itens', async () => {
    const { service } = makeService();
    const proposal = await draftProposal(service);
    expect(proposal.number).toMatch(/^PROP-\d{4}-0001$/);
    expect(proposal.status).toBe(ProposalStatus.DRAFT);
    expect(String(proposal.subtotalEquipment)).toBe('2000');
    expect(String(proposal.subtotalServices)).toBe('1200');
    // Opcional fora do total até o cliente aceitar.
    expect(String(proposal.optionalsTotal)).toBe('0');
    expect(String(proposal.totalValue)).toBe('3000'); // 2000+1200-200
    expect(String(proposal.totalCost)).toBe('1800');
    expect(String(proposal.marginValue)).toBe('1200');
  });

  it('recusa desconto maior que equipamentos + serviços', async () => {
    const { service } = makeService();
    await expect(
      service.create(TENANT, comercial, { title: 'X', discountValue: 99999, items }),
    ).rejects.toThrow(BadRequestException);
  });

  it('recusa lead de outro tenant como inexistente', async () => {
    const { service } = makeService();
    await expect(
      service.create(TENANT, comercial, { title: 'X', leadId: 'lead-de-outro-tenant', items }),
    ).rejects.toThrow(BadRequestException);
  });

  it('PATCH não aceita status nem total digitado', async () => {
    const { service } = makeService();
    const draft = await draftProposal(service);
    await expect(
      service.update(TENANT, comercial, draft.id as string, { status: ProposalStatus.ACCEPTED }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      service.update(TENANT, comercial, draft.id as string, { totalValue: 1 }),
    ).rejects.toThrow(BadRequestException);
  });
});

describe('Propostas — hierarquia e acesso negado', () => {
  it('técnico e leitura não criam nem editam proposta', async () => {
    const { service } = makeService();
    await expect(service.create(TENANT, tecnico, { title: 'X', items })).rejects.toThrow(
      ForbiddenException,
    );
    await expect(service.create(TENANT, leitura, { title: 'X', items })).rejects.toThrow(
      ForbiddenException,
    );
    const draft = await draftProposal(service);
    await expect(
      service.update(TENANT, tecnico, draft.id as string, { title: 'Y' }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('gestor/comercial não aprovam; só o diretor aprova desconto e margem', async () => {
    const { service } = makeService();
    const draft = await draftProposal(service);
    await service.submitForApproval(TENANT, gestor, draft.id as string);
    await expect(service.approve(TENANT, gestor, draft.id as string, {})).rejects.toThrow(
      ForbiddenException,
    );
    await expect(service.approve(TENANT, comercial, draft.id as string, {})).rejects.toThrow(
      ForbiddenException,
    );
    await expect(service.approve(TENANT, tecnico, draft.id as string, {})).rejects.toThrow(
      ForbiddenException,
    );
    const approved = await service.approve(TENANT, diretor, draft.id as string, {});
    expect(approved.status).toBe(ProposalStatus.APPROVED);
    expect(approved.approvedById).toBe('admin-1');
  });

  it('sem aprovação do diretor não envia ao cliente', async () => {
    const { service } = makeService();
    const draft = await draftProposal(service);
    await expect(service.send(TENANT, comercial, draft.id as string)).rejects.toThrow(
      ConflictException,
    );
    await service.submitForApproval(TENANT, comercial, draft.id as string);
    await expect(service.send(TENANT, comercial, draft.id as string)).rejects.toThrow(
      ConflictException,
    );
  });

  it('técnico/leitura leem sem custo, margem nem nota interna', async () => {
    const { service } = makeService();
    const draft = await draftProposal(service);
    for (const actor of [tecnico, leitura]) {
      const seen = await service.findOne(TENANT, actor, draft.id as string);
      expect(seen).not.toHaveProperty('totalCost');
      expect(seen).not.toHaveProperty('marginValue');
      expect(seen).not.toHaveProperty('approvalNote');
      expect(seen).not.toHaveProperty('acceptanceTokenHash');
      const seenItems = seen.items as Record<string, unknown>[];
      expect(seenItems[0]).not.toHaveProperty('unitCost');
    }
  });

  it('proposta de outro tenant responde 404', async () => {
    const { service } = makeService();
    const draft = await draftProposal(service);
    await expect(service.findOne('tenant-b', diretor, draft.id as string)).rejects.toThrow(
      NotFoundException,
    );
  });

  it('proposta enviada é imutável', async () => {
    const { service } = makeService();
    const sent = await sentProposal(service);
    await expect(
      service.update(TENANT, comercial, sent.id as string, { title: 'Mudou' }),
    ).rejects.toThrow(ConflictException);
  });
});

describe('Propostas — aceite do cliente por link e conversão em OS', () => {
  it('cliente aceita marcando opcional; total recalcula e token é consumido', async () => {
    const { service } = makeService();
    const sent = await sentProposal(service);
    const token = sent.acceptanceToken as string;
    const view = await service.publicView('inova', token);
    expect(view).not.toHaveProperty('totalCost');
    expect(view).not.toHaveProperty('marginValue');
    const optional = (view.items as Record<string, unknown>[]).find(
      (item) => item.kind === ProposalItemKind.OPTIONAL,
    );

    const accepted = await service.publicAccept('inova', {
      token,
      acceptedByName: 'Maria Cliente',
      acceptedByDocument: '123.456.789-00',
      acceptedOptionalItemIds: [optional?.id as string],
    });
    expect(accepted.status).toBe(ProposalStatus.ACCEPTED);
    expect(String(accepted.optionalsTotal)).toBe('350');
    expect(String(accepted.totalValue)).toBe('3350'); // 3000 + opcional
    expect(accepted.acceptedByName).toBe('Maria Cliente');

    // Token reutilizado não funciona de novo.
    await expect(service.publicView('inova', token)).rejects.toThrow(NotFoundException);
  });

  it('token errado ou opcional de outra proposta são recusados sem alterar', async () => {
    const { service } = makeService();
    const sent = await sentProposal(service);
    await expect(service.publicView('inova', 'token-errado')).rejects.toThrow(NotFoundException);
    await expect(
      service.publicAccept('inova', {
        token: sent.acceptanceToken as string,
        acceptedByName: 'Maria',
        acceptedOptionalItemIds: ['item-de-outra-proposta'],
      }),
    ).rejects.toThrow(BadRequestException);
    const still = await service.findOne(TENANT, comercial, sent.id as string);
    expect(still.status).toBe(ProposalStatus.SENT);
  });

  it('cliente recusa com motivo e o link morre', async () => {
    const { service } = makeService();
    const sent = await sentProposal(service);
    const rejected = await service.publicReject('inova', {
      token: sent.acceptanceToken as string,
      reason: 'Preço acima do orçamento',
    });
    expect(rejected.status).toBe(ProposalStatus.REJECTED);
    await expect(service.publicView('inova', sent.acceptanceToken as string)).rejects.toThrow(
      NotFoundException,
    );
  });

  it('converte aceita em OS com snapshot aprovado; converter de novo é idempotente', async () => {
    const { prisma, service } = makeService();
    const sent = await sentProposal(service);
    const view = await service.publicView('inova', sent.acceptanceToken as string);
    const optional = (view.items as Record<string, unknown>[]).find(
      (item) => item.kind === ProposalItemKind.OPTIONAL,
    );
    await service.publicAccept('inova', {
      token: sent.acceptanceToken as string,
      acceptedByName: 'Maria Cliente',
      acceptedOptionalItemIds: [optional?.id as string],
    });

    const order = await service.convertToServiceOrder(TENANT, gestor, sent.id as string, {
      assignedToId: 'tech-1',
      calendarEventId: 'event-1',
    });
    expect(order.number).toMatch(/^OS-\d{4}-0001$/);
    expect(String(order.approvedTotalValue)).toBe('3350');
    expect(String(order.totalValue)).toBe('3350');
    expect(String(order.materialsTotal)).toBe('2000'); // equipamentos vendidos
    expect(String(order.laborTotal)).toBe('1550'); // serviço + opcional aceito
    expect(order.assignedToId).toBe('tech-1');

    const again = await service.convertToServiceOrder(TENANT, gestor, sent.id as string, {});
    expect(again.id).toBe(order.id);
    expect(prisma.serviceOrders).toHaveLength(1);
  });

  it('não converte proposta não aceita; técnico não converte', async () => {
    const { service } = makeService();
    const sent = await sentProposal(service);
    await expect(
      service.convertToServiceOrder(TENANT, gestor, sent.id as string, {}),
    ).rejects.toThrow(ConflictException);
    await service.publicAccept('inova', {
      token: sent.acceptanceToken as string,
      acceptedByName: 'Maria',
    });
    await expect(
      service.convertToServiceOrder(TENANT, tecnico, sent.id as string, {}),
    ).rejects.toThrow(ForbiddenException);
  });
});

describe('Propostas — endereço do cliente (BuscaCEP)', () => {
  it('grava endereço normalizado e copia o snapshot para a OS na conversão', async () => {
    const { service } = makeService();
    const draft = await service.create(TENANT, comercial, {
      title: 'CFTV com endereço',
      ...clienteCompleto,
      leadId: 'lead-1',
      clientPostalCode: '36400000',
      clientAddressLine: ' Rua Exemplo ',
      clientAddressNumber: '123',
      clientNeighborhood: 'Centro',
      clientCity: 'Conselheiro Lafaiete',
      clientState: 'mg',
      items,
    });
    expect(draft.clientPostalCode).toBe('36400-000');
    expect(draft.clientAddressLine).toBe('Rua Exemplo');
    expect(draft.clientState).toBe('MG');

    await service.submitForApproval(TENANT, comercial, draft.id as string);
    await service.approve(TENANT, diretor, draft.id as string, {});
    const sent = await service.send(TENANT, comercial, draft.id as string);
    await service.publicAccept('inova', {
      token: sent.acceptanceToken as string,
      acceptedByName: 'Maria Cliente',
    });
    const order = await service.convertToServiceOrder(TENANT, gestor, draft.id as string, {});
    expect(order.clientPostalCode).toBe('36400-000');
    expect(order.clientAddressLine).toBe('Rua Exemplo');
    expect(order.clientAddressNumber).toBe('123');
    expect(order.clientCity).toBe('Conselheiro Lafaiete');
    expect(order.clientState).toBe('MG');
  });

  it('backend recusa CEP/UF inválidos mesmo sem passar pela tela', async () => {
    const { service } = makeService();
    await expect(
      service.create(TENANT, comercial, { title: 'X', clientPostalCode: '123', items }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      service.create(TENANT, comercial, { title: 'X', clientState: 'XX', items }),
    ).rejects.toThrow(BadRequestException);
  });
});

describe('Propostas — reenvio com token idempotente (spec 061 fatia 5)', () => {
  const KEY = '11111111-2222-4333-8444-555555555555';
  const KEY2 = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

  async function approvedProposal(service: ProposalsService) {
    const draft = await draftProposal(service);
    await service.submitForApproval(TENANT, comercial, draft.id as string);
    await service.approve(TENANT, diretor, draft.id as string, { note: 'ok' });
    return draft.id as string;
  }

  it('retry com a mesma chave não rotaciona o token nem republica auditoria; replay sem token cru', async () => {
    const { prisma, service } = makeService();
    const id = await approvedProposal(service);
    const attempt = { actorId: comercial.sub, idempotencyKey: KEY };
    const first = await service.send(TENANT, comercial, id, attempt);
    expect(first.acceptanceToken).toBeTruthy();
    expect(first.idempotencyReplayed).toBe(false);

    const replay = await service.send(TENANT, comercial, id, attempt);
    expect(replay.idempotencyReplayed).toBe(true);
    expect(replay.acceptanceToken).toBeNull();
    // O link da primeira tentativa continua válido (não foi invalidado).
    const view = await service.publicView('inova', first.acceptanceToken as string);
    expect(view.status).toBe(ProposalStatus.SENT);
    const sentAudits = prisma.auditLogs.filter((log) =>
      ['sent_to_client', 'resent_to_client'].includes(
        (log.metadata as Record<string, unknown>)?.event as string,
      ),
    );
    expect(sentAudits).toHaveLength(1);
    // Snapshot nunca guarda o token cru.
    expect(JSON.stringify(prisma.idempotencyRecords)).not.toContain(
      first.acceptanceToken as string,
    );
  });

  it('chave nova é reenvio intencional: rotaciona e invalida o link anterior', async () => {
    const { service } = makeService();
    const id = await approvedProposal(service);
    const first = await service.send(TENANT, comercial, id, {
      actorId: comercial.sub,
      idempotencyKey: KEY,
    });
    const second = await service.send(TENANT, comercial, id, {
      actorId: comercial.sub,
      idempotencyKey: KEY2,
    });
    expect(second.acceptanceToken).toBeTruthy();
    expect(second.acceptanceToken).not.toBe(first.acceptanceToken);
    await expect(service.publicView('inova', first.acceptanceToken as string)).rejects.toThrow(
      NotFoundException,
    );
    expect((await service.publicView('inova', second.acceptanceToken as string)).status).toBe(
      ProposalStatus.SENT,
    );
  });

  it('mesma chave em outra proposta é 422 sem executar; replay após rebaixamento é negado', async () => {
    const { prisma, service } = makeService();
    const id = await approvedProposal(service);
    const otherId = await approvedProposal(service);
    const attempt = { actorId: comercial.sub, idempotencyKey: KEY };
    await service.send(TENANT, comercial, id, attempt);
    await expect(service.send(TENANT, comercial, otherId, attempt)).rejects.toMatchObject({
      status: 422,
    });
    // Rebaixado no banco depois da tentativa: replay não entrega sucesso antigo.
    const user = prisma.users.find((u) => u.id === comercial.sub);
    if (user) user.role = UserRole.SUPPORT;
    await expect(service.send(TENANT, comercial, id, attempt)).rejects.toThrow(ForbiddenException);
  });
});
