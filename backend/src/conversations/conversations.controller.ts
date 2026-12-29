import { Controller, Get, Post, Patch, Body, Param, Query, Res } from '@nestjs/common';
import { IdempotencyKey, unwrapIdempotent } from '../idempotency/idempotency-key.decorator';
import type { Response } from 'express';

import { ApiTags, ApiBearerAuth, ApiOperation, ApiQuery } from '@nestjs/swagger';
import { UserRole } from '../generated/prisma/client';
import { ConversationsService } from './conversations.service';
import {
  CreateConversationDto,
  SyncConversationDto,
  UpdateConversationDto,
} from './dto/conversation.dto';
import { CurrentUser, TenantId } from '../common/decorators/tenant.decorator';
import { JwtPayload, Roles } from '../common/constants';
import { resolveActorId } from '../common/audit-fields';

@ApiTags('conversations')
@ApiBearerAuth()
@Controller('conversations')
@Roles(UserRole.ADMIN, UserRole.MANAGER, UserRole.SALES, UserRole.VIEWER)
export class ConversationsController {
  constructor(private readonly conversationsService: ConversationsService) {}

  @Get()
  @ApiQuery({
    name: 'channel',
    required: false,
    description: 'whatsapp | telegram | instagram | web | groups | all',
  })
  findAll(@TenantId() tenantId: string, @Query('channel') channel?: string) {
    return this.conversationsService.findAll(tenantId, channel);
  }

  @Get('sync-health')
  @ApiOperation({ summary: 'Message lag by channel (Spec 035)' })
  syncHealth(@TenantId() tenantId: string) {
    return this.conversationsService.syncHealth(tenantId);
  }

  @Post('backfill')
  @Roles(UserRole.ADMIN, UserRole.MANAGER)
  @ApiOperation({ summary: 'Idempotent message backfill from Chatwoot export' })
  backfill(
    @TenantId() tenantId: string,
    @Body() body: { messages: Parameters<ConversationsService['backfill']>[1] },
  ) {
    return this.conversationsService.backfill(tenantId, body.messages ?? []);
  }

  @Post('sync')
  @Roles(UserRole.ADMIN, UserRole.MANAGER, UserRole.SALES)
  @ApiOperation({ summary: 'Sync conversation from n8n/Chatwoot' })
  sync(@TenantId() tenantId: string, @Body() dto: SyncConversationDto) {
    return this.conversationsService.syncFromChatwoot(tenantId, dto);
  }

  @Get(':id')
  findOne(@TenantId() tenantId: string, @Param('id') id: string) {
    return this.conversationsService.findOne(tenantId, id);
  }

  @Post()
  @Roles(UserRole.ADMIN, UserRole.MANAGER, UserRole.SALES)
  async create(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload | undefined,
    @Body() dto: CreateConversationDto,
    @IdempotencyKey() idempotencyKey: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ) {
    return unwrapIdempotent(
      response,
      await this.conversationsService.createIdempotent(tenantId, dto, {
        actorId: resolveActorId(user?.sub),
        idempotencyKey,
      }),
    );
  }

  @Patch(':id')
  @Roles(UserRole.ADMIN, UserRole.MANAGER, UserRole.SALES)
  update(
    @TenantId() tenantId: string,
    @Param('id') id: string,
    @Body() dto: UpdateConversationDto,
  ) {
    return this.conversationsService.update(tenantId, id, dto);
  }
}
