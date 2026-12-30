import { Body, Controller, Get, Param, Patch, Post, Query, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { FinanceCostCentersService } from './finance-cost-centers.service';
import {
  CreateFinanceCostCenterDto,
  UpdateFinanceCostCenterDto,
} from './dto/finance-cost-center.dto';
import { CurrentUser, TenantId } from '../common/decorators/tenant.decorator';
import { JwtPayload, Roles } from '../common/constants';
import { UserRole, FinancePermission } from '../generated/prisma/client';
import { IdempotencyKey, unwrapIdempotent } from '../idempotency/idempotency-key.decorator';
import { FinancePermissionGuard } from './permissions/finance-permission.guard';
import { RequireFinancePermission } from './permissions/finance-permission.decorator';

@ApiTags('finance-cost-centers')
@ApiBearerAuth()
@UseGuards(FinancePermissionGuard)
@Controller('finance/cost-centers')
export class FinanceCostCentersController {
  constructor(private readonly service: FinanceCostCentersService) {}

  @Get()
  @Roles(UserRole.ADMIN, UserRole.MANAGER)
  @RequireFinancePermission(FinancePermission.FIN_VIEW)
  @ApiOperation({ summary: 'Listar centros de custo' })
  findAll(@TenantId() tenantId: string, @Query('includeInactive') includeInactive?: string) {
    return this.service.findAll(tenantId, includeInactive === 'true');
  }

  @Get(':id')
  @Roles(UserRole.ADMIN, UserRole.MANAGER)
  @RequireFinancePermission(FinancePermission.FIN_VIEW)
  @ApiOperation({ summary: 'Detalhe do centro de custo' })
  findOne(@TenantId() tenantId: string, @Param('id') id: string) {
    return this.service.findOne(tenantId, id);
  }

  @Post()
  @Roles(UserRole.ADMIN, UserRole.MANAGER)
  @RequireFinancePermission(FinancePermission.FIN_MANAGE_CHART)
  @ApiOperation({ summary: 'Criar centro de custo' })
  async create(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Body() dto: CreateFinanceCostCenterDto,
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
  @ApiOperation({ summary: 'Editar/inativar centro de custo' })
  update(
    @TenantId() tenantId: string,
    @Param('id') id: string,
    @Body() dto: UpdateFinanceCostCenterDto,
  ) {
    return this.service.update(tenantId, id, dto);
  }
}
