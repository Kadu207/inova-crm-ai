import type { UserRole } from './navigation';

/** Apenas apresentação. Papéis atribuíveis e permissões vêm da API (backend). */
export type AssignableRole = Exclude<UserRole, 'SUPER_ADMIN'>;

export const ROLE_LABELS: Record<UserRole, string> = {
  SUPER_ADMIN: 'Super admin',
  ADMIN: 'Administrador',
  MANAGER: 'Gestor',
  SALES: 'Vendas',
  SUPPORT: 'Técnico (app do técnico)',
  VIEWER: 'Somente leitura',
};

export type RolePermissionItem = {
  role: AssignableRole;
  label: string;
  permissions: { label: string; allowed: boolean }[];
};
