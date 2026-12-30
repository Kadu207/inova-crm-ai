import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { ProposalItemKind, ServiceOrderItemKind, UserRole } from '../generated/prisma/client';
import { FakeDocumentPrisma } from '../common/testing/fake-document-prisma';
import { buildProposalPdf, buildServiceOrderPdf } from '../common/document-pdf';
import { ProposalsService } from './proposals.service';
import { ServiceOrdersService } from '../service-orders/service-orders.service';

const TENANT = 'tenant-a';
const diretor = { sub: 'admin-1', role: UserRole.ADMIN };
const gestor = { sub: 'manager-1', role: UserRole.MANAGER };
const comercial = { sub: 'sales-1', role: UserRole.SALES };
const tecnico = { sub: 'tech-1', role: UserRole.SUPPORT };
const outroTecnico = { sub: 'tech-2', role: UserRole.SUPPORT };
const leitura = { sub: 'viewer-1', role: UserRole.VIEWER };

function makeServices() {
  const prisma = new FakeDocumentPrisma();
  const blobs = new Map<string, Buffer>();
  const storage = {
    putObject: async (key: string, body: Buffer) => {
      blobs.set(key, body);
    },
    getObjectBuffer: async (key: string) => {
      const found = blobs.get(key);
      if (!found) throw new Error('not found');
      return found;
    },
  };
  return {
    prisma,
    blobs,
    proposals: new ProposalsService(prisma as never),
    orders: new ServiceOrdersService(prisma as never, storage as never),
  };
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

async function sentProposal(proposals: ProposalsService) {
  const draft = await proposals.create(TENANT, comercial, {
    title: 'CFTV loja (centro) — 4 câmeras',
    ...clienteCompleto,
    leadId: 'lead-1',
    companyId: 'company-1',
    contactId: 'contact-1',
    discountValue: 200,
    items: [
      {
        kind: ProposalItemKind.EQUIPMENT,
        description: 'Câmera IP',
        quantity: 4,
        unitValue: 500,
        unitCost: 300,
      },
      {
        kind: ProposalItemKind.SERVICE,
        description: 'Instalação',
        quantity: 1,
        unitValue: 1200,
        unitCost: 600,
      },
      {
        kind: ProposalItemKind.OPTIONAL,
        description: 'Manutenção mensal',
        quantity: 1,
        unitValue: 350,
        unitCost: 150,
      },
    ],
  });
  await proposals.submitForApproval(TENANT, comercial, draft.id as string);
  await proposals.approve(TENANT, diretor, draft.id as string, {});
  return proposals.send(TENANT, comercial, draft.id as string);
}

describe('Fatia 2 — PDF do cliente (layout v2, sem margem)', () => {
  it('gera PDF válido da proposta com número, itens e total, sem custo/margem', async () => {
    const { proposals } = makeServices();
    const sent = await sentProposal(proposals);
    const { buffer, filename } = await proposals.getPdf(TENANT, diretor, sent.id as string);
    const text = buffer.toString('latin1');
    expect(buffer.subarray(0, 5).toString()).toBe('%PDF-');
    expect(filename).toMatch(/^PROP-\d{4}-0001\.pdf$/);
    expect(text).toContain('PROPOSTA COMERCIAL');
    expect(text).toContain('INVESTIMENTO TOTAL');
    expect(text).toContain('3.000,00');
    // Custo (300/600) e margem nunca vão no documento do cliente.
    expect(text).not.toContain('margem');
    expect(text.toLowerCase()).not.toContain('custo');
    expect(text).toContain('%%EOF');
  });

  it('PDF público exige o token do link e recusa token errado', async () => {
    const { proposals } = makeServices();
    const sent = await sentProposal(proposals);
    const ok = await proposals.publicPdf('inova', sent.acceptanceToken as string);
    expect(ok.buffer.subarray(0, 5).toString()).toBe('%PDF-');
    await expect(proposals.publicPdf('inova', 'token-errado')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('gera PDF da OS com valores, checklist e sem custo/margem', async () => {
    const { orders } = makeServices();
    const order = await orders.create(TENANT, gestor, {
      title: 'Troca de switch',
      companyId: 'company-1',
      assignedToId: 'tech-1',
      problem: 'Rede caindo',
      items: [
        {
          kind: ServiceOrderItemKind.SERVICE,
          description: 'Diagnóstico e troca',
          quantity: 2,
          unitValue: 150,
          unitCost: 80,
        },
      ],
    });
    const { buffer, filename } = await orders.getPdf(TENANT, tecnico, order.id as string);
    const text = buffer.toString('latin1');
    expect(filename).toMatch(/^OS-\d{4}-0001\.pdf$/);
    expect(text).toContain('VALOR TOTAL');
    expect(text).toContain('300,00');
    expect(text.toLowerCase()).not.toContain('margem');
    // Técnico não baixa PDF de OS de outro técnico.
    await expect(orders.getPdf(TENANT, outroTecnico, order.id as string)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('PDF com muitos itens pagina sem quebrar', () => {
    const items = Array.from({ length: 60 }, (_, index) => ({
      kind: 'SERVICE',
      description: `Serviço detalhado número ${index + 1} com descrição longa para quebrar linha na tabela do documento`,
      quantity: 1,
      unitValue: 100,
      totalValue: 100,
    }));
    const buffer = buildProposalPdf({
      number: 'PROP-2026-0099',
      title: 'Projeto grande',
      status: 'SENT',
      createdAt: new Date(),
      subtotalEquipment: 0,
      subtotalServices: 6000,
      optionalsTotal: 0,
      discountValue: 0,
      totalValue: 6000,
      items,
    });
    const text = buffer.toString('latin1');
    expect(text).toContain('/Count ');
    expect(Number(/\/Count (\d+)/.exec(text)?.[1])).toBeGreaterThan(1);
    const orderBuffer = buildServiceOrderPdf({
      number: 'OS-2026-0099',
      title: 'OS grande',
      status: 'COMPLETED',
      createdAt: new Date(),
      laborTotal: 6000,
      materialsTotal: 0,
      travelValue: 0,
      subtotal: 6000,
      discountValue: 0,
      totalValue: 6000,
      items: items.map((item) => ({ ...item, kind: 'SERVICE' })),
      entries: [],
      checklist: { testesComCliente: true },
      photoUrls: [],
    });
    expect(orderBuffer.subarray(0, 5).toString()).toBe('%PDF-');
  });
});

describe('Fatia 2 — reenvio do link e técnicos', () => {
  it('reenviar proposta enviada gera link novo e invalida o anterior', async () => {
    const { proposals } = makeServices();
    const sent = await sentProposal(proposals);
    const resent = await proposals.send(TENANT, comercial, sent.id as string);
    expect(resent.acceptanceToken).not.toBe(sent.acceptanceToken);
    await expect(
      proposals.publicView('inova', sent.acceptanceToken as string),
    ).rejects.toBeInstanceOf(NotFoundException);
    const view = await proposals.publicView('inova', resent.acceptanceToken as string);
    expect(view.number).toBe(sent.number);
    // Relações para a tela: cliente/contato/responsável vêm do backend.
    expect((view.company as { name: string }).name).toBe('Empresa');
    expect((view.contact as { name: string }).name).toBe('Cliente');
  });

  it('lista técnicos só para comercial/gestor/diretor, sem dados sensíveis', async () => {
    const { orders } = makeServices();
    const technicians = await orders.listTechnicians(TENANT, comercial);
    expect(technicians.map((t) => t.id)).toContain('tech-1');
    expect(technicians[0]).not.toHaveProperty('passwordHash');
    await expect(orders.listTechnicians(TENANT, tecnico)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(orders.listTechnicians(TENANT, leitura)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });
});

describe('Fatia 2 — fotos da OS', () => {
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 1)]);

  async function orderForTech(orders: ServiceOrdersService) {
    return orders.create(TENANT, gestor, {
      title: 'Instalação CFTV',
      assignedToId: 'tech-1',
      items: [],
    });
  }

  it('técnico responsável sobe foto e baixa; outro técnico não vê', async () => {
    const { orders, blobs } = makeServices();
    const order = await orderForTech(orders);
    const updated = await orders.uploadPhoto(TENANT, tecnico, order.id as string, {
      buffer: jpeg,
      mimetype: 'image/jpeg',
      size: jpeg.length,
    });
    const photoUrls = updated.photoUrls as string[];
    expect(photoUrls).toHaveLength(1);
    expect(photoUrls[0]).toMatch(
      new RegExp(`^/service-orders/${order.id}/photos/[a-f0-9-]{36}\\.jpg$`),
    );
    expect([...blobs.keys()][0]).toContain(`${TENANT}/service-orders/${order.id}/`);
    const filename = photoUrls[0].split('/').pop()!;
    const downloaded = await orders.getPhoto(TENANT, tecnico, order.id as string, filename);
    expect(downloaded.contentType).toBe('image/jpeg');
    expect(downloaded.buffer.equals(jpeg)).toBe(true);
    await expect(
      orders.getPhoto(TENANT, outroTecnico, order.id as string, filename),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      orders.uploadPhoto(TENANT, outroTecnico, order.id as string, {
        buffer: jpeg,
        mimetype: 'image/jpeg',
        size: jpeg.length,
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('recusa arquivo que não é foto, MIME mentiroso e foto gigante', async () => {
    const { orders } = makeServices();
    const order = await orderForTech(orders);
    const text = Buffer.from('não é foto');
    await expect(
      orders.uploadPhoto(TENANT, tecnico, order.id as string, {
        buffer: text,
        mimetype: 'image/jpeg',
        size: text.length,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      orders.uploadPhoto(TENANT, tecnico, order.id as string, {
        buffer: jpeg,
        mimetype: 'image/png',
        size: jpeg.length,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      orders.uploadPhoto(TENANT, tecnico, order.id as string, {
        buffer: jpeg,
        mimetype: 'image/jpeg',
        size: 9 * 1024 * 1024,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      orders.getPhoto(TENANT, tecnico, order.id as string, '../segredo.jpg'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});
