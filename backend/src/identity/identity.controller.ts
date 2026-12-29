import { Controller, Get, Post, Patch, Body, Param, Res } from '@nestjs/common';
import { IdempotencyKey, unwrapIdempotent } from '../idempotency/idempotency-key.decorator';
import type { Response } from 'express';

import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { UserRole } from '../generated/prisma/client';
import { IdentityService } from './identity.service';
import { CreateUserDto, UpdateUserDto } from './dto/user.dto';
import { CurrentUser, TenantId } from '../common/decorators/tenant.decorator';
import { JwtPayload } from '../common/constants';
import { Roles } from '../common/constants';

@ApiTags('identity')
@ApiBearerAuth()
@Controller('users')
export class IdentityController {
  constructor(private readonly identityService: IdentityService) {}

  @Get()
  @Roles(UserRole.ADMIN, UserRole.MANAGER)
  findAll(@TenantId() tenantId: string) {
    return this.identityService.findAll(tenantId);
  }

  @Get('permissions')
  @Roles(UserRole.ADMIN, UserRole.MANAGER)
  permissions() {
    return this.identityService.permissions();
  }

  @Get(':id')
  @Roles(UserRole.ADMIN, UserRole.MANAGER)
  findOne(@TenantId() tenantId: string, @Param('id') id: string) {
    return this.identityService.findOne(tenantId, id);
  }

  @Post()
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: 'Create user' })
  async create(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Body() dto: CreateUserDto,
    @IdempotencyKey() idempotencyKey: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ) {
    return unwrapIdempotent(
      response,
      await this.identityService.createIdempotent(tenantId, dto, {
        actorId: user.sub,
        idempotencyKey,
      }),
    );
  }

  @Patch(':id')
  @Roles(UserRole.ADMIN)
  update(
    @TenantId() tenantId: string,
    @CurrentUser() actor: JwtPayload,
    @Param('id') id: string,
    @Body() dto: UpdateUserDto,
  ) {
    return this.identityService.update(tenantId, id, dto, actor.sub);
  }
}
