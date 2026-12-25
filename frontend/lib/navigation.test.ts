import { describe, expect, it } from 'vitest';
import {
  canAccessNavItem,
  canAccessPath,
  filterNavItems,
  findNavItemForPath,
  homePathForRole,
  NAV_ITEMS,
  normalizeRole,
} from './navigation';

describe('navigation RBAC (Spec 030)', () => {
  it('normalizeRole accepts Prisma role strings', () => {
    expect(normalizeRole('sales')).toBe('SALES');
    expect(normalizeRole('SUPER_ADMIN')).toBe('SUPER_ADMIN');
    expect(normalizeRole('nope')).toBeNull();
  });

  it('SALES does not see admin/auditoria/bulk', () => {
    const hrefs = filterNavItems('SALES').map((i) => i.href);
    expect(hrefs).toContain('/leads');
    expect(hrefs).toContain('/relatorios');
    expect(hrefs).not.toContain('/admin');
    expect(hrefs).not.toContain('/auditoria');
    expect(hrefs).not.toContain('/bulk');
    expect(hrefs).not.toContain('/financeiro');
  });

  it('VIEWER sees CRM core but not reports or sistema', () => {
    const hrefs = filterNavItems('VIEWER').map((i) => i.href);
    expect(hrefs).toContain('/leads');
    expect(hrefs).toContain('/funil');
    expect(hrefs).not.toContain('/relatorios');
    expect(hrefs).not.toContain('/usuarios');
    expect(hrefs).not.toContain('/admin');
  });

  it('SUPER_ADMIN sees /admin', () => {
    const hrefs = filterNavItems('SUPER_ADMIN').map((i) => i.href);
    expect(hrefs).toContain('/admin');
    expect(hrefs).toContain('/auditoria');
  });

  it('ADMIN sees sistema but not Admin SaaS', () => {
    const hrefs = filterNavItems('ADMIN').map((i) => i.href);
    expect(hrefs).toContain('/usuarios');
    expect(hrefs).toContain('/bulk');
    expect(hrefs).not.toContain('/admin');
  });

  it('canAccessPath blocks VIEWER deep-link to /usuarios', () => {
    expect(canAccessPath('/usuarios', 'VIEWER')).toBe(false);
    expect(canAccessPath('/leads/xyz', 'VIEWER')).toBe(true);
  });

  it('findNavItemForPath picks longest prefix', () => {
    expect(findNavItemForPath('/leads/abc')?.href).toBe('/leads');
    expect(findNavItemForPath('/admin')?.href).toBe('/admin');
  });

  it('dashboard is CRM-only: SUPPORT does not see it (spec 048)', () => {
    const dashboard = NAV_ITEMS.find((i) => i.href === '/')!;
    expect(canAccessNavItem(dashboard, 'VIEWER')).toBe(true);
    expect(canAccessNavItem(dashboard, 'SUPPORT')).toBe(false);
  });

  it('SUPPORT sees only agenda, app, OS e tarefas (spec 048)', () => {
    const hrefs = filterNavItems('SUPPORT').map((i) => i.href);
    expect(hrefs).toEqual(['/agenda', '/app-tecnico', '/tarefas', '/ordens-servico']);
    for (const blocked of [
      '/',
      '/leads',
      '/funil',
      '/oportunidades',
      '/empresas',
      '/contatos',
      '/atendimento',
      '/agentes-ia',
      '/sla',
      '/propostas',
      '/contratos',
      '/financeiro',
      '/usuarios',
      '/permissoes',
    ]) {
      expect(canAccessPath(blocked, 'SUPPORT')).toBe(false);
    }
  });

  it('SUPPORT home is the technician app; slatec root is allowed', () => {
    expect(homePathForRole('SUPPORT')).toBe('/app-tecnico');
    expect(homePathForRole('SUPPORT', 'slatec.inovatitech.com.br')).toBe('/');
    expect(homePathForRole('ADMIN')).toBe('/');
    expect(canAccessPath('/', 'SUPPORT', 'slatec.inovatitech.com.br')).toBe(true);
    expect(canAccessPath('/', 'SUPPORT', 'crm.inovatitech.com.br')).toBe(false);
    expect(canAccessPath('/leads', 'SUPPORT', 'slatec.inovatitech.com.br')).toBe(false);
  });

  it('app do técnico: ADMIN/MANAGER/SUPPORT (e SUPER_ADMIN), sem SALES/VIEWER', () => {
    for (const role of ['ADMIN', 'MANAGER', 'SUPPORT', 'SUPER_ADMIN']) {
      expect(canAccessPath('/app-tecnico', role)).toBe(true);
    }
    for (const role of ['SALES', 'VIEWER']) {
      expect(canAccessPath('/app-tecnico', role)).toBe(false);
    }
  });

  it('spec 050 fail-closed: rota desconhecida é negada para todos os papéis', () => {
    for (const role of ['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'SALES', 'SUPPORT', 'VIEWER']) {
      expect(canAccessPath('/rota-que-nao-existe', role)).toBe(false);
      expect(canAccessPath('/configuracoes/segredos', role)).toBe(
        canAccessPath('/configuracoes', role),
      );
    }
  });

  it('spec 050 fail-closed: item de nav sem roles é negado para todos', () => {
    const item = { href: '/x', label: 'X', group: 'G', icon: 'home' as const };
    for (const role of ['SUPER_ADMIN', 'ADMIN', 'SUPPORT', 'VIEWER']) {
      expect(canAccessNavItem(item, role)).toBe(false);
    }
  });

  it('spec 050: menu SLA alinhado ao backend (SALES lê SLA na API)', () => {
    expect(canAccessPath('/sla', 'SALES')).toBe(true);
    expect(canAccessPath('/sla', 'SUPPORT')).toBe(false);
  });

  it('missing role denies access', () => {
    expect(filterNavItems(null)).toEqual([]);
    expect(canAccessPath('/', undefined)).toBe(false);
  });
});
