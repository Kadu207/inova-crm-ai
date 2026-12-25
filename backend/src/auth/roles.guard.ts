import { Injectable, CanActivate, ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { UserRole } from '../generated/prisma/client';
import { ROLES_KEY, IS_PUBLIC_KEY, PLATFORM_API_KEY } from '../common/constants';

@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) {
      return true;
    }

    // PlatformApi: JwtAuthGuard já restringe ao API_TOKEN (escopo de
    // plataforma); aqui não há papel de usuário para conferir.
    const isPlatformApi = this.reflector.getAllAndOverride<boolean>(PLATFORM_API_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPlatformApi) {
      return true;
    }

    const requiredRoles = this.reflector.getAllAndOverride<UserRole[]>(ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    // Fail-closed (spec 048): rota autenticada sem @Roles nasce fechada.
    // Antes liberava qualquer autenticado — foi assim que SUPPORT
    // (técnico) enxergava leads/funil/dashboard direto na API.
    if (!requiredRoles || requiredRoles.length === 0) {
      throw new ForbiddenException('Insufficient permissions');
    }

    const request = context.switchToHttp().getRequest<{ user?: { role: UserRole } }>();
    const userRole = request.user?.role;

    // Platform super-admin bypasses endpoint role lists (many @Roles omit SUPER_ADMIN).
    if (userRole === UserRole.SUPER_ADMIN) {
      return true;
    }

    if (!userRole || !requiredRoles.includes(userRole)) {
      throw new ForbiddenException('Insufficient permissions');
    }

    return true;
  }
}
