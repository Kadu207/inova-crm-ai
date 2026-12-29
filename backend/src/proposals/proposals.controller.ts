import { Body, Controller, Get, Param, Patch, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { ProposalStatus, UserRole } from '../generated/prisma/client';
import { Public, Roles } from '../common/constants';
import { CurrentUser, TenantId } from '../common/decorators/tenant.decorator';
import { JwtPayload } from '../common/constants';
import {
  ConvertProposalDto,
  CreateProposalDto,
  ProposalApprovalDto,
  PublicProposalAcceptDto,
  PublicProposalRejectDto,
  PublicProposalTokenDto,
  UpdateProposalDto,
} from './dto/proposal.dto';
import { ProposalsService } from './proposals.service';
import { IdempotencyKey, unwrapIdempotent } from '../idempotency/idempotency-key.decorator';

const COMMERCIAL = [UserRole.ADMIN, UserRole.MANAGER, UserRole.SALES] as const;

@ApiTags('proposals')
@ApiBearerAuth()
@Controller('proposals')
@Roles(UserRole.ADMIN, UserRole.MANAGER, UserRole.SALES, UserRole.VIEWER)
export class ProposalsController {
  constructor(private readonly proposalsService: ProposalsService) {}

  @Get()
  findAll(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Query('status') status?: ProposalStatus,
  ) {
    return this.proposalsService.findAll(tenantId, user, status);
  }

  @Get(':id')
  findOne(@TenantId() tenantId: string, @CurrentUser() user: JwtPayload, @Param('id') id: string) {
    return this.proposalsService.findOne(tenantId, user, id);
  }

  /** PDF do cliente gerado dos dados (layout v2, sem custo/margem). */
  @Get(':id/pdf')
  async pdf(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @Res() response: Response,
  ): Promise<void> {
    const { buffer, filename } = await this.proposalsService.getPdf(tenantId, user, id);
    response
      .setHeader('Content-Type', 'application/pdf')
      .setHeader('Content-Disposition', `attachment; filename="${filename}"`)
      .send(buffer);
  }

  @Post()
  @Roles(...COMMERCIAL)
  async create(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Body() dto: CreateProposalDto,
    @IdempotencyKey() idempotencyKey: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ) {
    return unwrapIdempotent(
      response,
      await this.proposalsService.createIdempotent(tenantId, user, dto, {
        actorId: user.sub,
        idempotencyKey,
      }),
    );
  }

  @Patch(':id')
  @Roles(...COMMERCIAL)
  update(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @Body() dto: UpdateProposalDto,
  ) {
    return this.proposalsService.update(tenantId, user, id, dto);
  }

  @Post(':id/submit-approval')
  @Roles(...COMMERCIAL)
  submitForApproval(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
  ) {
    return this.proposalsService.submitForApproval(tenantId, user, id);
  }

  /** Aprovação do diretor (proposta, desconto e margem). */
  @Post(':id/approve')
  @Roles(UserRole.ADMIN)
  approve(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @Body() dto: ProposalApprovalDto,
  ) {
    return this.proposalsService.approve(tenantId, user, id, dto);
  }

  @Post(':id/return')
  @Roles(UserRole.ADMIN)
  returnToDraft(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @Body() dto: ProposalApprovalDto,
  ) {
    return this.proposalsService.returnToDraft(tenantId, user, id, dto);
  }

  @Post(':id/send')
  @Roles(...COMMERCIAL)
  async send(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @IdempotencyKey() idempotencyKey: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ) {
    return unwrapIdempotent(
      response,
      await this.proposalsService.sendIdempotent(tenantId, user, id, {
        actorId: user.sub,
        idempotencyKey,
      }),
    );
  }

  @Post(':id/convert-to-service-order')
  @Roles(...COMMERCIAL)
  convertToServiceOrder(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @Body() dto: ConvertProposalDto,
  ) {
    return this.proposalsService.convertToServiceOrder(tenantId, user, id, dto);
  }
}

/** Aceite do cliente por link: token no corpo, slug resolve o tenant (RLS). */
@ApiTags('public-proposals')
@Controller('public/proposals')
export class PublicProposalsController {
  constructor(private readonly proposalsService: ProposalsService) {}

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post(':tenantSlug/view')
  view(@Param('tenantSlug') tenantSlug: string, @Body() dto: PublicProposalTokenDto) {
    return this.proposalsService.publicView(tenantSlug, dto.token);
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post(':tenantSlug/pdf')
  async pdf(
    @Param('tenantSlug') tenantSlug: string,
    @Body() dto: PublicProposalTokenDto,
    @Res() response: Response,
  ): Promise<void> {
    const { buffer, filename } = await this.proposalsService.publicPdf(tenantSlug, dto.token);
    response
      .setHeader('Content-Type', 'application/pdf')
      .setHeader('Content-Disposition', `attachment; filename="${filename}"`)
      .send(buffer);
  }

  @Public()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post(':tenantSlug/accept')
  accept(@Param('tenantSlug') tenantSlug: string, @Body() dto: PublicProposalAcceptDto) {
    return this.proposalsService.publicAccept(tenantSlug, dto);
  }

  @Public()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post(':tenantSlug/reject')
  reject(@Param('tenantSlug') tenantSlug: string, @Body() dto: PublicProposalRejectDto) {
    return this.proposalsService.publicReject(tenantSlug, dto);
  }
}
