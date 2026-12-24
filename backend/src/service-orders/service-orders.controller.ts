import { Body, Controller, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { ServiceOrderStatus, UserRole } from '../generated/prisma/client';
import { JwtPayload, Public, Roles } from '../common/constants';
import { CurrentUser, TenantId } from '../common/decorators/tenant.decorator';
import {
  CreateServiceOrderDto,
  CreateServiceOrderEntryDto,
  PublicServiceOrderAcceptDto,
  PublicServiceOrderTokenDto,
  UpdateServiceOrderDto,
  UpdateServiceOrderExecutionDto,
} from './dto/service-order.dto';
import { ServiceOrdersService } from './service-orders.service';

const COMMERCIAL = [UserRole.ADMIN, UserRole.MANAGER, UserRole.SALES] as const;

@ApiTags('service-orders')
@ApiBearerAuth()
@Controller('service-orders')
export class ServiceOrdersController {
  constructor(private readonly serviceOrdersService: ServiceOrdersService) {}

  @Get()
  findAll(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Query('status') status?: ServiceOrderStatus,
    @Query('assignedToId') assignedToId?: string,
  ) {
    return this.serviceOrdersService.findAll(tenantId, user, { status, assignedToId });
  }

  @Get(':id')
  findOne(@TenantId() tenantId: string, @CurrentUser() user: JwtPayload, @Param('id') id: string) {
    return this.serviceOrdersService.findOne(tenantId, user, id);
  }

  @Post()
  @Roles(...COMMERCIAL)
  create(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Body() dto: CreateServiceOrderDto,
  ) {
    return this.serviceOrdersService.create(tenantId, user, dto);
  }

  @Patch(':id')
  @Roles(...COMMERCIAL)
  update(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @Body() dto: UpdateServiceOrderDto,
  ) {
    return this.serviceOrdersService.update(tenantId, user, id, dto);
  }

  /** Execução do técnico responsável: sem campos de valor. */
  @Patch(':id/execution')
  @Roles(UserRole.ADMIN, UserRole.MANAGER, UserRole.SUPPORT)
  updateExecution(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @Body() dto: UpdateServiceOrderExecutionDto,
  ) {
    return this.serviceOrdersService.updateExecution(tenantId, user, id, dto);
  }

  @Post(':id/entries')
  @Roles(UserRole.ADMIN, UserRole.MANAGER, UserRole.SUPPORT)
  addEntry(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @Body() dto: CreateServiceOrderEntryDto,
  ) {
    return this.serviceOrdersService.addEntry(tenantId, user, id, dto);
  }

  @Post(':id/send-acceptance')
  @Roles(...COMMERCIAL)
  sendAcceptance(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
  ) {
    return this.serviceOrdersService.sendAcceptance(tenantId, user, id);
  }
}

/** Aceite do cliente por link: token no corpo, slug resolve o tenant (RLS). */
@ApiTags('public-service-orders')
@Controller('public/service-orders')
export class PublicServiceOrdersController {
  constructor(private readonly serviceOrdersService: ServiceOrdersService) {}

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post(':tenantSlug/view')
  view(@Param('tenantSlug') tenantSlug: string, @Body() dto: PublicServiceOrderTokenDto) {
    return this.serviceOrdersService.publicView(tenantSlug, dto.token);
  }

  @Public()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post(':tenantSlug/accept')
  accept(@Param('tenantSlug') tenantSlug: string, @Body() dto: PublicServiceOrderAcceptDto) {
    return this.serviceOrdersService.publicAccept(tenantSlug, dto);
  }
}
