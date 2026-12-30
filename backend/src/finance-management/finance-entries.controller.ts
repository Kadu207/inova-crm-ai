import { Body, Controller, Get, Param, Patch, Post, Query, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { FinanceEntriesService } from './finance-entries.service';
import {
  CreateFinanceEntryDto,
  ListFinanceEntriesQueryDto,
  UpdateFinanceEntryDto,
} from './dto/finance-entry.dto';
import { CurrentUser, TenantId } from '../common/decorators/tenant.decorator';
import { JwtPayload, Roles } from '../common/constants';
import { UserRole, FinancePermission } from '../generated/prisma/client';
import { IdempotencyKey, unwrapIdempotent } from '../idempotency/idempotency-key.decorator';
import { FinancePermissionGuard } from './permissions/finance-permission.guard';
import { RequireFinancePermission } from './permissions/finance-permission.decorator';

@ApiTags('finance-entries')
@ApiBearerAuth()
@UseGuards(FinancePermissionGuard)
@Controller('finance/entries')
export class FinanceEntriesController {
  constructor(private readonly service: FinanceEntriesService) {}

  @Get()
  @Roles(UserRole.ADMIN, UserRole.MANAGER)
  @RequireFinancePermission(FinancePermission.FIN_VIEW)
  @ApiOperation({ summary: 'Listar lançamentos a pagar/receber (com filtros)' })
  findAll(@TenantId() tenantId: string, @Query() query: ListFinanceEntriesQueryDto) {
    return this.service.findAll(tenantId, query);
  }

  @Get(':id')
  @Roles(UserRole.ADMIN, UserRole.MANAGER)
  @RequireFinancePermission(FinancePermission.FIN_VIEW)
  @ApiOperation({ summary: 'Detalhe do lançamento' })
  findOne(@TenantId() tenantId: string, @Param('id') id: string) {
    return this.service.findOne(tenantId, id);
  }

  @Post()
  @Roles(UserRole.ADMIN, UserRole.MANAGER)
  @RequireFinancePermission(FinancePermission.FIN_POST)
  @ApiOperation({ summary: 'Criar lançamento a pagar/receber' })
  async create(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Body() dto: CreateFinanceEntryDto,
    @IdempotencyKey() idempotencyKey: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ) {
    return unwrapIdempotent(
      response,
      await this.service.createIdempotent(
        tenantId,
        dto,
        { actorId: user.sub, idempotencyKey },
        user.sub,
      ),
    );
  }

  @Patch(':id')
  @Roles(UserRole.ADMIN, UserRole.MANAGER)
  @RequireFinancePermission(FinancePermission.FIN_EDIT)
  @ApiOperation({ summary: 'Editar lançamento não quitado' })
  update(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @Body() dto: UpdateFinanceEntryDto,
  ) {
    return this.service.update(tenantId, id, dto, user.sub);
  }

  @Post(':id/cancel')
  @Roles(UserRole.ADMIN, UserRole.MANAGER)
  @RequireFinancePermission(FinancePermission.FIN_EDIT)
  @ApiOperation({ summary: 'Cancelar lançamento não quitado' })
  cancel(@TenantId() tenantId: string, @CurrentUser() user: JwtPayload, @Param('id') id: string) {
    return this.service.cancel(tenantId, id, user.sub);
  }
}
