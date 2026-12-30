import { Body, Controller, Get, Param, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { FinancePermissionsService } from './permissions/finance-permissions.service';
import { SetFinancePermissionsDto } from './dto/finance-permissions.dto';
import { CurrentUser, TenantId } from '../common/decorators/tenant.decorator';
import { JwtPayload, Roles } from '../common/constants';
import { UserRole } from '../generated/prisma/client';

/**
 * Administração das permissões financeiras granulares (Spec 071 RF-09).
 * Gerir permissões é ação de ADMIN; MANAGER só lê a matriz. Protegido pelo
 * RolesGuard global — não precisa do FinancePermissionGuard (é meta).
 */
@ApiTags('finance-permissions')
@ApiBearerAuth()
@Controller('finance/permissions')
export class FinancePermissionsController {
  constructor(private readonly permissions: FinancePermissionsService) {}

  @Get('defaults')
  @Roles(UserRole.ADMIN, UserRole.MANAGER)
  @ApiOperation({ summary: 'Defaults de permissão financeira por papel' })
  defaults() {
    return this.permissions.roleDefaults();
  }

  @Get(':userId')
  @Roles(UserRole.ADMIN, UserRole.MANAGER)
  @ApiOperation({ summary: 'Permissões financeiras efetivas de um colaborador' })
  async effective(@TenantId() tenantId: string, @Param('userId') userId: string) {
    const role = await this.permissions.resolveRole(tenantId, userId);
    return {
      userId,
      role,
      permissions: await this.permissions.effectiveFor(tenantId, userId, role),
    };
  }

  @Put(':userId')
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: 'Definir overrides de permissão financeira (absoluto)' })
  async set(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Param('userId') userId: string,
    @Body() dto: SetFinancePermissionsDto,
  ) {
    const permissions = await this.permissions.replaceOverrides(
      tenantId,
      userId,
      dto.permissions,
      user.sub,
    );
    return { userId, permissions };
  }
}
