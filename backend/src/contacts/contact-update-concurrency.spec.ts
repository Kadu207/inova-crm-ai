import { ConflictException, NotFoundException } from '@nestjs/common';
import { ClientType } from '../generated/prisma/client';
import { ContactsService } from './contacts.service';

/**
 * Spec 076 Fatia 0 — CodeRabbit #106 item 2: concorrência (TOCTOU) no PATCH.
 * A revalidação lê personType/document e, antes, gravava com where só
 * {id, tenantId}. Dois PATCHes concorrentes num contato sem tipo/documento
 * podiam gerar PF+CNPJ (combinação que a criação recusaria; sem constraint no
 * banco). A escrita passa a condicionar-se aos valores lidos (optimistic) e,
 * se 0 linhas E o contato ainda existe, devolve 409 — não 404.
 */

type PrismaMock = {
  contact: {
    findFirst: jest.Mock;
    updateMany: jest.Mock;
  };
};

function makeService(prisma: PrismaMock): ContactsService {
  const customFields = { validateCustomFields: jest.fn() };
  return new ContactsService(prisma as never, customFields as never);
}

const baseContact = {
  id: 'c1',
  tenantId: 't1',
  name: 'Cliente',
  personType: null,
  document: null,
};

describe('Spec 076 — update concorrente de contato (TOCTOU)', () => {
  it('estado muda entre leitura e escrita (0 linhas, contato existe) → 409', async () => {
    const prisma: PrismaMock = {
      contact: {
        findFirst: jest
          .fn()
          .mockResolvedValueOnce(baseContact) // getOrThrow inicial: estado lido
          .mockResolvedValueOnce({ id: 'c1' }), // re-checagem: ainda existe
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
    };
    const service = makeService(prisma);

    await expect(service.update('t1', 'c1', { personType: ClientType.PF })).rejects.toBeInstanceOf(
      ConflictException,
    );

    // A escrita condicionou-se aos valores lidos (personType/document esperados).
    const where = prisma.contact.updateMany.mock.calls[0][0].where;
    expect(where).toMatchObject({ id: 'c1', tenantId: 't1', personType: null, document: null });
  });

  it('contato removido concorrentemente (0 linhas, não existe) → 404', async () => {
    const prisma: PrismaMock = {
      contact: {
        findFirst: jest
          .fn()
          .mockResolvedValueOnce(baseContact) // getOrThrow inicial
          .mockResolvedValueOnce(null), // re-checagem: sumiu
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
    };
    const service = makeService(prisma);

    await expect(service.update('t1', 'c1', { personType: ClientType.PF })).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('caminho normal (1 linha) segue 200 e devolve o contato, sem re-checagem', async () => {
    const updated = { ...baseContact, personType: ClientType.PF };
    const prisma: PrismaMock = {
      contact: {
        findFirst: jest
          .fn()
          .mockResolvedValueOnce(baseContact) // getOrThrow inicial
          .mockResolvedValueOnce(updated), // getOrThrow final (presentContact)
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    };
    const service = makeService(prisma);

    const out = await service.update('t1', 'c1', { personType: ClientType.PF });
    expect(out.personType).toBe(ClientType.PF);
    // 2 leituras (início + final); nenhuma re-checagem de conflito.
    expect(prisma.contact.findFirst).toHaveBeenCalledTimes(2);
  });

  // CodeRabbit #106 (re-review) item 2: cobrir o where com documento formatado
  // (não só null) e provar que um PATCH que NÃO toca a identidade não passa a
  // depender de personType/document no where (senão um PATCH só de nome sofreria
  // 409 por uma mudança de identidade concorrente que não lhe diz respeito).
  it('PATCH de identidade condiciona o where ao personType/document lidos (PF + documento formatado)', async () => {
    const pfContact = {
      id: 'c1',
      tenantId: 't1',
      name: 'Cliente',
      personType: ClientType.PF,
      document: '529.982.247-25',
    };
    const prisma: PrismaMock = {
      contact: {
        findFirst: jest
          .fn()
          .mockResolvedValueOnce(pfContact) // getOrThrow inicial (estado lido)
          .mockResolvedValueOnce({ ...pfContact, document: '390.533.447-05' }), // final
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    };
    const service = makeService(prisma);

    await service.update('t1', 'c1', { document: '39053344705' });

    const where = prisma.contact.updateMany.mock.calls[0][0].where;
    expect(where).toMatchObject({
      id: 'c1',
      tenantId: 't1',
      personType: ClientType.PF,
      document: '529.982.247-25',
    });
  });

  it('PATCH só de name não depende da identidade no where (não sofre 409 por mudança de identidade concorrente)', async () => {
    const prisma: PrismaMock = {
      contact: {
        findFirst: jest
          .fn()
          .mockResolvedValueOnce(baseContact) // getOrThrow inicial
          .mockResolvedValueOnce({ ...baseContact, name: 'Novo Nome' }), // final
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    };
    const service = makeService(prisma);

    const out = await service.update('t1', 'c1', { name: 'Novo Nome' });
    expect(out.name).toBe('Novo Nome');

    // Sem identidade no PATCH, o where não carrega personType/document: o update
    // de nome acerta a linha por {id, tenantId} mesmo se a identidade mudou.
    const where = prisma.contact.updateMany.mock.calls[0][0].where;
    expect(where).toEqual({ id: 'c1', tenantId: 't1' });
  });
});
