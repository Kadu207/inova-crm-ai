import { Injectable } from '@nestjs/common';
import { FinancePermission, UserRole } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import {
  ALL_FINANCE_PERMISSIONS,
  EffectiveFinancePermission,
  FINANCE_ROLE_DEFAULTS,
  roleDefaultAllows,
} from './finance-permissions';

/**
 * Spec 071 fatia 2 — decisão de permissão financeira no backend.
 * Override por colaborador vence o default do papel. SUPER_ADMIN é
 * plataforma (liberado no guard). Sempre escopado por tenant (RLS via
 * withTenant: funciona dentro do guard, antes do interceptor de tenant).
 */
@Injectable()
export class FinancePermissionsService {
  constructor(private readonly prisma: PrismaService) {}

  /** Override explícito (se houver) vence; senão, default do papel. */
  async can(
    tenantId: string,
    userId: string,
    role: UserRole,
    permission: FinancePermission,
  ): Promise<boolean> {
    if (role === UserRole.SUPER_ADMIN) return true;
    const override = await this.prisma.withTenant(tenantId, (tx) =>
      tx.financeUserPermission.findUnique({
        where: { tenantId_userId_permission: { tenantId, userId, permission } },
        select: { allowed: true },
      }),
    );
    if (override) return override.allowed;
    return roleDefaultAllows(role, permission);
  }

  /** Matriz efetiva do usuário (default do papel + overrides). */
  async effectiveFor(
    tenantId: string,
    userId: string,
    role: UserRole,
  ): Promise<EffectiveFinancePermission[]> {
    const overrides = await this.prisma.withTenant(tenantId, (tx) =>
      tx.financeUserPermission.findMany({
        where: { tenantId, userId },
        select: { permission: true, allowed: true },
      }),
    );
    const overrideMap = new Map(overrides.map((o) => [o.permission, o.allowed]));
    return ALL_FINANCE_PERMISSIONS.map((permission) => {
      if (overrideMap.has(permission)) {
        return { permission, allowed: overrideMap.get(permission)!, source: 'override' as const };
      }
      return { permission, allowed: roleDefaultAllows(role, permission), source: 'role' as const };
    });
  }

  /**
   * Substitui o conjunto de overrides do usuário (PUT absoluto, classe A:
   * mesmo payload = mesmo estado). Uma permissão fora da lista volta ao
   * default do papel. Transacional sob RLS.
   */
  async replaceOverrides(
    tenantId: string,
    userId: string,
    updates: { permission: FinancePermission; allowed: boolean }[],
    updatedById?: string,
  ): Promise<EffectiveFinancePermission[]> {
    // Dedup por permissão: a última ocorrência vence (payload idempotente).
    const byPermission = new Map<FinancePermission, boolean>();
    for (const u of updates) byPermission.set(u.permission, u.allowed);

    await this.prisma.withTenant(tenantId, async (tx) => {
      await tx.financeUserPermission.deleteMany({ where: { tenantId, userId } });
      if (byPermission.size > 0) {
        await tx.financeUserPermission.createMany({
          data: [...byPermission.entries()].map(([permission, allowed]) => ({
            tenantId,
            userId,
            permission,
            allowed,
            updatedById,
          })),
        });
      }
    });

    const role = await this.resolveRole(tenantId, userId);
    return this.effectiveFor(tenantId, userId, role);
  }

  /** Papel atual do usuário no tenant (para montar a matriz efetiva). */
  async resolveRole(tenantId: string, userId: string): Promise<UserRole> {
    const user = await this.prisma.withTenant(tenantId, (tx) =>
      tx.user.findFirst({ where: { id: userId, tenantId }, select: { role: true } }),
    );
    return user?.role ?? UserRole.VIEWER;
  }

  /** Defaults estáticos por papel (para a tela de permissões). */
  roleDefaults(): Record<UserRole, readonly FinancePermission[]> {
    return FINANCE_ROLE_DEFAULTS as Record<UserRole, readonly FinancePermission[]>;
  }
}
