import { ForbiddenException } from '@nestjs/common';
import { Prisma, UserRole } from '../generated/prisma/client';
import { ContactsService } from './contacts.service';

/**
 * Spec 076 Fatia 1 — searchGlobal com Prisma mockado. Cobre, sem banco:
 * permissão por contexto (§6.7 9–11), termo curto → data:[] (5), máscara do
 * documento (14), limite/truncated (7) e o escopo SUPPORT no SQL (13). O
 * casamento/ordenação reais ficam na integração gated.
 */

type Tx = { $queryRaw: jest.Mock };

function makeService(rows: Record<string, unknown>[] = []) {
  const tx: Tx = { $queryRaw: jest.fn().mockResolvedValue(rows) };
  const prisma = {
    withTenant: jest.fn((_tenantId: string, fn: (tx: Tx) => unknown) => fn(tx)),
  };
  const service = new ContactsService(
    prisma as never,
    {} as never, // customFields — não usado na busca
  );
  return { service, prisma, tx };
}

const ROW = (over: Record<string, unknown> = {}) => ({
  id: 'c1',
  type: 'PF',
  name: 'João da Silva',
  document: '529.982.247-25',
  phone: '(31) 3333-4444',
  whatsapp: '(31) 99999-8888',
  email: 'joao@example.com',
  instagram: 'joaosilva',
  matchedField: 'name',
  ...over,
});

const TENANT = 'tenant-1';

describe('ContactsService.searchGlobal', () => {
  it('nega SALES em finance com 403 e NÃO consulta o banco (critério 9)', async () => {
    const { service, prisma } = makeService([ROW()]);
    await expect(
      service.searchGlobal(TENANT, { context: 'finance', q: 'joao silva' } as never, {
        sub: 's',
        role: UserRole.SALES,
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.withTenant).not.toHaveBeenCalled();
  });

  it('VIEWER é negado mesmo onde outros papéis entram', async () => {
    const { service } = makeService();
    for (const context of ['proposals', 'service_orders', 'support', 'reports'] as const) {
      await expect(
        service.searchGlobal(TENANT, { context, q: 'joao' } as never, {
          sub: 'v',
          role: UserRole.VIEWER,
        }),
      ).rejects.toBeInstanceOf(ForbiddenException);
    }
  });

  it('papel permitido em outro contexto busca normal (critério 10)', async () => {
    const { service, prisma } = makeService([ROW()]);
    const res = await service.searchGlobal(
      TENANT,
      { context: 'proposals', q: 'joao silva' } as never,
      { sub: 's', role: UserRole.SALES },
    );
    expect(prisma.withTenant).toHaveBeenCalledTimes(1);
    expect(res.data).toHaveLength(1);
  });

  it('termo curto/vazio → data:[] sem tocar o banco (critério 5)', async () => {
    const { service, prisma } = makeService([ROW()]);
    for (const q of ['', '  ', 'jo', '() -']) {
      const res = await service.searchGlobal(TENANT, { context: 'proposals', q } as never, {
        sub: 'a',
        role: UserRole.ADMIN,
      });
      expect(res).toEqual({ data: [], limit: 10, truncated: false });
    }
    expect(prisma.withTenant).not.toHaveBeenCalled();
  });

  it('documento SEMPRE mascarado; whatsapp/email/instagram visíveis (critério 14)', async () => {
    const { service } = makeService([ROW()]);
    const res = await service.searchGlobal(TENANT, { context: 'proposals', q: 'joao' } as never, {
      sub: 'm',
      role: UserRole.MANAGER,
    });
    const item = res.data[0];
    expect(item.document).toBe('***.***.247-**');
    expect(item.whatsapp).toBe('(31) 99999-8888');
    expect(item.email).toBe('joao@example.com');
    expect(item.instagram).toBe('joaosilva');
    expect(item.matchedField).toBe('name');
    expect(item.type).toBe('PF');
  });

  it('limit: padrão 10; 100 → clamp 25 e truncated quando há mais (critério 7)', async () => {
    // default 10 → LIMIT param = 11
    {
      const { service, tx } = makeService([ROW()]);
      await service.searchGlobal(TENANT, { context: 'proposals', q: 'joao' } as never, {
        sub: 'a',
        role: UserRole.ADMIN,
      });
      const sql = tx.$queryRaw.mock.calls[0][0] as Prisma.Sql;
      expect(sql.values).toContain(11);
    }
    // 26 linhas com limit 100 → clamp 25, truncated, LIMIT param = 26
    {
      const rows = Array.from({ length: 26 }, (_, i) => ROW({ id: `c${i}` }));
      const { service, tx } = makeService(rows);
      const res = await service.searchGlobal(
        TENANT,
        { context: 'proposals', q: 'joao', limit: 100 } as never,
        { sub: 'a', role: UserRole.ADMIN },
      );
      expect(res.limit).toBe(25);
      expect(res.truncated).toBe(true);
      expect(res.data).toHaveLength(25);
      const sql = tx.$queryRaw.mock.calls[0][0] as Prisma.Sql;
      expect(sql.values).toContain(26);
    }
  });

  it('SUPPORT em service_orders escopa por OS atribuída no SQL (critério 13)', async () => {
    const { service, tx } = makeService([ROW()]);
    await service.searchGlobal(TENANT, { context: 'service_orders', q: 'joao' } as never, {
      sub: 'tech-1',
      role: UserRole.SUPPORT,
    });
    const sql = tx.$queryRaw.mock.calls[0][0] as Prisma.Sql;
    expect(sql.sql).toContain('service_orders');
    expect(sql.sql).toContain('assigned_to_id');
    expect(sql.values).toContain('tech-1');
  });

  it('SUPPORT em service_orders sem vínculo no SQL só quando não é SUPPORT', async () => {
    const { service, tx } = makeService([ROW()]);
    await service.searchGlobal(TENANT, { context: 'service_orders', q: 'joao' } as never, {
      sub: 'm',
      role: UserRole.MANAGER,
    });
    const sql = tx.$queryRaw.mock.calls[0][0] as Prisma.Sql;
    expect(sql.sql).not.toContain('service_orders');
  });
});
