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
 * - SALES/SUPPORT/VIEWER: sem financeiro de gestão por default (a visão
 *   parcial de SALES das próprias propostas/cobranças vive nas rotas de
 *   fatura/cobrança existentes, não neste módulo).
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
