import { Body, Controller, Get, Param, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { UserRole } from '../generated/prisma/client';
import { JwtPayload, Roles } from '../common/constants';
import { CurrentUser, TenantId } from '../common/decorators/tenant.decorator';
import { UpsertFieldReminderConfigDto } from './dto/field-reminders.dto';
import { FieldRouteRemindersService } from './field-route-reminders.service';

/**
 * Spec 044 — rota do dia e lembretes Telegram do app do técnico.
 * @Roles é a primeira barreira; a regra fina (técnico só o próprio,
 * só gestor configura, papel vindo do banco) é do serviço.
 */
@ApiTags('calendar-field')
@ApiBearerAuth()
@Controller('calendar')
export class FieldRouteRemindersController {
  constructor(private readonly routeReminders: FieldRouteRemindersService) {}

  @Get('field/route')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MANAGER, UserRole.SUPPORT)
  @ApiOperation({
    summary: 'Rota do dia do técnico com links de mapa (sem rastreamento)',
  })
  getDayRoute(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Query('date') date?: string,
    @Query('technicianId') technicianId?: string,
  ) {
    return this.routeReminders.getDayRoute(tenantId, user, date, technicianId);
  }

  @Get('field/technicians')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MANAGER)
  @ApiOperation({
    summary: 'Técnicos ativos selecionáveis no slatec (gestor; regra no backend)',
  })
  listTechnicians(@TenantId() tenantId: string, @CurrentUser() user: JwtPayload) {
    return this.routeReminders.listFieldTechnicians(tenantId, user);
  }

  @Get('field/reminders/configs')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MANAGER, UserRole.SUPPORT)
  @ApiOperation({ summary: 'Configs de lembrete (gestor: todas; técnico: só a própria)' })
  listConfigs(@TenantId() tenantId: string, @CurrentUser() user: JwtPayload) {
    return this.routeReminders.listReminderConfigs(tenantId, user);
  }

  @Put('field/reminders/configs/:userId')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MANAGER)
  @ApiOperation({ summary: 'Gestor configura o lembrete Telegram do técnico' })
  upsertConfig(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Param('userId') userId: string,
    @Body() dto: UpsertFieldReminderConfigDto,
  ) {
    return this.routeReminders.upsertReminderConfig(tenantId, user, userId, dto);
  }

  @Get('field/reminders/deliveries')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MANAGER, UserRole.SUPPORT)
  @ApiOperation({ summary: 'Entregas de lembrete (técnico: só as próprias)' })
  listDeliveries(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Query('technicianId') technicianId?: string,
  ) {
    return this.routeReminders.listReminderDeliveries(tenantId, user, technicianId);
  }
}
