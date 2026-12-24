import { Body, Controller, Delete, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { UserRole } from '../generated/prisma/client';
import { JwtPayload, Public, Roles } from '../common/constants';
import { CurrentUser, TenantId } from '../common/decorators/tenant.decorator';
import {
  AddFieldPhotoDto,
  CreateClientLinkDto,
  DefineChecklistDto,
  FieldTransitionDto,
  MarkChecklistItemDto,
  SetSignatureDto,
} from './dto/field-execution.dto';
import { FieldExecutionService } from './field-execution.service';

/**
 * Spec 038 etapa 1 — rotas de campo do app do técnico.
 * @Roles é a primeira barreira; a regra fina (técnico só o próprio
 * atendimento, gestor não executa, papel vindo do banco) é do serviço.
 * Matriz: acesso ADMIN/MANAGER/SUPPORT (+SUPER_ADMIN); gestão
 * (checklist/link) ADMIN/MANAGER; execução em campo ADMIN/SUPPORT.
 */
@ApiTags('calendar-field')
@ApiBearerAuth()
@Controller('calendar')
export class FieldExecutionController {
  constructor(private readonly field: FieldExecutionService) {}

  @Get('field/appointments')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MANAGER, UserRole.SUPPORT)
  @ApiOperation({ summary: 'Agenda de campo (técnico: só os próprios atendimentos)' })
  list(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    return this.field.listFieldAppointments(tenantId, user, from, to);
  }

  @Get('events/:id/field')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MANAGER, UserRole.SUPPORT, UserRole.VIEWER)
  @ApiOperation({ summary: 'Execução em campo do atendimento (checklist, fotos, assinatura)' })
  get(@TenantId() tenantId: string, @CurrentUser() user: JwtPayload, @Param('id') id: string) {
    return this.field.getExecution(tenantId, user, id);
  }

  @Post('events/:id/field/transition')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.SUPPORT)
  @ApiOperation({
    summary: 'Transição de campo: a caminho, em atendimento, concluído, não realizado',
  })
  transition(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @Body() dto: FieldTransitionDto,
  ) {
    return this.field.transition(tenantId, user, id, dto);
  }

  @Post('events/:id/field/checklist')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MANAGER)
  @ApiOperation({ summary: 'Gestor define os itens de checklist do atendimento' })
  defineChecklist(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @Body() dto: DefineChecklistDto,
  ) {
    return this.field.defineChecklist(tenantId, user, id, dto);
  }

  @Patch('events/:id/field/checklist/:itemId')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.SUPPORT)
  @ApiOperation({ summary: 'Técnico marca/desmarca item do checklist' })
  markChecklistItem(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @Param('itemId') itemId: string,
    @Body() dto: MarkChecklistItemDto,
  ) {
    return this.field.markChecklistItem(tenantId, user, id, itemId, dto);
  }

  @Post('events/:id/field/photos')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.SUPPORT)
  @ApiOperation({ summary: 'Registra foto do atendimento (chave do storage do CRM)' })
  addPhoto(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @Body() dto: AddFieldPhotoDto,
  ) {
    return this.field.addPhoto(tenantId, user, id, dto);
  }

  @Post('events/:id/field/signature')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.SUPPORT)
  @ApiOperation({ summary: 'Registra assinatura do cliente ou justificativa de ausência' })
  setSignature(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @Body() dto: SetSignatureDto,
  ) {
    return this.field.setSignature(tenantId, user, id, dto);
  }

  @Post('events/:id/field/client-link')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MANAGER)
  @ApiOperation({
    summary: 'Gestor gera link seguro de acompanhamento do cliente (uso único de leitura)',
  })
  createClientLink(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @Body() dto: CreateClientLinkDto,
  ) {
    return this.field.createClientLink(tenantId, user, id, dto);
  }

  @Delete('events/:id/field/client-link')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MANAGER)
  @ApiOperation({ summary: 'Gestor revoga os links do cliente deste atendimento' })
  revokeClientLinks(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
  ) {
    return this.field.revokeClientLinks(tenantId, user, id);
  }

  @Public()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Get('public/field/:token')
  @ApiOperation({ summary: 'Acompanhamento do cliente pelo link seguro (sem login)' })
  publicClientView(@Param('token') token: string) {
    return this.field.publicClientView(token);
  }
}
