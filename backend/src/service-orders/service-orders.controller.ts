import {
  Body,
  Controller,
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
import { IdempotencyKey, unwrapIdempotent } from '../idempotency/idempotency-key.decorator';

const COMMERCIAL = [UserRole.ADMIN, UserRole.MANAGER, UserRole.SALES] as const;

@ApiTags('service-orders')
@ApiBearerAuth()
@Controller('service-orders')
@Roles(UserRole.ADMIN, UserRole.MANAGER, UserRole.SALES, UserRole.SUPPORT, UserRole.VIEWER)
export class ServiceOrdersController {
  constructor(private readonly serviceOrdersService: ServiceOrdersService) {}

  @Get()
  findAll(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Query('status') status?: ServiceOrderStatus,
    @Query('assignedToId') assignedToId?: string,
  ) {
    return this.serviceOrdersService.findAll(tenantId, user, {
      status,
      assignedToId,
    });
  }

  /** Técnicos que podem receber OS (seletor da tela; sem dados sensíveis). */
  @Get('technicians')
  @Roles(...COMMERCIAL)
  technicians(@TenantId() tenantId: string, @CurrentUser() user: JwtPayload) {
    return this.serviceOrdersService.listTechnicians(tenantId, user);
  }

  @Get(':id')
  findOne(@TenantId() tenantId: string, @CurrentUser() user: JwtPayload, @Param('id') id: string) {
    return this.serviceOrdersService.findOne(tenantId, user, id);
  }

  /** PDF do cliente gerado dos dados (layout v2, sem custo/margem). Spec 050: VIEWER não baixa PDF. */
  @Get(':id/pdf')
  @Roles(UserRole.ADMIN, UserRole.MANAGER, UserRole.SALES, UserRole.SUPPORT)
  async pdf(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @Res() response: Response,
  ): Promise<void> {
    const { buffer, filename } = await this.serviceOrdersService.getPdf(tenantId, user, id);
    response
      .setHeader('Content-Type', 'application/pdf')
      .setHeader('Content-Disposition', `attachment; filename="${filename}"`)
      .send(buffer);
  }

  /** Upload de foto antes/depois (técnico responsável, gestor ou diretor). */
  @Post(':id/photos')
  @Roles(UserRole.ADMIN, UserRole.MANAGER, UserRole.SUPPORT)
  @UseInterceptors(FileInterceptor('photo', { limits: { fileSize: 8 * 1024 * 1024 } }))
  uploadPhoto(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @UploadedFile() file?: { buffer: Buffer; mimetype: string; size: number },
    @IdempotencyKey() idempotencyKey?: string,
  ) {
    return this.serviceOrdersService.uploadPhoto(tenantId, user, id, file, {
      actorId: user.sub,
      idempotencyKey,
    });
  }

  /** Foto da OS: exige login e visibilidade da OS (técnico só a dele). Spec 050: VIEWER não lê foto. */
  @Get(':id/photos/:filename')
  @Roles(UserRole.ADMIN, UserRole.MANAGER, UserRole.SALES, UserRole.SUPPORT)
  async photo(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @Param('filename') filename: string,
    @Res() response: Response,
  ): Promise<void> {
    const { buffer, contentType } = await this.serviceOrdersService.getPhoto(
      tenantId,
      user,
      id,
      filename,
    );
    response
      .setHeader('Content-Type', contentType)
      .setHeader('Cache-Control', 'private, max-age=300')
      .send(buffer);
  }

  @Post()
  @Roles(...COMMERCIAL)
  async create(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Body() dto: CreateServiceOrderDto,
    @IdempotencyKey() idempotencyKey: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ) {
    return unwrapIdempotent(
      response,
      await this.serviceOrdersService.createIdempotent(tenantId, user, dto, idempotencyKey),
    );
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
  async addEntry(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @Body() dto: CreateServiceOrderEntryDto,
    @IdempotencyKey() idempotencyKey: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ) {
    return unwrapIdempotent(
      response,
      await this.serviceOrdersService.addEntryIdempotent(tenantId, user, id, dto, {
        actorId: user.sub,
        idempotencyKey,
      }),
    );
  }

  @Post(':id/send-acceptance')
  @Roles(...COMMERCIAL)
  async sendAcceptance(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @IdempotencyKey() idempotencyKey: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ) {
    return unwrapIdempotent(
      response,
      await this.serviceOrdersService.sendAcceptanceIdempotent(tenantId, user, id, {
        actorId: user.sub,
        idempotencyKey,
      }),
    );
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
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post(':tenantSlug/pdf')
  async pdf(
    @Param('tenantSlug') tenantSlug: string,
    @Body() dto: PublicServiceOrderTokenDto,
    @Res() response: Response,
  ): Promise<void> {
    const { buffer, filename } = await this.serviceOrdersService.publicPdf(tenantSlug, dto.token);
    response
      .setHeader('Content-Type', 'application/pdf')
      .setHeader('Content-Disposition', `attachment; filename="${filename}"`)
      .send(buffer);
  }

  @Public()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post(':tenantSlug/accept')
  accept(@Param('tenantSlug') tenantSlug: string, @Body() dto: PublicServiceOrderAcceptDto) {
    return this.serviceOrdersService.publicAccept(tenantSlug, dto);
  }
}
