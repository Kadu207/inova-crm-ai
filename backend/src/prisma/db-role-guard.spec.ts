import { assertRestrictedDbRole, type DbRoleInfo } from './db-role-guard';

const restricted: DbRoleInfo = {
  rolname: 'crm_app',
  rolsuper: false,
  rolbypassrls: false,
  rolcreatedb: false,
  rolcreaterole: false,
  rolreplication: false,
};

describe('db-role-guard (boot fail-closed, spec 052)', () => {
  it('papel restrito sobe em produção', () => {
    expect(() => assertRestrictedDbRole(restricted, 'production')).not.toThrow();
  });

  it.each([
    ['rolsuper', { rolsuper: true }],
    ['rolbypassrls', { rolbypassrls: true }],
    ['rolcreatedb', { rolcreatedb: true }],
    ['rolcreaterole', { rolcreaterole: true }],
    ['rolreplication', { rolreplication: true }],
  ])('produção aborta com %s', (_label, patch) => {
    expect(() =>
      assertRestrictedDbRole({ ...restricted, rolname: 'inova', ...patch }, 'production'),
    ).toThrow(/crm_app|restrito|superuser|BYPASSRLS/i);
  });

  it('fora de produção só avisa (dev local com dono não quebra)', () => {
    const warn = jest.fn();
    expect(() =>
      assertRestrictedDbRole({ ...restricted, rolsuper: true }, 'development', warn),
    ).not.toThrow();
    expect(warn).toHaveBeenCalled();
  });

  it('erro não vaza senha nem DATABASE_URL', () => {
    try {
      assertRestrictedDbRole({ ...restricted, rolsuper: true }, 'production');
      throw new Error('deveria ter abortado');
    } catch (err) {
      expect(String(err)).not.toMatch(/postgresql:\/\//);
      expect(String(err)).not.toMatch(/password/i);
    }
  });
});
