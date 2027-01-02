import { Body, Controller, Get, Param, Post, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { FinanceSettlementsService } from './finance-settlements.service';
import { ReverseSettlementDto, SettleEntryDto } from './dto/finance-settlement.dto';
import { CurrentUser, TenantId } from '../common/decorators/tenant.decorator';
import { JwtPayload, Roles } from '../common/constants';
import { FinancePermission, UserRole } from '../generated/prisma/client';
import { IdempotencyKey, unwrapIdempotent } from '../idempotency/idempotency-key.decorator';
import { FinancePermissionGuard } from './permissions/finance-permission.guard';
import { RequireFinancePermission } from './permissions/finance-permission.decorator';

@ApiTags('finance-settlements')
@ApiBearerAuth()
@UseGuards(FinancePermissionGuard)
@Controller('finance')
export class FinanceSettlementsController {
  constructor(private readonly service: FinanceSettlementsService) {}

  @Get('entries/:id/settlements')
  @Roles(UserRole.ADMIN, UserRole.MANAGER)
  @RequireFinancePermission(FinancePermission.FIN_VIEW)
  @ApiOperation({ summary: 'Listar baixas de um lançamento' })
  listByEntry(@TenantId() tenantId: string, @Param('id') id: string) {
    return this.service.listByEntry(tenantId, id);
  }

  @Post('entries/:id/settle')
  @Roles(UserRole.ADMIN, UserRole.MANAGER)
  @RequireFinancePermission(FinancePermission.FIN_SETTLE)
  @ApiOperation({ summary: 'Baixar (total/parcial) um lançamento ou parcela' })
  async settle(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @Body() dto: SettleEntryDto,
    @IdempotencyKey() idempotencyKey: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ) {
    return unwrapIdempotent(
      response,
      await this.service.settle(tenantId, id, dto, { actorId: user.sub, idempotencyKey }, user.sub),
    );
  }

  @Post('settlements/:id/reverse')
  @Roles(UserRole.ADMIN)
  @RequireFinancePermission(FinancePermission.FIN_REVERSE)
  @ApiOperation({ summary: 'Estornar uma baixa (só ADMIN; não apaga, audita)' })
  async reverse(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @Body() dto: ReverseSettlementDto,
    @IdempotencyKey() idempotencyKey: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ) {
    return unwrapIdempotent(
      response,
      await this.service.reverse(
        tenantId,
        id,
        dto,
        { actorId: user.sub, idempotencyKey },
        user.sub,
      ),
    );
  }
}
