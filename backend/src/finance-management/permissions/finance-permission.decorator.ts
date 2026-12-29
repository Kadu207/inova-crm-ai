import { SetMetadata } from '@nestjs/common';
import { FinancePermission } from '../../generated/prisma/client';

/** Metadado lido pelo FinancePermissionGuard (spec 071 fatia 2). */
export const FINANCE_PERMISSION_KEY = 'financePermission';

/**
 * Declara a permissão financeira granular exigida pela rota. Soma-se ao
 * `@Roles` (fail-closed) já imposto globalmente: o papel abre a porta, a
 * permissão decide a função. Rota sem este decorator não é verificada pelo
 * FinancePermissionGuard — por isso o guard é aplicado só nos controllers
 * do financeiro de gestão.
 */
export const RequireFinancePermission = (permission: FinancePermission) =>
  SetMetadata(FINANCE_PERMISSION_KEY, permission);
