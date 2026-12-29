import { Body, Controller, Get, Param, Patch, Post, Query, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { FinanceChartAccountsService } from './finance-chart-accounts.service';
import {
  CreateFinanceChartAccountDto,
  UpdateFinanceChartAccountDto,
} from './dto/finance-chart-account.dto';
import { CurrentUser, TenantId } from '../common/decorators/tenant.decorator';
import { JwtPayload, Roles } from '../common/constants';
import { UserRole, FinancePermission } from '../generated/prisma/client';
import { IdempotencyKey, unwrapIdempotent } from '../idempotency/idempotency-key.decorator';
import { FinancePermissionGuard } from './permissions/finance-permission.guard';
import { RequireFinancePermission } from './permissions/finance-permission.decorator';

@ApiTags('finance-chart-accounts')
@ApiBearerAuth()
@UseGuards(FinancePermissionGuard)
@Controller('finance/chart-accounts')
export class FinanceChartAccountsController {
  constructor(private readonly service: FinanceChartAccountsService) {}

  @Get()
  @Roles(UserRole.ADMIN, UserRole.MANAGER)
  @RequireFinancePermission(FinancePermission.FIN_VIEW)
  @ApiOperation({ summary: 'Listar plano de contas' })
  findAll(@TenantId() tenantId: string, @Query('includeInactive') includeInactive?: string) {
    return this.service.findAll(tenantId, includeInactive === 'true');
  }

  @Get(':id')
  @Roles(UserRole.ADMIN, UserRole.MANAGER)
  @RequireFinancePermission(FinancePermission.FIN_VIEW)
  @ApiOperation({ summary: 'Detalhe da categoria' })
  findOne(@TenantId() tenantId: string, @Param('id') id: string) {
    return this.service.findOne(tenantId, id);
  }

  @Post()
  @Roles(UserRole.ADMIN, UserRole.MANAGER)
  @RequireFinancePermission(FinancePermission.FIN_MANAGE_CHART)
  @ApiOperation({ summary: 'Criar categoria do plano de contas' })
  async create(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Body() dto: CreateFinanceChartAccountDto,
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
  @RequireFinancePermission(FinancePermission.FIN_MANAGE_CHART)
  @ApiOperation({ summary: 'Editar/inativar categoria' })
  update(
    @TenantId() tenantId: string,
    @Param('id') id: string,
    @Body() dto: UpdateFinanceChartAccountDto,
  ) {
    return this.service.update(tenantId, id, dto);
  }
}
