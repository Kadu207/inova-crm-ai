import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { AuditAction, FinancePermission, Prisma, UserRole } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { sanitizeAuditMetadata } from '../../audit/audit.service';
import {
  ALL_FINANCE_PERMISSIONS,
  EffectiveFinancePermission,
  FINANCE_ROLE_DEFAULTS,
  isFinanceEligibleRole,
  roleCeilingAllows,
  roleDefaultAllows,
} from './finance-permissions';

/**
 * Spec 071 fatia 2 — decisão de permissão financeira no backend.
 *
 * Decisões de Carlos (2026-12-30, separação do PR #98):
 * - Financeiro é só ADMIN/MANAGER: SUPPORT/SALES/VIEWER negados mesmo com
 *   override gravado (override legado não libera).
 * - Override NÃO fura o teto só-ADMIN: MANAGER nunca recebe FIN_REVERSE,
 *   FIN_CLOSE_CASH, FIN_MANAGE_ACCOUNTS nem FIN_MANAGE_CHART por override;
 *   tentar gravar é recusado aqui, no backend.
 * - ADMIN mantém o financeiro: override não revoga ADMIN (revogar FIN_VIEW
 *   bloqueia MANAGER, não o ADMIN).
 * Dentro do teto, override explícito vence o default do papel.
 * SUPER_ADMIN é plataforma. Sempre escopado por tenant (RLS via
 * withTenant: funciona dentro do guard, antes do interceptor de tenant).
 */
@Injectable()
export class FinancePermissionsService {
  constructor(private readonly prisma: PrismaService) {}

  async can(
    tenantId: string,
    userId: string,
    role: UserRole,
    permission: FinancePermission,
  ): Promise<boolean> {
    if (role === UserRole.SUPER_ADMIN || role === UserRole.ADMIN) return true;
    if (!roleCeilingAllows(role, permission)) return false;
    const override = await this.prisma.withTenant(tenantId, (tx) =>
      tx.financeUserPermission.findUnique({
        where: { tenantId_userId_permission: { tenantId, userId, permission } },
        select: { allowed: true },
      }),
    );
    if (override) return override.allowed;
    return roleDefaultAllows(role, permission);
  }

  /** Matriz efetiva do usuário (teto do papel + default + overrides). */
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
      // Fora do teto (papel inelegível ou só-ADMIN p/ MANAGER) e ADMIN:
      // override gravado não muda o resultado — a fonte é o papel.
      if (
        !roleCeilingAllows(role, permission) ||
        role === UserRole.ADMIN ||
        role === UserRole.SUPER_ADMIN
      ) {
        return {
          permission,
          allowed: roleCeilingAllows(role, permission),
          source: 'role' as const,
        };
      }
      if (overrideMap.has(permission)) {
        return { permission, allowed: overrideMap.get(permission)!, source: 'override' as const };
      }
      return { permission, allowed: roleDefaultAllows(role, permission), source: 'role' as const };
    });
  }

  /**
   * Substitui o conjunto de overrides do usuário (PUT absoluto, classe A:
   * mesmo payload = mesmo estado). Uma permissão fora da lista volta ao
   * default do papel. Transacional sob RLS, com auditoria antes/depois.
   *
   * Recusa (400) override acima do teto do papel do alvo e alvo de outro
   * tenant/inexistente (404) — nunca grava permissão para quem não é do
   * tenant (a FK composta no banco é a segunda trava).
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

    const role = await this.resolveRole(tenantId, userId);
    for (const [permission, allowed] of byPermission) {
      if (allowed && !roleCeilingAllows(role, permission)) {
        throw new BadRequestException(
          isFinanceEligibleRole(role)
            ? `Permissão ${permission} é só-ADMIN e não pode ser concedida por override a ${role}`
            : `Financeiro é só ADMIN/MANAGER: override não libera ${permission} para ${role}`,
        );
      }
      if (!allowed && (role === UserRole.ADMIN || role === UserRole.SUPER_ADMIN)) {
        throw new BadRequestException(
          `Override não revoga permissão financeira de ${role}; o ADMIN mantém o financeiro`,
        );
      }
    }

    await this.prisma.withTenant(tenantId, async (tx) => {
      const before = await tx.financeUserPermission.findMany({
        where: { tenantId, userId },
        select: { permission: true, allowed: true },
        orderBy: { permission: 'asc' },
      });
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
      const after = [...byPermission.entries()]
        .map(([permission, allowed]) => ({ permission, allowed }))
        .sort((a, b) => a.permission.localeCompare(b.permission));
      await tx.auditLog.create({
        data: {
          tenantId,
          userId: updatedById,
          action: AuditAction.UPDATE,
          entityType: 'finance_user_permission',
          entityId: userId,
          metadata: sanitizeAuditMetadata({
            targetUserId: userId,
            targetRole: role,
            before,
            after,
          }) as Prisma.InputJsonValue,
        },
      });
    });

    return this.effectiveFor(tenantId, userId, role);
  }

  /** Papel atual do usuário no tenant; alvo fora do tenant é 404. */
  async resolveRole(tenantId: string, userId: string): Promise<UserRole> {
    const user = await this.prisma.withTenant(tenantId, (tx) =>
      tx.user.findFirst({ where: { id: userId, tenantId }, select: { role: true } }),
    );
    if (!user) throw new NotFoundException('Usuário não encontrado neste tenant');
    return user.role;
  }

  /** Defaults estáticos por papel (para a tela de permissões). */
  roleDefaults(): Record<UserRole, readonly FinancePermission[]> {
    return FINANCE_ROLE_DEFAULTS as Record<UserRole, readonly FinancePermission[]>;
  }
}
