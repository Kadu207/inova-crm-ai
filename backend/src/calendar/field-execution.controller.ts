import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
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
  UploadFieldPhotoDto,
  UploadSignatureDto,
} from './dto/field-execution.dto';
import {
  FieldExecutionService,
  FieldUploadFile,
  MAX_SIGNATURE_BYTES,
} from './field-execution.service';
import { MAX_PHOTO_BYTES } from '../common/photo-validation';
import { IdempotencyKey, unwrapIdempotent } from '../idempotency/idempotency-key.decorator';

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

  @Post('events/:id/field/photos/upload')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.SUPPORT)
  @UseInterceptors(FileInterceptor('photo', { limits: { fileSize: MAX_PHOTO_BYTES } }))
  @ApiOperation({ summary: 'Upload de foto do atendimento (antes/durante/depois)' })
  uploadPhoto(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @UploadedFile() file: FieldUploadFile | undefined,
    @Body() dto: UploadFieldPhotoDto,
  ) {
    return this.field.uploadPhoto(tenantId, user, id, file, dto);
  }

  @Get('events/:id/field/photos/:photoId')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MANAGER, UserRole.SUPPORT)
  @ApiOperation({ summary: 'Foto do atendimento (download autorizado, sem URL pública)' })
  async photo(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @Param('photoId') photoId: string,
    @Res() response: Response,
  ): Promise<void> {
    const { buffer, contentType } = await this.field.getPhoto(tenantId, user, id, photoId);
    response
      .setHeader('Content-Type', contentType)
      .setHeader('Cache-Control', 'private, max-age=300')
      .send(buffer);
  }

  @Post('events/:id/field/signature/upload')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.SUPPORT)
  @UseInterceptors(FileInterceptor('signature', { limits: { fileSize: MAX_SIGNATURE_BYTES } }))
  @ApiOperation({ summary: 'Assinatura desenhada do cliente (PNG) + nome de quem assinou' })
  uploadSignature(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @UploadedFile() file: FieldUploadFile | undefined,
    @Body() dto: UploadSignatureDto,
  ) {
    return this.field.uploadSignature(tenantId, user, id, file, dto);
  }

  @Get('events/:id/field/signature')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MANAGER, UserRole.SUPPORT)
  @ApiOperation({ summary: 'Imagem da assinatura (download autorizado)' })
  async signature(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @Res() response: Response,
  ): Promise<void> {
    const { buffer, contentType } = await this.field.getSignature(tenantId, user, id);
    response
      .setHeader('Content-Type', contentType)
      .setHeader('Cache-Control', 'private, max-age=300')
      .send(buffer);
  }

  @Post('events/:id/field/client-link')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MANAGER)
  @ApiOperation({
    summary: 'Gestor gera link seguro de acompanhamento do cliente (uso único de leitura)',
  })
  async createClientLink(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @Body() dto: CreateClientLinkDto,
    @IdempotencyKey() idempotencyKey: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ) {
    return unwrapIdempotent(
      response,
      await this.field.createClientLinkIdempotent(tenantId, user, id, dto, {
        actorId: user.sub,
        idempotencyKey,
      }),
    );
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
