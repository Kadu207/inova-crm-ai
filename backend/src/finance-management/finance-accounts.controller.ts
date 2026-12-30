import { Body, Controller, Get, Param, Patch, Post, Query, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { FinanceAccountsService } from './finance-accounts.service';
import { CreateFinanceAccountDto, UpdateFinanceAccountDto } from './dto/finance-account.dto';
import { CurrentUser, TenantId } from '../common/decorators/tenant.decorator';
import { JwtPayload, Roles } from '../common/constants';
import { UserRole, FinancePermission } from '../generated/prisma/client';
import { IdempotencyKey, unwrapIdempotent } from '../idempotency/idempotency-key.decorator';
import { FinancePermissionGuard } from './permissions/finance-permission.guard';
import { RequireFinancePermission } from './permissions/finance-permission.decorator';

@ApiTags('finance-accounts')
@ApiBearerAuth()
@UseGuards(FinancePermissionGuard)
@Controller('finance/accounts')
export class FinanceAccountsController {
  constructor(private readonly service: FinanceAccountsService) {}

  @Get()
  @Roles(UserRole.ADMIN, UserRole.MANAGER)
  @RequireFinancePermission(FinancePermission.FIN_VIEW)
  @ApiOperation({ summary: 'Listar contas e caixas' })
  findAll(@TenantId() tenantId: string, @Query('includeInactive') includeInactive?: string) {
    return this.service.findAll(tenantId, includeInactive === 'true');
  }

  @Get(':id')
  @Roles(UserRole.ADMIN, UserRole.MANAGER)
  @RequireFinancePermission(FinancePermission.FIN_VIEW)
  @ApiOperation({ summary: 'Detalhe da conta/caixa' })
  findOne(@TenantId() tenantId: string, @Param('id') id: string) {
    return this.service.findOne(tenantId, id);
  }

  @Post()
  @Roles(UserRole.ADMIN, UserRole.MANAGER)
  @RequireFinancePermission(FinancePermission.FIN_MANAGE_ACCOUNTS)
  @ApiOperation({ summary: 'Criar conta/caixa' })
  async create(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Body() dto: CreateFinanceAccountDto,
    @IdempotencyKey() idempotencyKey: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ) {
    return unwrapIdempotent(
      response,
      await this.service.createIdempotent(tenantId, dto, { actorId: user.sub, idempotencyKey }),
    );
  }

  @Patch(':id')
  @Roles(UserRole.ADMIN, UserRole.MANAGER)
  @RequireFinancePermission(FinancePermission.FIN_MANAGE_ACCOUNTS)
  @ApiOperation({ summary: 'Editar/inativar conta/caixa' })
  update(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @Body() dto: UpdateFinanceAccountDto,
  ) {
    return this.service.update(tenantId, id, dto, user.sub);
  }
}
