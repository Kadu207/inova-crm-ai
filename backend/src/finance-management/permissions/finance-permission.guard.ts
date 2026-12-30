import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { FinancePermission, UserRole } from '../../generated/prisma/client';
import { FINANCE_PERMISSION_KEY } from './finance-permission.decorator';
import { FinancePermissionsService } from './finance-permissions.service';

interface FinanceRequest {
  tenantId?: string;
  user?: { sub?: string; tenantId?: string; role?: UserRole };
}

/**
 * Spec 071 fatia 2 — guard de permissão financeira granular.
 *
 * Roda DEPOIS dos guards globais (JwtAuthGuard → RolesGuard): o papel já
 * foi conferido; aqui decide-se a FUNÇÃO. FAIL-CLOSED: rota de controller
 * financeiro sem `@RequireFinancePermission` nasce fechada (403), igual ao
 * RolesGuard sem `@Roles` — decorator esquecido não abre rota para MANAGER.
 * Sem usuário/tenant = 403. Usa withTenant no service (RLS), pois o
 * interceptor de tenant (ALS) só roda depois dos guards.
 */
@Injectable()
export class FinancePermissionGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly permissions: FinancePermissionsService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const required = this.reflector.getAllAndOverride<FinancePermission | undefined>(
      FINANCE_PERMISSION_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (!required) {
      throw new ForbiddenException(
        'Rota financeira sem permissão declarada (@RequireFinancePermission) — fechada por padrão',
      );
    }

    const req = context.switchToHttp().getRequest<FinanceRequest>();
    const tenantId = req.tenantId ?? req.user?.tenantId;
    const userId = req.user?.sub;
    const role = req.user?.role;
    if (!tenantId || !userId || !role) {
      throw new ForbiddenException('Contexto insuficiente para permissão financeira');
    }

    const allowed = await this.permissions.can(tenantId, userId, role, required);
    if (!allowed) {
      throw new ForbiddenException(`Permissão financeira negada: ${required}`);
    }
    return true;
  }
}
