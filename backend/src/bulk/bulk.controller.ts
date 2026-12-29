import { Body, Controller, Get, Header, Param, Post, Res } from '@nestjs/common';
import { IdempotencyKey, unwrapIdempotent } from '../idempotency/idempotency-key.decorator';
import type { Response } from 'express';

import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { UserRole } from '../generated/prisma/client';
import { CurrentUser, TenantId } from '../common/decorators/tenant.decorator';
import { JwtPayload, Roles } from '../common/constants';
import { resolveActorId } from '../common/audit-fields';
import { BulkService } from './bulk.service';
import { CreateBulkExportDto, CreateBulkImportDto } from './dto/bulk.dto';

@ApiTags('bulk')
@ApiBearerAuth()
@Controller('bulk')
export class BulkController {
  constructor(private readonly bulkService: BulkService) {}

  @Get('jobs')
  @Roles(UserRole.ADMIN, UserRole.MANAGER)
  list(@TenantId() tenantId: string) {
    return this.bulkService.findAll(tenantId);
  }

  @Get('jobs/:id')
  @Roles(UserRole.ADMIN, UserRole.MANAGER)
  get(@TenantId() tenantId: string, @Param('id') id: string) {
    return this.bulkService.findOne(tenantId, id);
  }

  @Get('jobs/:id/download')
  @Roles(UserRole.ADMIN, UserRole.MANAGER)
  @Header('Content-Type', 'text/csv')
  @ApiOperation({ summary: 'Download export CSV' })
  async download(@TenantId() tenantId: string, @Param('id') id: string) {
    return this.bulkService.getExportCsv(tenantId, id);
  }

  @Post('export')
  @Roles(UserRole.ADMIN, UserRole.MANAGER)
  async export(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload | undefined,
    @Body() dto: CreateBulkExportDto,
    @IdempotencyKey() idempotencyKey: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ) {
    return unwrapIdempotent(
      response,
      await this.bulkService.startExportIdempotent(tenantId, dto, resolveActorId(user?.sub), {
        actorId: resolveActorId(user?.sub),
        idempotencyKey,
      }),
    );
  }

  @Post('import')
  @Roles(UserRole.ADMIN, UserRole.MANAGER)
  async import(
    @TenantId() tenantId: string,
    @CurrentUser() user: JwtPayload | undefined,
    @Body() dto: CreateBulkImportDto,
    @IdempotencyKey() idempotencyKey: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ) {
    return unwrapIdempotent(
      response,
      await this.bulkService.startImportIdempotent(tenantId, dto, resolveActorId(user?.sub), {
        actorId: resolveActorId(user?.sub),
        idempotencyKey,
      }),
    );
  }
}
