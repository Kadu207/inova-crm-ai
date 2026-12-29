import { Controller, Get, Post, Patch, Body, Param, Res } from '@nestjs/common';
import type { Response } from 'express';
import { ApiTags, ApiBearerAuth } from '@nestjs/swagger';
import { UserRole } from '../generated/prisma/client';
import { BillingService } from './billing.service';
import { CreatePaymentDto, UpdatePaymentDto } from './dto/payment.dto';
import { CurrentUser, TenantId } from '../common/decorators/tenant.decorator';
import { JwtPayload } from '../common/constants';
import { IdempotencyKey, unwrapIdempotent } from '../idempotency/idempotency-key.decorator';
import { Roles } from '../common/constants';

@ApiTags('billing')
@ApiBearerAuth()
@Controller('payments')
export class BillingController {
  constructor(private readonly billingService: BillingService) {}

  @Get()
  @Roles(UserRole.ADMIN, UserRole.MANAGER)
  findAll(@TenantId() tenantId: string) {
    return this.billingService.findAll(tenantId);
  }

  @Get(':id')
  @Roles(UserRole.ADMIN, UserRole.MANAGER)
  findOne(@TenantId() tenantId: string, @Param('id') id: string) {
    return this.billingService.findOne(tenantId, id);
  }

  @Post()
  @Roles(UserRole.ADMIN)
  async create(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Body() dto: CreatePaymentDto,
    @IdempotencyKey() idempotencyKey: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ) {
    return unwrapIdempotent(
      response,
      await this.billingService.createIdempotent(tenantId, dto, {
        actorId: user.sub,
        idempotencyKey,
      }),
    );
  }

  @Patch(':id')
  @Roles(UserRole.ADMIN)
  update(@TenantId() tenantId: string, @Param('id') id: string, @Body() dto: UpdatePaymentDto) {
    return this.billingService.update(tenantId, id, dto);
  }
}
