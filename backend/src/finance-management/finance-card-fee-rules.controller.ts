import { Body, Controller, Get, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { FinanceCardFeeRulesService } from './finance-card-fee-rules.service';
import {
  CreateCardFeeRuleDto,
  ListCardFeeRulesQueryDto,
  SimulateCardFeeDto,
  UpdateCardFeeRuleDto,
} from './dto/finance-card-fee-rule.dto';
import { CurrentUser, TenantId } from '../common/decorators/tenant.decorator';
import { JwtPayload, Roles } from '../common/constants';
import { FinancePermission, UserRole } from '../generated/prisma/client';
import { FinancePermissionGuard } from './permissions/finance-permission.guard';
import { RequireFinancePermission } from './permissions/finance-permission.decorator';

@ApiTags('finance-card-fee-rules')
@ApiBearerAuth()
@UseGuards(FinancePermissionGuard)
@Controller('finance/card-fee-rules')
export class FinanceCardFeeRulesController {
  constructor(private readonly service: FinanceCardFeeRulesService) {}

  @Get()
  @Roles(UserRole.ADMIN, UserRole.MANAGER)
  @RequireFinancePermission(FinancePermission.FIN_VIEW)
  @ApiOperation({ summary: 'Listar regras de taxa de maquininha' })
  findAll(@TenantId() tenantId: string, @Query() query: ListCardFeeRulesQueryDto) {
    return this.service.findAll(tenantId, query);
  }

  @Post('simulate')
  @Roles(UserRole.ADMIN, UserRole.MANAGER)
  @RequireFinancePermission(FinancePermission.FIN_VIEW)
  @ApiOperation({ summary: 'Simular taxa/líquido/data de recebimento da maquininha' })
  simulate(@TenantId() tenantId: string, @Body() dto: SimulateCardFeeDto) {
    return this.service.simulate(tenantId, dto);
  }

  @Post()
  @Roles(UserRole.ADMIN)
  @RequireFinancePermission(FinancePermission.FIN_MANAGE_ACCOUNTS)
  @ApiOperation({ summary: 'Cadastrar regra de taxa de maquininha' })
  create(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Body() dto: CreateCardFeeRuleDto,
  ) {
    return this.service.create(tenantId, dto, user.sub);
  }

  @Patch(':id')
  @Roles(UserRole.ADMIN)
  @RequireFinancePermission(FinancePermission.FIN_MANAGE_ACCOUNTS)
  @ApiOperation({ summary: 'Editar/inativar regra de taxa de maquininha' })
  update(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @Body() dto: UpdateCardFeeRuleDto,
  ) {
    return this.service.update(tenantId, id, dto, user.sub);
  }
}
