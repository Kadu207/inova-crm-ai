import { Controller, Get, Post, Patch, Body, Param, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { FinanceService } from './finance.service';
import { CreateInvoiceDto, RegisterPaymentDto, UpdateInvoiceDto } from './dto/invoice.dto';
import { CurrentUser, TenantId } from '../common/decorators/tenant.decorator';
import { JwtPayload } from '../common/constants';
import { IdempotencyKey, unwrapIdempotent } from '../idempotency/idempotency-key.decorator';
import { Roles } from '../common/constants';
import { FinancePermission, UserRole } from '../generated/prisma/client';
import { FinancePermissionGuard } from '../finance-management/permissions/finance-permission.guard';
import { RequireFinancePermission } from '../finance-management/permissions/finance-permission.decorator';

/**
 * Recebimentos/invoices existentes sob a permissão financeira granular
 * (Spec 071): revogar FIN_VIEW de um MANAGER bloqueia leitura e cobrança
 * aqui também; ADMIN mantém. Guard fail-closed: rota nova sem
 * @RequireFinancePermission nasce fechada.
 */
@ApiTags('finance')
@ApiBearerAuth()
@UseGuards(FinancePermissionGuard)
@Controller('invoices')
export class FinanceController {
  constructor(private readonly financeService: FinanceService) {}

  @Get()
  @Roles(UserRole.ADMIN, UserRole.MANAGER)
  @RequireFinancePermission(FinancePermission.FIN_VIEW)
  @ApiOperation({ summary: 'List invoices' })
  findAll(@TenantId() tenantId: string) {
    return this.financeService.findAll(tenantId);
  }

  @Get('receivables/summary')
  @Roles(UserRole.ADMIN, UserRole.MANAGER)
  @RequireFinancePermission(FinancePermission.FIN_VIEW)
  @ApiOperation({ summary: 'Receivables summary (open/overdue/received)' })
  receivablesSummary(@TenantId() tenantId: string) {
    return this.financeService.receivablesSummary(tenantId);
  }

  @Post('receivables/alerts/run')
  @Roles(UserRole.ADMIN, UserRole.MANAGER)
  @RequireFinancePermission(FinancePermission.FIN_VIEW)
  @ApiOperation({ summary: 'Run receivable due/overdue alerts now' })
  runAlerts(@TenantId() tenantId: string) {
    return this.financeService.runReceivableAlerts(tenantId);
  }

  @Get(':id')
  @Roles(UserRole.ADMIN, UserRole.MANAGER)
  @RequireFinancePermission(FinancePermission.FIN_VIEW)
  @ApiOperation({ summary: 'Get invoice' })
  findOne(@TenantId() tenantId: string, @Param('id') id: string) {
    return this.financeService.findOne(tenantId, id);
  }

  @Post()
  @Roles(UserRole.ADMIN, UserRole.MANAGER)
  @RequireFinancePermission(FinancePermission.FIN_POST)
  @ApiOperation({ summary: 'Create invoice' })
  async create(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Body() dto: CreateInvoiceDto,
    @IdempotencyKey() idempotencyKey: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ) {
    return unwrapIdempotent(
      response,
      await this.financeService.createIdempotent(tenantId, dto, {
        actorId: user.sub,
        idempotencyKey,
      }),
    );
  }

  @Patch(':id')
  @Roles(UserRole.ADMIN, UserRole.MANAGER)
  @RequireFinancePermission(FinancePermission.FIN_EDIT)
  @ApiOperation({ summary: 'Update invoice' })
  update(@TenantId() tenantId: string, @Param('id') id: string, @Body() dto: UpdateInvoiceDto) {
    return this.financeService.update(tenantId, id, dto);
  }

  @Post(':id/approve')
  @Roles(UserRole.ADMIN, UserRole.MANAGER)
  @RequireFinancePermission(FinancePermission.FIN_POST)
  @ApiOperation({ summary: 'Approve invoice (HITL)' })
  approve(@TenantId() tenantId: string, @Param('id') id: string) {
    return this.financeService.approve(tenantId, id);
  }

  @Post(':id/pay')
  @Roles(UserRole.ADMIN)
  @RequireFinancePermission(FinancePermission.FIN_SETTLE)
  @ApiOperation({ summary: 'Mark receivable as settled (quitado)' })
  async markPaid(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @Body() dto: Partial<RegisterPaymentDto>,
    @IdempotencyKey() idempotencyKey: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ) {
    return unwrapIdempotent(
      response,
      await this.financeService.markPaidIdempotent(tenantId, id, dto, {
        actorId: user.sub,
        idempotencyKey,
      }),
    );
  }

  @Post(':id/payments')
  @Roles(UserRole.ADMIN)
  @RequireFinancePermission(FinancePermission.FIN_SETTLE)
  @ApiOperation({ summary: 'Register partial/full payment' })
  async registerPayment(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @Body() dto: RegisterPaymentDto,
    @IdempotencyKey() idempotencyKey: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ) {
    return unwrapIdempotent(
      response,
      await this.financeService.registerPaymentIdempotent(tenantId, id, dto, {
        actorId: user.sub,
        idempotencyKey,
      }),
    );
  }

  @Post(':id/reopen')
  @Roles(UserRole.ADMIN)
  @RequireFinancePermission(FinancePermission.FIN_REVERSE)
  @ApiOperation({ summary: 'Reopen settled receivable (refund payments)' })
  async reopen(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @IdempotencyKey() idempotencyKey: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ) {
    return unwrapIdempotent(
      response,
      await this.financeService.reopenIdempotent(tenantId, id, {
        actorId: user.sub,
        idempotencyKey,
      }),
    );
  }

  @Post(':id/charge')
  @Roles(UserRole.ADMIN, UserRole.MANAGER)
  @RequireFinancePermission(FinancePermission.FIN_VIEW)
  @ApiOperation({ summary: 'Generate charge message for open receivable' })
  async generateCharge(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @IdempotencyKey() idempotencyKey: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ) {
    return unwrapIdempotent(
      response,
      await this.financeService.generateChargeIdempotent(tenantId, id, {
        actorId: user.sub,
        idempotencyKey,
      }),
    );
  }
}
