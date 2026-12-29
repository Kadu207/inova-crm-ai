import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Res,
} from '@nestjs/common';
import { IdempotencyKey, unwrapIdempotent } from '../idempotency/idempotency-key.decorator';
import type { Response } from 'express';

import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { UserRole } from '../generated/prisma/client';
import { JwtPayload, Roles } from '../common/constants';
import { CurrentUser, TenantId } from '../common/decorators/tenant.decorator';
import { resolveActorId } from '../common/audit-fields';
import { BlueprintService } from './blueprint.service';
import { CreateBlueprintTransitionDto, UpdateBlueprintTransitionDto } from './dto/blueprint.dto';

@ApiTags('blueprint')
@ApiBearerAuth()
@Controller('pipelines/:pipelineId/blueprint/transitions')
export class BlueprintController {
  constructor(private readonly blueprintService: BlueprintService) {}

  @Get()
  @Roles(UserRole.ADMIN, UserRole.MANAGER)
  @ApiOperation({ summary: 'List blueprint transitions for pipeline' })
  list(@TenantId() tenantId: string, @Param('pipelineId') pipelineId: string) {
    return this.blueprintService.listTransitions(tenantId, pipelineId);
  }

  @Post()
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: 'Create blueprint transition' })
  async create(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload | undefined,
    @Param('pipelineId') pipelineId: string,
    @Body() dto: CreateBlueprintTransitionDto,
    @IdempotencyKey() idempotencyKey: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ) {
    return unwrapIdempotent(
      response,
      await this.blueprintService.createTransitionIdempotent(tenantId, pipelineId, dto, {
        actorId: resolveActorId(user?.sub),
        idempotencyKey,
      }),
    );
  }

  @Patch(':transitionId')
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: 'Update blueprint transition required fields' })
  update(
    @TenantId() tenantId: string,
    @Param('pipelineId') pipelineId: string,
    @Param('transitionId') transitionId: string,
    @Body() dto: UpdateBlueprintTransitionDto,
  ) {
    return this.blueprintService.updateTransition(tenantId, pipelineId, transitionId, dto);
  }

  @Delete(':transitionId')
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Delete blueprint transition' })
  async remove(
    @TenantId() tenantId: string,
    @Param('pipelineId') pipelineId: string,
    @Param('transitionId') transitionId: string,
  ): Promise<void> {
    await this.blueprintService.deleteTransition(tenantId, pipelineId, transitionId);
  }
}
