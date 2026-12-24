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
} from '@nestjs/common';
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

@ApiTags('calendar')
@ApiBearerAuth()
@Controller('calendar')
export class CalendarController {
  constructor(private readonly calendar: CalendarService) {}

  @Get('events')
  @Roles(UserRole.ADMIN, UserRole.MANAGER, UserRole.SALES, UserRole.SUPPORT, UserRole.VIEWER)
  list(
    @TenantId() tenantId: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('assignedToId') assignedToId?: string,
    @Query('status') status?: CalendarEventStatus,
  ) {
    return this.calendar.list(tenantId, from, to, { assignedToId, status });
  }

  @Get('events/export.csv')
  @Roles(UserRole.ADMIN, UserRole.MANAGER, UserRole.SALES, UserRole.SUPPORT)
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
  technicians(@TenantId() tenantId: string) {
    return this.calendar.technicians(tenantId);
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
  publicBookingRequest(@Query('tenant') tenant = 'inova', @Body() dto: PublicBookingRequestDto) {
    return this.calendar.publicBookingRequest(tenant, dto);
  }

  @Post('events')
  @Roles(UserRole.ADMIN, UserRole.MANAGER, UserRole.SALES, UserRole.SUPPORT)
  create(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload | undefined,
    @Body() dto: CreateCalendarEventDto,
  ) {
    return this.calendar.create(tenantId, dto, user?.sub);
  }

  @Patch('events/:id')
  @Roles(UserRole.ADMIN, UserRole.MANAGER, UserRole.SALES, UserRole.SUPPORT)
  update(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload | undefined,
    @Param('id') id: string,
    @Body() dto: UpdateCalendarEventDto,
  ) {
    return this.calendar.update(tenantId, id, dto, user?.sub);
  }

  @Post('events/:id/confirm')
  @Roles(UserRole.ADMIN, UserRole.MANAGER, UserRole.SALES, UserRole.SUPPORT)
  @ApiOperation({
    summary: 'Confirm a pending public request, choosing technician and travel (phase 2)',
  })
  confirmBookingRequest(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload | undefined,
    @Param('id') id: string,
    @Body() dto: ConfirmBookingRequestDto,
  ) {
    return this.calendar.confirmBookingRequest(tenantId, id, dto, user?.sub);
  }

  @Post('events/:id/reject')
  @Roles(UserRole.ADMIN, UserRole.MANAGER, UserRole.SALES, UserRole.SUPPORT)
  @ApiOperation({
    summary: 'Reject a pending public request, freeing the slot and keeping the lead (phase 2)',
  })
  rejectBookingRequest(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload | undefined,
    @Param('id') id: string,
    @Body() dto: RejectBookingRequestDto,
  ) {
    return this.calendar.rejectBookingRequest(tenantId, id, dto, user?.sub);
  }

  @Delete('events/:id')
  @Roles(UserRole.ADMIN, UserRole.MANAGER, UserRole.SALES, UserRole.SUPPORT)
  @ApiOperation({ summary: 'Cancel an appointment, preserving history (status CANCELLED)' })
  remove(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload | undefined,
    @Param('id') id: string,
  ) {
    return this.calendar.remove(tenantId, id, user?.sub);
  }

  @Get('connect/:provider')
  @Roles(UserRole.ADMIN, UserRole.MANAGER, UserRole.SALES, UserRole.SUPPORT)
  @ApiOperation({ summary: 'OAuth URL for Google or Outlook (Spec 037)' })
  connect(@Param('provider') provider: string) {
    return this.calendar.connectUrl(provider);
  }

  @Post('oauth/exchange')
  @Roles(UserRole.ADMIN, UserRole.MANAGER, UserRole.SALES, UserRole.SUPPORT)
  exchange(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload | undefined,
    @Body() dto: ExchangeCalendarCodeDto,
  ) {
    const userId = user?.sub ?? 'api';
    return this.calendar.exchange(tenantId, userId, dto.provider, dto.code);
  }

  @Post('sync')
  @Roles(UserRole.ADMIN, UserRole.MANAGER, UserRole.SALES, UserRole.SUPPORT)
  sync(@TenantId() tenantId: string, @CurrentUser() user: JwtPayload | undefined) {
    return this.calendar.sync(tenantId, user?.sub ?? 'api');
  }
}
