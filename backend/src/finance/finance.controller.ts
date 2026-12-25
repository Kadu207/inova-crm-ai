import { Controller, Get, Post, Patch, Body, Param } from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { FinanceService } from './finance.service';
import { CreateInvoiceDto, RegisterPaymentDto, UpdateInvoiceDto } from './dto/invoice.dto';
import { TenantId } from '../common/decorators/tenant.decorator';
import { Roles } from '../common/constants';
import { UserRole } from '../generated/prisma/client';

@ApiTags('finance')
@ApiBearerAuth()
@Controller('invoices')
export class FinanceController {
  constructor(private readonly financeService: FinanceService) {}

  @Get()
  @Roles(UserRole.ADMIN, UserRole.MANAGER)
  @ApiOperation({ summary: 'List invoices' })
  findAll(@TenantId() tenantId: string) {
    return this.financeService.findAll(tenantId);
  }

  @Get('receivables/summary')
  @Roles(UserRole.ADMIN, UserRole.MANAGER)
  @ApiOperation({ summary: 'Receivables summary (open/overdue/received)' })
  receivablesSummary(@TenantId() tenantId: string) {
    return this.financeService.receivablesSummary(tenantId);
  }

  @Post('receivables/alerts/run')
  @Roles(UserRole.ADMIN, UserRole.MANAGER)
  @ApiOperation({ summary: 'Run receivable due/overdue alerts now' })
  runAlerts(@TenantId() tenantId: string) {
    return this.financeService.runReceivableAlerts(tenantId);
  }

  @Get(':id')
  @Roles(UserRole.ADMIN, UserRole.MANAGER)
  @ApiOperation({ summary: 'Get invoice' })
  findOne(@TenantId() tenantId: string, @Param('id') id: string) {
    return this.financeService.findOne(tenantId, id);
  }

  @Post()
  @Roles(UserRole.ADMIN, UserRole.MANAGER)
  @ApiOperation({ summary: 'Create invoice' })
  create(@TenantId() tenantId: string, @Body() dto: CreateInvoiceDto) {
    return this.financeService.create(tenantId, dto);
  }

  @Patch(':id')
  @Roles(UserRole.ADMIN, UserRole.MANAGER)
  @ApiOperation({ summary: 'Update invoice' })
  update(@TenantId() tenantId: string, @Param('id') id: string, @Body() dto: UpdateInvoiceDto) {
    return this.financeService.update(tenantId, id, dto);
  }

  @Post(':id/approve')
  @Roles(UserRole.ADMIN, UserRole.MANAGER)
  @ApiOperation({ summary: 'Approve invoice (HITL)' })
  approve(@TenantId() tenantId: string, @Param('id') id: string) {
    return this.financeService.approve(tenantId, id);
  }

  @Post(':id/pay')
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: 'Mark receivable as settled (quitado)' })
  markPaid(
    @TenantId() tenantId: string,
    @Param('id') id: string,
    @Body() dto: Partial<RegisterPaymentDto>,
  ) {
    return this.financeService.markPaid(tenantId, id, dto);
  }

  @Post(':id/payments')
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: 'Register partial/full payment' })
  registerPayment(
    @TenantId() tenantId: string,
    @Param('id') id: string,
    @Body() dto: RegisterPaymentDto,
  ) {
    return this.financeService.registerPayment(tenantId, id, dto);
  }

  @Post(':id/reopen')
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: 'Reopen settled receivable (refund payments)' })
  reopen(@TenantId() tenantId: string, @Param('id') id: string) {
    return this.financeService.reopen(tenantId, id);
  }

  @Post(':id/charge')
  @Roles(UserRole.ADMIN, UserRole.MANAGER)
  @ApiOperation({ summary: 'Generate charge message for open receivable' })
  generateCharge(@TenantId() tenantId: string, @Param('id') id: string) {
    return this.financeService.generateCharge(tenantId, id);
  }
}
