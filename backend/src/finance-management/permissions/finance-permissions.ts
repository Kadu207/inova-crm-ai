import { FinancePermission, UserRole } from '../../generated/prisma/client';

/**
 * Spec 071 fatia 2 — defaults de permissão financeira por papel.
 *
 * O papel define o conjunto DEFAULT; `finance_user_permissions` sobrepõe
 * por colaborador (RF-09). A decisão final é sempre do backend, em
 * `FinancePermissionsService.can()`:
 *   override explícito do usuário  >  default do papel.
 *
 * Decisões aprovadas por Carlos (2026-12-28, Fatia 1):
 * - D-04: MANAGER lança/edita/baixa/concilia/DDA; NÃO estorna, NÃO fecha
 *   caixa, NÃO mexe no plano de contas estrutural nem em contas bancárias.
 * - SALES/SUPPORT/VIEWER: sem financeiro (decisão de Carlos em 2026-12-30:
 *   financeiro só ADMIN/MANAGER; override não libera esses papéis).
 * - SUPER_ADMIN: plataforma — liberado por construção no guard.
 */

export const ALL_FINANCE_PERMISSIONS: FinancePermission[] = [
  FinancePermission.FIN_VIEW,
  FinancePermission.FIN_POST,
  FinancePermission.FIN_EDIT,
  FinancePermission.FIN_SETTLE,
  FinancePermission.FIN_REVERSE,
  FinancePermission.FIN_RECONCILE,
  FinancePermission.FIN_CLOSE_CASH,
  FinancePermission.FIN_MANAGE_ACCOUNTS,
  FinancePermission.FIN_MANAGE_CHART,
  FinancePermission.FIN_VIEW_DRE,
  FinancePermission.FIN_EXPORT,
  FinancePermission.FIN_MANAGE_DDA,
];

const MANAGER_DEFAULTS: FinancePermission[] = [
  FinancePermission.FIN_VIEW,
  FinancePermission.FIN_POST,
  FinancePermission.FIN_EDIT,
  FinancePermission.FIN_SETTLE,
  FinancePermission.FIN_RECONCILE,
  FinancePermission.FIN_VIEW_DRE,
  FinancePermission.FIN_EXPORT,
  FinancePermission.FIN_MANAGE_DDA,
];

/** Default por papel. Papéis ausentes = nenhuma permissão por default. */
export const FINANCE_ROLE_DEFAULTS: Readonly<Record<UserRole, readonly FinancePermission[]>> = {
  [UserRole.SUPER_ADMIN]: ALL_FINANCE_PERMISSIONS,
  [UserRole.ADMIN]: ALL_FINANCE_PERMISSIONS,
  [UserRole.MANAGER]: MANAGER_DEFAULTS,
  [UserRole.SALES]: [],
  [UserRole.SUPPORT]: [],
  [UserRole.VIEWER]: [],
};

export function roleDefaultAllows(role: UserRole, permission: FinancePermission): boolean {
  return (FINANCE_ROLE_DEFAULTS[role] ?? []).includes(permission);
}

export interface EffectiveFinancePermission {
  permission: FinancePermission;
  allowed: boolean;
  /** 'role' = default do papel; 'override' = ajuste por colaborador. */
  source: 'role' | 'override';
}

/**
 * Decisão de Carlos (2026-12-30, separação do PR #98): financeiro é só
 * ADMIN/MANAGER. SUPPORT/SALES/VIEWER são negados direto na API mesmo com
 * override gravado, e override NÃO fura o teto só-ADMIN para MANAGER.
 */
export const FINANCE_ELIGIBLE_ROLES: readonly UserRole[] = [UserRole.ADMIN, UserRole.MANAGER];

/** Permissões só-ADMIN: override para MANAGER é recusado no backend. */
export const ADMIN_ONLY_FINANCE_PERMISSIONS: readonly FinancePermission[] = [
  FinancePermission.FIN_REVERSE,
  FinancePermission.FIN_CLOSE_CASH,
  FinancePermission.FIN_MANAGE_ACCOUNTS,
  FinancePermission.FIN_MANAGE_CHART,
];

export function isFinanceEligibleRole(role: UserRole): boolean {
  return role === UserRole.SUPER_ADMIN || FINANCE_ELIGIBLE_ROLES.includes(role);
}

/**
 * Teto do papel: o máximo que um override pode conceder. ADMIN/SUPER_ADMIN
 * têm tudo (override não revoga ADMIN); MANAGER tem tudo exceto só-ADMIN;
 * demais papéis, nada.
 */
export function roleCeilingAllows(role: UserRole, permission: FinancePermission): boolean {
  if (role === UserRole.SUPER_ADMIN || role === UserRole.ADMIN) return true;
  if (role === UserRole.MANAGER) return !ADMIN_ONLY_FINANCE_PERMISSIONS.includes(permission);
  return false;
}
