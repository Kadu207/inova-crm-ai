import type { UserRole } from './navigation';

export type AssignableRole = Exclude<UserRole, 'SUPER_ADMIN'>;

export const ROLE_LABELS: Record<UserRole, string> = {
  SUPER_ADMIN: 'Super admin',
  ADMIN: 'Administrador',
  MANAGER: 'Gestor',
  SALES: 'Vendas',
  SUPPORT: 'Atendimento / técnico',
  VIEWER: 'Somente leitura',
};

export const ASSIGNABLE_ROLES: AssignableRole[] = [
  'SUPPORT',
  'SALES',
  'MANAGER',
  'ADMIN',
  'VIEWER',
];

export type RolePermission = { label: string; allowed: boolean };

export const ROLE_PERMISSIONS: Record<AssignableRole, RolePermission[]> = {
  ADMIN: [
    { label: 'Agenda: ver, criar, editar e mudar status', allowed: true },
    { label: 'Usuários e permissões', allowed: true },
    { label: 'Financeiro e cobrança', allowed: true },
    { label: 'Configurações do tenant', allowed: true },
  ],
  MANAGER: [
    { label: 'Agenda: ver, criar, editar e mudar status', allowed: true },
    { label: 'Usuários e permissões (visualizar)', allowed: true },
    { label: 'Financeiro e cobrança', allowed: true },
    { label: 'Configurações do tenant', allowed: true },
  ],
  SALES: [
    { label: 'Agenda: ver, criar, editar e mudar status', allowed: true },
    { label: 'Leads, funil e relatórios', allowed: true },
    { label: 'Usuários e permissões', allowed: false },
    { label: 'Financeiro e cobrança', allowed: false },
  ],
  SUPPORT: [
    { label: 'Agenda: ver, criar, editar e mudar status', allowed: true },
    { label: 'Conversas de atendimento e tarefas', allowed: true },
    { label: 'Usuários e permissões', allowed: false },
    { label: 'Financeiro e cobrança', allowed: false },
    { label: 'Configurar disponibilidade pública', allowed: false },
  ],
  VIEWER: [
    { label: 'Agenda: somente visualizar', allowed: true },
    { label: 'Agenda: criar, editar ou mudar status', allowed: false },
    { label: 'Usuários e permissões', allowed: false },
    { label: 'Financeiro e cobrança', allowed: false },
  ],
};
