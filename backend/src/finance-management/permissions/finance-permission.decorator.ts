import { SetMetadata } from '@nestjs/common';
import { FinancePermission } from '../../generated/prisma/client';

/** Metadado lido pelo FinancePermissionGuard (spec 071 fatia 2). */
export const FINANCE_PERMISSION_KEY = 'financePermission';

/**
 * Declara a permissão financeira granular exigida pela rota. Soma-se ao
 * `@Roles` (fail-closed) já imposto globalmente: o papel abre a porta, a
 * permissão decide a função. Rota de controller financeiro sem este
 * decorator é recusada pelo FinancePermissionGuard (fail-closed).
 */
export const RequireFinancePermission = (permission: FinancePermission) =>
  SetMetadata(FINANCE_PERMISSION_KEY, permission);
