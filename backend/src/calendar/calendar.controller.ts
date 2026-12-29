import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CalendarEventStatus, UserRole } from '../generated/prisma/client';
import { CalendarService } from './calendar.service';
import {
  ConfirmBookingRequestDto,
  CreateCalendarEventDto,
  PublicBookingRequestDto,
  RejectBookingRequestDto,
  ExchangeCalendarCodeDto,
  UpdateAvailabilityConfigDto,
  UpdateCalendarEventDto,
} from './dto/calendar.dto';
import { CurrentUser, TenantId } from '../common/decorators/tenant.decorator';
import { JwtPayload, Public, Roles } from '../common/constants';
import { Throttle } from '@nestjs/throttler';
import { IdempotencyKey, unwrapIdempotent } from '../idempotency/idempotency-key.decorator';

@ApiTags('calendar')
@ApiBearerAuth()
@Controller('calendar')
export class CalendarController {
  constructor(private readonly calendar: CalendarService) {}

  @Get('events')
  @Roles(UserRole.ADMIN, UserRole.MANAGER, UserRole.SALES, UserRole.SUPPORT, UserRole.VIEWER)
  list(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('assignedToId') assignedToId?: string,
    @Query('status') status?: CalendarEventStatus,
  ) {
    return this.calendar.list(tenantId, from, to, { assignedToId, status }, user);
  }

  @Get('events/export.csv')
  @Roles(UserRole.ADMIN, UserRole.MANAGER, UserRole.SALES)
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="agenda-atendimentos.csv"')
  @ApiOperation({ summary: 'Export appointments as CSV (pt-BR, Excel-friendly)' })
  exportCsv(
    @TenantId() tenantId: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('assignedToId') assignedToId?: string,
    @Query('status') status?: CalendarEventStatus,
  ) {
    return this.calendar.exportCsv(tenantId, from, to, { assignedToId, status });
  }

  @Get('technicians')
  @Roles(UserRole.ADMIN, UserRole.MANAGER, UserRole.SALES, UserRole.SUPPORT, UserRole.VIEWER)
  @ApiOperation({ summary: 'Technicians selectable in the agenda (id, name, role)' })
  technicians(@TenantId() tenantId: string, @CurrentUser() user: JwtPayload) {
    return this.calendar.technicians(tenantId, user);
  }

  @Get('availability-config')
  @Roles(UserRole.ADMIN, UserRole.MANAGER)
  @ApiOperation({ summary: 'Public-availability configuration (phase 2)' })
  availabilityConfig(@TenantId() tenantId: string) {
    return this.calendar.getAvailabilityConfig(tenantId);
  }

  @Put('availability-config')
  @Roles(UserRole.ADMIN, UserRole.MANAGER)
  @ApiOperation({ summary: 'Update public-availability configuration (phase 2)' })
  updateAvailabilityConfig(@TenantId() tenantId: string, @Body() dto: UpdateAvailabilityConfigDto) {
    return this.calendar.updateAvailabilityConfig(tenantId, dto);
  }

  @Public()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Header('Cache-Control', 'public, max-age=60')
  @Get('public/availability')
  @ApiOperation({ summary: 'Public free slots only (phase 2); no event data' })
  publicAvailability(
    @Query('tenant') tenant = 'inova',
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    return this.calendar.publicAvailability(tenant, from, to);
  }

  @Public()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('public/booking-requests')
  @ApiOperation({
    summary: 'Public booking request (phase 2): creates lead + requested event',
  })
  async publicBookingRequest(
    @Query('tenant') tenant = 'inova',
    @Body() dto: PublicBookingRequestDto,
    @IdempotencyKey() idempotencyKey: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ) {
    return unwrapIdempotent(
      response,
      await this.calendar.publicBookingRequestIdempotent(tenant, dto, new Date(), idempotencyKey),
    );
  }

  @Post('events')
  @Roles(UserRole.ADMIN, UserRole.MANAGER, UserRole.SALES)
  async create(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload | undefined,
    @Body() dto: CreateCalendarEventDto,
    @IdempotencyKey() idempotencyKey: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ) {
    return unwrapIdempotent(
      response,
      await this.calendar.createIdempotent(tenantId, dto, user?.sub, idempotencyKey),
    );
  }

  @Patch('events/:id')
  @Roles(UserRole.ADMIN, UserRole.MANAGER, UserRole.SALES)
  update(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload | undefined,
    @Param('id') id: string,
    @Body() dto: UpdateCalendarEventDto,
  ) {
    return this.calendar.update(tenantId, id, dto, user?.sub);
  }

  @Post('events/:id/confirm')
  @Roles(UserRole.ADMIN, UserRole.MANAGER, UserRole.SALES)
  @ApiOperation({
    summary: 'Confirm a pending public request, choosing technician and travel (phase 2)',
  })
  async confirmBookingRequest(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload | undefined,
    @Param('id') id: string,
    @Body() dto: ConfirmBookingRequestDto,
    @IdempotencyKey() idempotencyKey: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ) {
    return unwrapIdempotent(
      response,
      await this.calendar.confirmBookingRequestIdempotent(
        tenantId,
        id,
        dto,
        user?.sub,
        new Date(),
        idempotencyKey,
      ),
    );
  }

  @Post('events/:id/reject')
  @Roles(UserRole.ADMIN, UserRole.MANAGER, UserRole.SALES)
  @ApiOperation({
    summary: 'Reject a pending public request, freeing the slot and keeping the lead (phase 2)',
  })
  async rejectBookingRequest(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload | undefined,
    @Param('id') id: string,
    @Body() dto: RejectBookingRequestDto,
    @IdempotencyKey() idempotencyKey: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ) {
    return unwrapIdempotent(
      response,
      await this.calendar.rejectBookingRequestIdempotent(
        tenantId,
        id,
        dto,
        user?.sub,
        new Date(),
        idempotencyKey,
      ),
    );
  }

  @Delete('events/:id')
  @Roles(UserRole.ADMIN, UserRole.MANAGER, UserRole.SALES)
  @ApiOperation({ summary: 'Cancel an appointment, preserving history (status CANCELLED)' })
  remove(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload | undefined,
    @Param('id') id: string,
  ) {
    return this.calendar.remove(tenantId, id, user?.sub);
  }

  @Get('connect/:provider')
  @Roles(UserRole.ADMIN, UserRole.MANAGER, UserRole.SALES)
  @ApiOperation({ summary: 'OAuth URL for Google or Outlook (Spec 037)' })
  connect(@Param('provider') provider: string) {
    return this.calendar.connectUrl(provider);
  }

  @Post('oauth/exchange')
  @Roles(UserRole.ADMIN, UserRole.MANAGER, UserRole.SALES)
  exchange(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload | undefined,
    @Body() dto: ExchangeCalendarCodeDto,
  ) {
    const userId = user?.sub ?? 'api';
    return this.calendar.exchange(tenantId, userId, dto.provider, dto.code);
  }

  @Post('sync')
  @Roles(UserRole.ADMIN, UserRole.MANAGER, UserRole.SALES)
  sync(@TenantId() tenantId: string, @CurrentUser() user: JwtPayload | undefined) {
    return this.calendar.sync(tenantId, user?.sub ?? 'api');
  }
}
