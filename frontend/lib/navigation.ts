/** Roles alinhados ao enum Prisma `UserRole` (API NestJS). */
export type UserRole = 'SUPER_ADMIN' | 'ADMIN' | 'MANAGER' | 'SALES' | 'SUPPORT' | 'VIEWER';

export const ALL_ROLES: UserRole[] = [
  'SUPER_ADMIN',
  'ADMIN',
  'MANAGER',
  'SALES',
  'SUPPORT',
  'VIEWER',
];

/** Admin tenant + gestores (config, usuários, auditoria, bulk, financeiro). */
export const ADMIN_MANAGER_ROLES: UserRole[] = ['SUPER_ADMIN', 'ADMIN', 'MANAGER'];

/** Relatórios comerciais — alinhado a @Roles da API (ADMIN/MANAGER/SALES/SUPER_ADMIN). */
export const REPORTS_ROLES: UserRole[] = ['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'SALES'];

/**
 * Módulos do CRM fora do campo — spec 048: SUPPORT (técnico) não vê.
 * Alinhado ao @Roles de classe dos controllers (backend decide; aqui só menu).
 */
export const CRM_ROLES: UserRole[] = ['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'SALES', 'VIEWER'];

export type NavItem = {
  href: string;
  label: string;
  group: string;
  /** Lucide-like icon key for rail / bottom nav */
  icon: NavIconKey;
  /**
   * Papéis que veem o item. Omitido = ninguém (fail-closed, spec 050).
   * Spec 030 — alinhar aos `@Roles` da API.
   */
  roles?: UserRole[];
};

export type NavIconKey =
  | 'home'
  | 'building'
  | 'users'
  | 'leads'
  | 'funnel'
  | 'target'
  | 'calendar'
  | 'check'
  | 'box'
  | 'wrench'
  | 'file'
  | 'contract'
  | 'wallet'
  | 'receipt'
  | 'chat'
  | 'chart'
  | 'settings'
  | 'user'
  | 'shield'
  | 'audit'
  | 'admin'
  | 'more';

export const NAV_ITEMS: NavItem[] = [
  { href: '/', label: 'Dashboard', group: 'Principal', icon: 'home', roles: CRM_ROLES },
  { href: '/empresas', label: 'Empresas', group: 'CRM', icon: 'building', roles: CRM_ROLES },
  { href: '/contatos', label: 'Contatos', group: 'CRM', icon: 'users', roles: CRM_ROLES },
  { href: '/leads', label: 'Leads', group: 'CRM', icon: 'leads', roles: CRM_ROLES },
  { href: '/funil', label: 'Funil', group: 'CRM', icon: 'funnel', roles: CRM_ROLES },
  {
    href: '/oportunidades',
    label: 'Oportunidades',
    group: 'CRM',
    icon: 'target',
    roles: CRM_ROLES,
  },
  { href: '/agenda', label: 'Agenda', group: 'Operação', icon: 'calendar', roles: ALL_ROLES },
  {
    href: '/app-tecnico',
    label: 'App do técnico',
    group: 'Operação',
    icon: 'wrench',
    roles: ['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'SUPPORT'],
  },
  {
    href: '/sla',
    label: 'SLA e protocolos',
    group: 'Operação',
    icon: 'check',
    roles: ['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'SALES', 'VIEWER'],
  },
  { href: '/tarefas', label: 'Tarefas', group: 'Operação', icon: 'check', roles: ALL_ROLES },
  { href: '/produtos', label: 'Produtos', group: 'Catálogo', icon: 'box', roles: CRM_ROLES },
  { href: '/servicos', label: 'Serviços', group: 'Catálogo', icon: 'wrench', roles: CRM_ROLES },
  { href: '/propostas', label: 'Propostas', group: 'Comercial', icon: 'file', roles: CRM_ROLES },
  {
    href: '/ordens-servico',
    label: 'Ordens de serviço',
    group: 'Operação',
    icon: 'wrench',
    roles: ALL_ROLES,
  },
  {
    href: '/contratos',
    label: 'Contratos',
    group: 'Comercial',
    icon: 'contract',
    roles: CRM_ROLES,
  },
  {
    href: '/financeiro',
    label: 'Financeiro',
    group: 'Financeiro',
    icon: 'wallet',
    roles: ADMIN_MANAGER_ROLES,
  },
  {
    href: '/cobranca',
    label: 'Cobrança',
    group: 'Financeiro',
    icon: 'receipt',
    roles: ADMIN_MANAGER_ROLES,
  },
  { href: '/atendimento', label: 'Atendimento', group: 'Canais', icon: 'chat', roles: CRM_ROLES },
  {
    href: '/agentes-ia',
    label: 'Agentes de IA',
    group: 'Canais',
    icon: 'chat',
    roles: ['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'SALES'],
  },
  {
    href: '/relatorios',
    label: 'Relatórios',
    group: 'Insights',
    icon: 'chart',
    roles: REPORTS_ROLES,
  },
  {
    href: '/configuracoes',
    label: 'Configurações',
    group: 'Sistema',
    icon: 'settings',
    roles: ADMIN_MANAGER_ROLES,
  },
  {
    href: '/usuarios',
    label: 'Usuários',
    group: 'Sistema',
    icon: 'user',
    roles: ADMIN_MANAGER_ROLES,
  },
  {
    href: '/permissoes',
    label: 'Permissões',
    group: 'Sistema',
    icon: 'shield',
    roles: ADMIN_MANAGER_ROLES,
  },
  {
    href: '/auditoria',
    label: 'Auditoria',
    group: 'Sistema',
    icon: 'audit',
    roles: ADMIN_MANAGER_ROLES,
  },
  {
    href: '/bulk',
    label: 'Import/Export',
    group: 'Sistema',
    icon: 'file',
    roles: ADMIN_MANAGER_ROLES,
  },
  {
    href: '/admin',
    label: 'Admin SaaS',
    group: 'SaaS',
    icon: 'admin',
    roles: ['SUPER_ADMIN'],
  },
];

/** Bottom nav P0 — 4 destinos + Mais (abre drawer). */
export const BOTTOM_NAV_HREFS = ['/', '/leads', '/funil', '/atendimento'] as const;
/** Bottom nav do técnico (spec 048): só o que ele pode abrir. */
export const SUPPORT_BOTTOM_NAV_HREFS = [
  '/app-tecnico',
  '/agenda',
  '/ordens-servico',
  '/tarefas',
] as const;

export function normalizeRole(role: string | null | undefined): UserRole | null {
  if (!role) return null;
  const upper = role.trim().toUpperCase();
  return (ALL_ROLES as string[]).includes(upper) ? (upper as UserRole) : null;
}

export function canAccessNavItem(item: NavItem, role: string | null | undefined): boolean {
  const normalized = normalizeRole(role);
  if (!normalized) return false;
  // Spec 050 fail-closed: item sem roles não é liberado para ninguém.
  if (!item.roles) return false;
  return item.roles.includes(normalized);
}

export function filterNavItems(role: string | null | undefined): NavItem[] {
  return NAV_ITEMS.filter((item) => canAccessNavItem(item, role));
}

export function navGroupsForRole(role: string | null | undefined): string[] {
  return Array.from(new Set(filterNavItems(role).map((item) => item.group)));
}

/**
 * Resolve o item de nav mais específico que cobre o pathname
 * (ex.: `/leads/abc` → `/leads`). Sem match → rota desconhecida.
 */
export function findNavItemForPath(pathname: string): NavItem | undefined {
  const sorted = [...NAV_ITEMS].sort((a, b) => b.href.length - a.href.length);
  return sorted.find((item) => isNavActive(pathname, item.href));
}

export function homePathForRole(role: string | null | undefined, host?: string | null): string {
  // Spec 048: técnico cai no app; no host slatec a raiz já é o app.
  if (normalizeRole(role) === 'SUPPORT') {
    return host?.split(':')[0].trim().toLowerCase() === 'slatec.inovatitech.com.br'
      ? '/'
      : '/app-tecnico';
  }
  return '/';
}

export function canAccessPath(
  pathname: string,
  role: string | null | undefined,
  host?: string | null,
): boolean {
  // Raiz do slatec é o app do técnico (rewrite do middleware), não o Dashboard.
  if (
    pathname === '/' &&
    host?.split(':')[0].trim().toLowerCase() === 'slatec.inovatitech.com.br'
  ) {
    return canAccessPath('/app-tecnico', role);
  }
  const item = findNavItemForPath(pathname);
  // Spec 050 fail-closed (só apresentação; backend decide): rota sem item
  // de nav conhecido é negada para todos, não liberada para autenticado.
  if (!item) return false;
  return canAccessNavItem(item, role);
}

export const BOTTOM_NAV_ITEMS: NavItem[] = BOTTOM_NAV_HREFS.map((href) =>
  NAV_ITEMS.find((item) => item.href === href)!,
);

export const NAV_GROUPS = Array.from(new Set(NAV_ITEMS.map((item) => item.group)));

export function isNavActive(pathname: string, href: string): boolean {
  return href === '/' ? pathname === '/' : pathname === href || pathname.startsWith(`${href}/`);
}
