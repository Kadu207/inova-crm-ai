import { Body, Controller, Get, Param, Post, Put, Query, Res } from '@nestjs/common';
import { IdempotencyKey, unwrapIdempotent } from '../idempotency/idempotency-key.decorator';
import type { Response } from 'express';

import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { SlaMilestone, SlaPauseReason, SlaPriority, UserRole } from '../generated/prisma/client';
import { JwtPayload, Roles } from '../common/constants';
import { CurrentUser, TenantId } from '../common/decorators/tenant.decorator';
import { OpenSlaTicketDto, SlaService, UpdateSlaPolicyDto } from './sla.service';

/**
 * Spec 040 — rotas de SLA com protocolo.
 * @Roles é a primeira barreira; a regra fina (técnico só o próprio,
 * comercial só o que abriu, política só gestor, papel vindo do banco)
 * é do serviço. Frontend só apresenta o que a API calcula.
 */
@ApiTags('sla')
@ApiBearerAuth()
@Controller('sla')
export class SlaController {
  constructor(private readonly sla: SlaService) {}

  @Get('policies')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MANAGER, UserRole.SALES, UserRole.VIEWER)
  @ApiOperation({
    summary: 'Políticas de SLA vigentes (avulso/contrato × prioridade)',
  })
  listPolicies(@TenantId() tenantId: string, @CurrentUser() user: JwtPayload) {
    return this.sla.listPolicies(tenantId, user);
  }

  @Put('policies')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MANAGER)
  @ApiOperation({
    summary: 'Alterar prazo de uma política (só gestor; vale p/ aberturas novas)',
  })
  updatePolicy(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Body() dto: UpdateSlaPolicyDto,
  ) {
    return this.sla.updatePolicy(tenantId, user, dto);
  }

  @Post('tickets')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MANAGER, UserRole.SALES)
  @ApiOperation({
    summary: 'Abrir atendimento (protocolo INV-AAAAMMDD-NNNN gerado no backend)',
  })
  async openTicket(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Body() dto: OpenSlaTicketDto,
    @IdempotencyKey() idempotencyKey: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ) {
    return unwrapIdempotent(
      response,
      await this.sla.openTicketIdempotent(tenantId, user, dto, new Date(), {
        actorId: user.sub,
        idempotencyKey,
      }),
    );
  }

  @Get('panel')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MANAGER, UserRole.VIEWER)
  @ApiOperation({
    summary: 'Painel de prazos do gestor (vencidos/em risco/atenção/em dia)',
  })
  panel(@TenantId() tenantId: string, @CurrentUser() user: JwtPayload) {
    return this.sla.panel(tenantId, user);
  }

  @Get('my')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MANAGER)
  @ApiOperation({
    summary: 'Meus prazos (técnico: só os próprios atendimentos)',
  })
  myTickets(@TenantId() tenantId: string, @CurrentUser() user: JwtPayload) {
    return this.sla.myTickets(tenantId, user);
  }

  @Get('reports/monthly')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MANAGER, UserRole.VIEWER)
  @ApiOperation({
    summary: 'Relatório mensal por cliente com contrato (?month=AAAA-MM)',
  })
  monthlyReport(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Query('month') month: string,
    @Query('companyId') companyId?: string,
  ) {
    return this.sla.monthlyReport(tenantId, user, month, companyId);
  }

  @Post('alerts/check')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MANAGER)
  @ApiOperation({
    summary: 'Verificar alertas 50%/80%/vencimento agora (cron roda a cada 10 min)',
  })
  checkAlerts(@TenantId() tenantId: string, @CurrentUser() user: JwtPayload) {
    return this.sla.checkAlertsForUser(tenantId, user);
  }

  @Get('tickets/by-protocol/:protocol')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MANAGER, UserRole.SALES, UserRole.VIEWER)
  @ApiOperation({ summary: 'Buscar atendimento pelo protocolo' })
  getByProtocol(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Param('protocol') protocol: string,
  ) {
    return this.sla.getByProtocol(tenantId, user, protocol);
  }

  @Get('tickets/:id')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MANAGER, UserRole.SALES, UserRole.VIEWER)
  @ApiOperation({
    summary: 'Detalhe do atendimento com marcos, pausas e auditoria',
  })
  getTicket(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
  ) {
    return this.sla.getTicket(tenantId, user, id);
  }

  @Post('tickets/:id/first-response')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MANAGER)
  @ApiOperation({ summary: 'Registrar primeira resposta' })
  firstResponse(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
  ) {
    return this.sla.recordMilestone(tenantId, user, id, SlaMilestone.FIRST_RESPONSE);
  }

  @Post('tickets/:id/diagnosis')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MANAGER)
  @ApiOperation({ summary: 'Registrar diagnóstico' })
  diagnosis(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
  ) {
    return this.sla.recordMilestone(tenantId, user, id, SlaMilestone.DIAGNOSIS);
  }

  @Post('tickets/:id/resolve')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MANAGER)
  @ApiOperation({ summary: 'Registrar resolução e encerrar' })
  resolve(@TenantId() tenantId: string, @CurrentUser() user: JwtPayload, @Param('id') id: string) {
    return this.sla.recordMilestone(tenantId, user, id, SlaMilestone.RESOLUTION);
  }

  @Post('tickets/:id/pause')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MANAGER)
  @ApiOperation({
    summary: 'Pausar relógio (aguardando cliente/peça/aprovação)',
  })
  pause(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @Body() dto: { reason?: SlaPauseReason; note?: string },
  ) {
    return this.sla.pause(tenantId, user, id, dto);
  }

  @Post('tickets/:id/resume')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MANAGER)
  @ApiOperation({ summary: 'Retomar relógio pausado' })
  resume(@TenantId() tenantId: string, @CurrentUser() user: JwtPayload, @Param('id') id: string) {
    return this.sla.resume(tenantId, user, id);
  }

  @Post('tickets/:id/priority')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MANAGER)
  @ApiOperation({
    summary: 'Trocar prioridade com motivo (recalcula snapshot)',
  })
  changePriority(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @Body() dto: { priority?: SlaPriority; reason?: string },
  ) {
    return this.sla.changePriority(tenantId, user, id, dto);
  }

  @Post('tickets/:id/assign')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MANAGER)
  @ApiOperation({ summary: 'Atribuir técnico (só gestor)' })
  assign(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @Body() dto: { assignedToId?: string | null },
  ) {
    return this.sla.assign(tenantId, user, id, dto);
  }

  @Post('tickets/:id/cancel')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MANAGER)
  @ApiOperation({
    summary: 'Cancelar atendimento com motivo (protocolo nunca reutilizado)',
  })
  cancel(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @Body() dto: { reason?: string },
  ) {
    return this.sla.cancel(tenantId, user, id, dto);
  }
}
