import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { ProposalItemKind, ProposalStatus, UserRole } from '../generated/prisma/client';
import { FakeDocumentPrisma } from '../common/testing/fake-document-prisma';
import { ProposalsService } from './proposals.service';
import {
  computePaymentSimulation,
  isValidCnpj,
  isValidCpf,
  maskDocument,
  maskPhone,
} from '../common/client-data';

/**
 * Spec 072 — dados do cliente (PF/PJ) e forma de pagamento na proposta.
 * Portão no backend: sem cliente completo não aprova nem envia; proposta
 * aprovada órfã pode ser completada pelo diretor sem tocar valores.
 */

const TENANT = 'tenant-a';
const diretor = { sub: 'admin-1', role: UserRole.ADMIN };
const gestor = { sub: 'manager-1', role: UserRole.MANAGER };
const comercial = { sub: 'sales-1', role: UserRole.SALES };
const leitura = { sub: 'viewer-1', role: UserRole.VIEWER };

const items = [
  {
    kind: ProposalItemKind.SERVICE,
    description: 'Instalação',
    quantity: 1,
    unitValue: 1000,
    unitCost: 400,
  },
];

const clientePj = {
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

function makeService() {
  const prisma = new FakeDocumentPrisma();
  const service = new ProposalsService(prisma as never);
  return { prisma, service };
}

async function completeDraft(service: ProposalsService) {
  return service.create(TENANT, comercial, { title: 'CFTV', ...clientePj, items });
}

async function approvedOrphan(service: ProposalsService) {
  // Simula a PROP-2026-0001 legada: aprovada sem cliente (estado direto no
  // fake, porque o portão novo não deixa mais chegar aqui pelo fluxo).
  const draft = await service.create(TENANT, comercial, { title: 'Órfã', items });
  return draft.id as string;
}

describe('Spec 072 — validação de documento/telefone (backend)', () => {
  it('CPF/CNPJ por dígitos verificadores, incluindo CNPJ alfanumérico', () => {
    expect(isValidCpf('529.982.247-25')).toBe(true);
    expect(isValidCpf('529.982.247-24')).toBe(false);
    expect(isValidCpf('111.111.111-11')).toBe(false);
    expect(isValidCnpj('11.222.333/0001-81')).toBe(true);
    expect(isValidCnpj('11.222.333/0001-82')).toBe(false);
    expect(isValidCnpj('12.ABC.345/01DE-35')).toBe(true);
    expect(isValidCnpj('12.ABC.345/01DE-36')).toBe(false);
  });

  it('máscara de documento não expõe o miolo', () => {
    expect(maskDocument('11.222.333/0001-81')).not.toContain('222');
    expect(maskDocument('529.982.247-25')).not.toContain('982');
    expect(maskDocument(null)).toBeNull();
  });

  it('máscara de telefone mantém DDD e 2 últimos dígitos, oculta o miolo', () => {
    expect(maskPhone('(31) 99999-8888')).toBe('(31) 9****-**88');
    expect(maskPhone('31999998888')).toBe('(31) 9****-**88');
    expect(maskPhone('(31) 3333-4444')).toBe('(31) ****-**44');
    expect(maskPhone('99999-8888')).toBe('***');
    expect(maskPhone(null)).toBeNull();
  });

  it('recusa documento inválido, WhatsApp sem 9 e e-mail inválido ao gravar', async () => {
    const { service } = makeService();
    await expect(
      service.create(TENANT, comercial, {
        title: 'X',
        clientType: 'PJ',
        clientDocument: '11.222.333/0001-82',
        items,
      }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      service.create(TENANT, comercial, {
        title: 'X',
        clientWhatsapp: '(31) 3333-4444',
        items,
      }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      service.create(TENANT, comercial, { title: 'X', clientEmail: 'sem-arroba', items }),
    ).rejects.toThrow(BadRequestException);
    // PF com CNPJ (e vice-versa) não casa.
    await expect(
      service.create(TENANT, comercial, {
        title: 'X',
        clientType: 'PF',
        clientDocument: '11.222.333/0001-81',
        items,
      }),
    ).rejects.toThrow(BadRequestException);
  });
});

describe('Spec 072 — portão de cliente completo', () => {
  it('rascunho incompleto salva, mas submit lista os faltantes (400)', async () => {
    const { service } = makeService();
    const draft = await service.create(TENANT, comercial, { title: 'Sem cliente', items });
    expect(draft.status).toBe(ProposalStatus.DRAFT);
    expect(draft.missingClientFields).toEqual(
      expect.arrayContaining(['clientName', 'clientDocument', 'clientWhatsapp', 'paymentOptions']),
    );
    await expect(service.submitForApproval(TENANT, comercial, draft.id as string)).rejects.toThrow(
      /Dados do cliente incompletos.*WhatsApp/,
    );
  });

  it('com cliente completo + pagamento, submit/approve/send passam', async () => {
    const { service } = makeService();
    const draft = await completeDraft(service);
    expect(draft.missingClientFields).toEqual([]);
    await service.submitForApproval(TENANT, comercial, draft.id as string);
    await service.approve(TENANT, diretor, draft.id as string, {});
    const sent = await service.send(TENANT, comercial, draft.id as string);
    expect(sent.status).toBe(ProposalStatus.SENT);
    expect(sent.clientName).toBe('Empresa Exemplo LTDA');
  });

  it('telefone E WhatsApp são ambos obrigatórios no portão', async () => {
    const { service } = makeService();
    const { clientPhone: _phone, ...semTelefone } = clientePj;
    const draft = await service.create(TENANT, comercial, {
      title: 'Sem telefone',
      ...semTelefone,
      items,
    });
    await expect(service.submitForApproval(TENANT, comercial, draft.id as string)).rejects.toThrow(
      /telefone/i,
    );
  });

  it('crédito sem taxa da máquina informada não passa no portão', async () => {
    const { service } = makeService();
    const draft = await service.create(TENANT, gestor, {
      title: 'Crédito sem taxa',
      ...clientePj,
      paymentOptions: [{ method: 'PIX' }, { method: 'CREDIT_CARD', installments: 3 }],
      items,
    });
    await expect(service.submitForApproval(TENANT, gestor, draft.id as string)).rejects.toThrow(
      /taxa/i,
    );
  });
});

describe('Spec 072 — completar proposta aprovada órfã', () => {
  it('diretor edita só o bloco do cliente em APPROVED; valores intactos', async () => {
    const { prisma, service } = makeService();
    const id = await approvedOrphan(service);
    const row = prisma.proposals.find((p) => p.id === id) as Record<string, unknown>;
    row.status = ProposalStatus.APPROVED;
    row.approvedById = 'admin-1';

    const updated = await service.update(TENANT, diretor, id, { ...clientePj });
    expect(updated.status).toBe(ProposalStatus.APPROVED);
    expect(updated.clientName).toBe('Empresa Exemplo LTDA');
    expect(String(updated.totalValue)).toBe('1000');

    // Agora o envio passa pelo portão.
    const sent = await service.send(TENANT, comercial, id);
    expect(sent.status).toBe(ProposalStatus.SENT);
  });

  it('em APPROVED, campo comercial presente é 409 e comercial não edita cliente', async () => {
    const { prisma, service } = makeService();
    const draft = await completeDraft(service);
    await service.submitForApproval(TENANT, comercial, draft.id as string);
    await service.approve(TENANT, diretor, draft.id as string, {});
    await expect(
      service.update(TENANT, diretor, draft.id as string, { title: 'Mudou' }),
    ).rejects.toThrow(ConflictException);
    await expect(
      service.update(TENANT, diretor, draft.id as string, { discountValue: 10 }),
    ).rejects.toThrow(ConflictException);
    await expect(
      service.update(TENANT, comercial, draft.id as string, { clientName: 'Outra' }),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      service.update(TENANT, gestor, draft.id as string, { clientName: 'Outra' }),
    ).rejects.toThrow(ForbiddenException);
    expect(prisma.proposals[0].title).toBe('CFTV');
  });

  it('PENDING_APPROVAL e SENT travam o bloco do cliente', async () => {
    const { service } = makeService();
    const draft = await completeDraft(service);
    await service.submitForApproval(TENANT, comercial, draft.id as string);
    await expect(
      service.update(TENANT, diretor, draft.id as string, { clientName: 'Outra' }),
    ).rejects.toThrow(ConflictException);
    await service.approve(TENANT, diretor, draft.id as string, {});
    await service.send(TENANT, comercial, draft.id as string);
    await expect(
      service.update(TENANT, diretor, draft.id as string, { clientName: 'Outra' }),
    ).rejects.toThrow(ConflictException);
  });

  it('return de APPROVED volta a DRAFT limpando aprovação; repetir é 409 sem auditoria dupla', async () => {
    const { prisma, service } = makeService();
    const draft = await completeDraft(service);
    await service.submitForApproval(TENANT, comercial, draft.id as string);
    await service.approve(TENANT, diretor, draft.id as string, { note: 'ok' });
    const returned = await service.returnToDraft(TENANT, diretor, draft.id as string, {
      note: 'ajustar valor',
    });
    expect(returned.status).toBe(ProposalStatus.DRAFT);
    expect(returned.approvedById).toBeNull();
    expect(returned.approvedAt).toBeNull();
    // Em rascunho o comercial volta a editar valores.
    const edited = await service.update(TENANT, comercial, draft.id as string, {
      discountValue: 100,
    });
    expect(String(edited.totalValue)).toBe('900');
    await expect(service.returnToDraft(TENANT, diretor, draft.id as string, {})).rejects.toThrow(
      ConflictException,
    );
    const returns = prisma.auditLogs.filter(
      (log) => (log.metadata as Record<string, unknown>)?.event === 'returned_to_draft',
    );
    expect(returns).toHaveLength(1);
  });

  it('PATCH de cliente repetido sem mudança não duplica auditoria nem grava valores', async () => {
    const { prisma, service } = makeService();
    const draft = await completeDraft(service);
    await service.submitForApproval(TENANT, comercial, draft.id as string);
    await service.approve(TENANT, diretor, draft.id as string, {});
    await service.update(TENANT, diretor, draft.id as string, {
      clientWhatsapp: '(31) 98888-7777',
    });
    await service.update(TENANT, diretor, draft.id as string, {
      clientWhatsapp: '(31) 98888-7777',
    });
    const audits = prisma.auditLogs.filter(
      (log) => (log.metadata as Record<string, unknown>)?.event === 'client_data_updated',
    );
    expect(audits).toHaveLength(1);
    expect(JSON.stringify(audits[0].metadata)).toContain('clientWhatsapp');
    expect(JSON.stringify(audits[0].metadata)).not.toContain('98888');
  });
});

describe('Spec 072 — prefill por vínculo e limpar com null', () => {
  it('vincular empresa/contato deriva o snapshot; explícito vence', async () => {
    const { prisma, service } = makeService();
    prisma.companies[0] = {
      id: 'company-1',
      tenantId: TENANT,
      name: 'Empresa Vinculada LTDA',
      document: '11.222.333/0001-81',
    };
    prisma.contacts[0] = {
      id: 'contact-1',
      tenantId: TENANT,
      name: 'João Contato',
      email: 'joao@empresa.com.br',
      phone: '(31) 3333-4444',
      whatsappExternalId: '5531999998888@s.whatsapp.net',
    };
    const draft = await service.create(TENANT, comercial, {
      title: 'Prefill',
      companyId: 'company-1',
      contactId: 'contact-1',
      items,
    });
    expect(draft.clientType).toBe('PJ');
    expect(draft.clientName).toBe('Empresa Vinculada LTDA');
    expect(draft.clientDocument).toBe('11.222.333/0001-81');
    expect(draft.clientContactName).toBe('João Contato');
    expect(draft.clientEmail).toBe('joao@empresa.com.br');
    expect(draft.clientWhatsapp).toBe('(31) 99999-8888');
  });

  it('prefill funciona mesmo com nulls do formulário completo da tela', async () => {
    const { prisma, service } = makeService();
    prisma.companies[0] = {
      id: 'company-1',
      tenantId: TENANT,
      name: 'Empresa Vinculada LTDA',
      document: '11.222.333/0001-81',
    };
    const draft = await service.create(TENANT, comercial, {
      title: 'Prefill com nulls',
      companyId: 'company-1',
      clientType: null,
      clientName: null,
      clientDocument: null,
      items,
    });
    expect(draft.clientName).toBe('Empresa Vinculada LTDA');
    expect(draft.clientType).toBe('PJ');
  });

  it('null limpa vínculo no PATCH de rascunho', async () => {
    const { service } = makeService();
    const draft = await service.create(TENANT, comercial, {
      title: 'Limpa vínculo',
      leadId: 'lead-1',
      items,
    });
    expect(draft.leadId).toBe('lead-1');
    const updated = await service.update(TENANT, comercial, draft.id as string, {
      leadId: null,
    });
    expect(updated.leadId).toBeNull();
  });
});

describe('Spec 072 — máscara e simulação de pagamento', () => {
  it('VIEWER e lista veem documento mascarado; comercial vê completo no detalhe', async () => {
    const { service } = makeService();
    const draft = await completeDraft(service);
    const seen = await service.findOne(TENANT, leitura, draft.id as string);
    expect(String(seen.clientDocument)).not.toContain('222');
    const list = await service.findAll(TENANT, comercial);
    expect(String(list[0].clientDocument)).not.toContain('222');
    const detail = await service.findOne(TENANT, comercial, draft.id as string);
    expect(detail.clientDocument).toBe('11.222.333/0001-81');
  });

  it('simulação crédito: taxa repassada ao cliente (gross-up) com centavos', () => {
    const sim = computePaymentSimulation({
      totalValue: '1000',
      paymentMethod: 'CREDIT_CARD',
      paymentInstallments: 3,
      paymentCardFeePercent: '3.50',
      paymentFeeBearer: 'CLIENT',
    });
    // 1000 / 0,965 = 1036,2694… → 1036,27; parcelas 345,42 + 345,42 + 345,43
    expect(sim?.customerTotal).toBe('1036.27');
    expect(sim?.feeValue).toBe('36.27');
    expect(sim?.companyNet).toBe('1000.00');
    expect(sim?.installmentValue).toBe('345.42');
    expect(sim?.lastInstallmentValue).toBe('345.43');
  });

  it('simulação crédito: empresa absorve a taxa; débito é parcela única', () => {
    const sim = computePaymentSimulation({
      totalValue: '1000',
      paymentMethod: 'CREDIT_CARD',
      paymentInstallments: 2,
      paymentCardFeePercent: '3.50',
      paymentFeeBearer: 'COMPANY',
    });
    expect(sim?.customerTotal).toBe('1000.00');
    expect(sim?.feeValue).toBe('35.00');
    expect(sim?.companyNet).toBe('965.00');
    expect(sim?.installmentValue).toBe('500.00');

    const debit = computePaymentSimulation({
      totalValue: '999.99',
      paymentMethod: 'DEBIT_CARD',
      paymentInstallments: 1,
      paymentCardFeePercent: '1.99',
      paymentFeeBearer: 'COMPANY',
    });
    expect(debit?.feeValue).toBe('19.90');
    expect(debit?.companyNet).toBe('980.09');
  });

  it('comercial não altera taxa da máquina; gestor sim e snapshot sai na proposta', async () => {
    const { service } = makeService();
    await expect(
      service.create(TENANT, comercial, {
        title: 'Taxa pelo comercial',
        ...clientePj,
        paymentMethod: 'CREDIT_CARD',
        paymentInstallments: 3,
        paymentCardFeePercent: 3.5,
        paymentFeeBearer: 'CLIENT',
        items,
      }),
    ).rejects.toThrow(ForbiddenException);

    const draft = await service.create(TENANT, gestor, {
      title: 'Crédito 3x',
      ...clientePj,
      paymentMethod: 'CREDIT_CARD',
      paymentInstallments: 3,
      paymentOptions: [
        { method: 'CREDIT_CARD', installments: 3, cardFeePercent: 3.5, feeBearer: 'CLIENT' },
        { method: 'PIX' },
      ],
      items,
    });
    const sim = draft.paymentSimulation as Record<string, unknown>;
    expect(sim.customerTotal).toBe('1036.27');
    expect(sim.installments).toBe(3);
  });

  it('conversão copia snapshot do cliente e pagamento para a OS', async () => {
    const { service } = makeService();
    const draft = await service.create(TENANT, gestor, {
      title: 'Vira OS',
      ...clientePj,
      paymentMethod: 'CREDIT_CARD',
      paymentInstallments: 3,
      paymentOptions: [
        { method: 'CREDIT_CARD', installments: 3, cardFeePercent: 3.5, feeBearer: 'COMPANY' },
        { method: 'PIX' },
      ],
      items,
    });
    await service.submitForApproval(TENANT, gestor, draft.id as string);
    await service.approve(TENANT, diretor, draft.id as string, {});
    const sent = await service.send(TENANT, gestor, draft.id as string);
    await service.publicAccept('inova', {
      token: sent.acceptanceToken as string,
      acceptedByName: 'Maria Responsável',
    });
    const order = await service.convertToServiceOrder(TENANT, gestor, draft.id as string, {});
    expect(order.clientName).toBe('Empresa Exemplo LTDA');
    expect(order.clientWhatsapp).toBe('(31) 99999-8888');
    expect(order.paymentMethod).toBe('CREDIT_CARD');
    expect(order.paymentInstallments).toBe(3);
    const again = await service.convertToServiceOrder(TENANT, gestor, draft.id as string, {});
    expect(again.id).toBe(order.id);
  });
});
