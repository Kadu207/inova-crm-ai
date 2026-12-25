import { BadRequestException, Controller, Get, Query } from '@nestjs/common';
import { ApiTags, ApiBearerAuth } from '@nestjs/swagger';
import { AuditAction, UserRole } from '../generated/prisma/client';
import { AuditService, AuditSource } from './audit.service';
import { TenantId } from '../common/decorators/tenant.decorator';
import { Roles } from '../common/constants';

/**
 * Spec 051 — Auditoria completa (CRM + slatec).
 * Regra no backend: só ADMIN/MANAGER do tenant (SUPER_ADMIN segue o bypass
 * de plataforma do RolesGuard). SALES/SUPPORT/VIEWER recebem 403 direto.
 */
@ApiTags('audit')
@ApiBearerAuth()
@Controller('audit')
@Roles(UserRole.ADMIN, UserRole.MANAGER)
export class AuditController {
  constructor(private readonly auditService: AuditService) {}

  @Get()
  list(
    @TenantId() tenantId: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
    @Query('action') action?: string,
    @Query('entityType') entityType?: string,
    @Query('userId') userId?: string,
    @Query('source') source?: string,
    @Query('search') search?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    return this.auditService.list(tenantId, {
      page: parsePositiveInt(page, 'page'),
      pageSize: parsePositiveInt(pageSize, 'pageSize'),
      action: parseAction(action),
      entityType: entityType?.trim() || undefined,
      userId: userId?.trim() || undefined,
      source: parseSource(source),
      search: search?.trim() || undefined,
      from: parseDate(from, 'from'),
      to: parseDate(to, 'to'),
    });
  }

  @Get('summary')
  summary(@TenantId() tenantId: string) {
    return this.auditService.summary(tenantId);
  }
}

function parsePositiveInt(value: string | undefined, field: string): number | undefined {
  if (value === undefined || value === '') return undefined;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new BadRequestException(`${field} inválido`);
  }
  return parsed;
}

function parseAction(value: string | undefined): AuditAction | undefined {
  if (!value) return undefined;
  const upper = value.trim().toUpperCase();
  if (!(Object.values(AuditAction) as string[]).includes(upper)) {
    throw new BadRequestException('action inválida');
  }
  return upper as AuditAction;
}

function parseSource(value: string | undefined): AuditSource | undefined {
  if (!value) return undefined;
  const lower = value.trim().toLowerCase();
  if (lower !== 'crm' && lower !== 'slatec') {
    throw new BadRequestException('source inválida (crm ou slatec)');
  }
  return lower;
}

function parseDate(value: string | undefined, field: string): Date | undefined {
  if (!value) return undefined;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw new BadRequestException(`${field} inválido`);
  }
  return parsed;
}
