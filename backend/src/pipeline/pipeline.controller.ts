import { Controller, Get, Post, Body, Param, Res } from '@nestjs/common';
import { IdempotencyKey, unwrapIdempotent } from '../idempotency/idempotency-key.decorator';
import type { Response } from 'express';

import { ApiTags, ApiBearerAuth } from '@nestjs/swagger';
import { UserRole } from '../generated/prisma/client';
import { PipelineService } from './pipeline.service';
import { CreatePipelineDto, CreateStageDto } from './dto/pipeline.dto';
import { CurrentUser, TenantId } from '../common/decorators/tenant.decorator';
import { JwtPayload, Roles } from '../common/constants';
import { resolveActorId } from '../common/audit-fields';

@ApiTags('pipeline')
@ApiBearerAuth()
@Controller('pipelines')
@Roles(UserRole.ADMIN, UserRole.MANAGER, UserRole.SALES, UserRole.VIEWER)
export class PipelineController {
  constructor(private readonly pipelineService: PipelineService) {}

  @Get()
  findAll(@TenantId() tenantId: string) {
    return this.pipelineService.findAll(tenantId);
  }

  @Get('default')
  findDefault(@TenantId() tenantId: string) {
    return this.pipelineService.findDefault(tenantId);
  }

  @Get(':id')
  findOne(@TenantId() tenantId: string, @Param('id') id: string) {
    return this.pipelineService.findOne(tenantId, id);
  }

  @Post()
  @Roles(UserRole.ADMIN, UserRole.MANAGER)
  async create(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload | undefined,
    @Body() dto: CreatePipelineDto,
    @IdempotencyKey() idempotencyKey: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ) {
    return unwrapIdempotent(
      response,
      await this.pipelineService.createIdempotent(tenantId, dto, {
        actorId: resolveActorId(user?.sub),
        idempotencyKey,
      }),
    );
  }

  @Post(':id/stages')
  @Roles(UserRole.ADMIN, UserRole.MANAGER)
  async addStage(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload | undefined,
    @Param('id') id: string,
    @Body() dto: CreateStageDto,
    @IdempotencyKey() idempotencyKey: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ) {
    return unwrapIdempotent(
      response,
      await this.pipelineService.addStageIdempotent(tenantId, id, dto, {
        actorId: resolveActorId(user?.sub),
        idempotencyKey,
      }),
    );
  }
}
