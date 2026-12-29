import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { ProposalItemKind, UserRole } from '../generated/prisma/client';
import { FakeDocumentPrisma } from '../common/testing/fake-document-prisma';
import { ProposalsService } from './proposals.service';
import { ServiceOrdersService } from '../service-orders/service-orders.service';

const TENANT = 'tenant-a';
const diretor = { sub: 'admin-1', role: UserRole.ADMIN };
const gestor = { sub: 'manager-1', role: UserRole.MANAGER };
const comercial = { sub: 'sales-1', role: UserRole.SALES };
const items = [
  {
    kind: ProposalItemKind.SERVICE,
    description: 'Instalação',
    quantity: 1,
    unitValue: 1000,
    unitCost: 400,
  },
];
const cliente = {
  clientType: 'PJ' as const,
  clientName: 'Empresa Exemplo LTDA',
  clientDocument: '11.222.333/0001-81',
  clientContactName: 'Maria',
  clientPhone: '(31) 3333-4444',
  clientWhatsapp: '(31) 99999-8888',
  clientEmail: 'contato@empresaexemplo.com.br',
  clientPostalCode: '36400-000',
  clientAddressLine: 'Rua Exemplo',
  clientAddressNumber: '123',
  clientNeighborhood: 'Centro',
  clientCity: 'Conselheiro Lafaiete',
  clientState: 'MG',
};
const dois = [
  { method: 'PIX' as const },
  {
    method: 'CREDIT_CARD' as const,
    installments: 3,
    cardFeePercent: 3.5,
    feeBearer: 'CLIENT' as const,
  },
];
function make() {
  const prisma = new FakeDocumentPrisma();
  return {
    prisma,
    proposals: new ProposalsService(prisma as never),
    orders: new ServiceOrdersService(prisma as never),
  };
}

describe('Spec 073 — pelo menos dois meios de pagamento', () => {
  it('um meio só não passa no portão; dois distintos passam com simulações', async () => {
    const { proposals } = make();
    const um = await proposals.create(TENANT, comercial, {
      title: 'Um',
      ...cliente,
      paymentMethod: 'PIX',
      items,
    });
    expect(um.missingClientFields).toContain('paymentOptions');
    await expect(proposals.submitForApproval(TENANT, comercial, um.id as string)).rejects.toThrow(
      /dois meios/i,
    );
    const doisDraft = await proposals.create(TENANT, gestor, {
      title: 'Dois',
      ...cliente,
      paymentOptions: dois,
      items,
    });
    expect(doisDraft.missingClientFields).toEqual([]);
    expect(doisDraft.paymentOptions).toHaveLength(2);
    expect(doisDraft.paymentSimulations).toHaveLength(2);
    expect((doisDraft.paymentSimulations as {customerTotal:string}[])[1].customerTotal).toBe('1036.27');
    await proposals.submitForApproval(TENANT, gestor, doisDraft.id as string);
  });
  it('meio duplicado e cartão sem taxa são recusados no backend', async () => {
    const { proposals } = make();
    await expect(
      proposals.create(TENANT, gestor, {
        title: 'Dup',
        ...cliente,
        paymentOptions: [{ method: 'PIX' }, { method: 'PIX' }],
        items,
      }),
    ).rejects.toThrow(BadRequestException);
    const semTaxa = await proposals.create(TENANT, gestor, {
      title: 'Sem taxa',
      ...cliente,
      paymentOptions: [{ method: 'PIX' }, { method: 'DEBIT_CARD' }],
      items,
    });
    await expect(proposals.submitForApproval(TENANT, gestor, semTaxa.id as string)).rejects.toThrow(
      /taxa/i,
    );
  });
  it('comercial não altera taxa das opções (403 direto no service/API)', async () => {
    const { proposals } = make();
    await expect(
      proposals.create(TENANT, comercial, {
        title: 'Taxa',
        ...cliente,
        paymentOptions: dois,
        items,
      }),
    ).rejects.toThrow(ForbiddenException);
  });
  it('conversão copia opções para OS e OS manual grava/apresenta opções', async () => {
    const { proposals, orders } = make();
    const draft = await proposals.create(TENANT, gestor, {
      title: 'Conv',
      ...cliente,
      paymentOptions: dois,
      items,
    });
    await proposals.submitForApproval(TENANT, gestor, draft.id as string);
    await proposals.approve(TENANT, diretor, draft.id as string, {});
    const sent = await proposals.send(TENANT, gestor, draft.id as string);
    await proposals.publicAccept('inova', {
      token: sent.acceptanceToken as string,
      acceptedByName: 'Maria',
    });
    const order = await proposals.convertToServiceOrder(TENANT, gestor, draft.id as string, {});
    expect(order.paymentOptions).toHaveLength(2);
    expect(order.paymentSimulations).toHaveLength(2);
    const manual = await orders.create(TENANT, gestor, {
      title: 'Manual',
      paymentOptions: [{ method: 'CASH' }, { method: 'BOLETO', installments: 2 }],
      items: [{ kind: 'SERVICE' as never, description: 'Serviço', quantity: 1, unitValue: 500 }],
    });
    expect(manual.paymentOptions).toHaveLength(2);
    expect(manual.paymentMethod).toBe('CASH');
  });
});
