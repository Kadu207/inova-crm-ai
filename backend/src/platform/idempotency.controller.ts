import { Body, Controller, ForbiddenException, HttpCode, Post, Req } from '@nestjs/common';
import { IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';
import { JwtPayload, PlatformApi } from '../common/constants';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';

class ClaimDto {
  /**
   * Legado (pré-fatia-0): aceito só para rollout sem quebra, NUNCA usado
   * como fonte do tenant. Se divergir do tenant da credencial, 403.
   */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  tenantId?: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(256)
  idempotencyKey!: string;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  eventType?: string;
}

class ReleaseDto {
  @IsOptional()
  @IsString()
  @MaxLength(64)
  tenantId?: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(256)
  idempotencyKey!: string;

  /** Fencing: token devolvido pelo claim; só o dono libera. */
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  ownerToken!: string;
}

interface PlatformRequest {
  tenantId?: string;
  user?: JwtPayload;
}

/**
 * Spec 031/061 fatia 0 — workers claim/release event idempotency via
 * API_TOKEN (PlatformApi). O tenant vem do contexto da credencial
 * (x-tenant-id resolvido pelo TenantMiddleware e amarrado ao principal
 * pelo JwtAuthGuard), nunca do corpo da requisição.
 */
@Controller('platform/idempotency')
export class IdempotencyController {
  constructor(
    private readonly redis: RedisService,
    private readonly prisma: PrismaService,
  ) {}

  @Post('claim')
  @PlatformApi()
  @HttpCode(200)
  async claim(@Req() req: PlatformRequest, @Body() body: ClaimDto) {
    const tenantId = await this.tenantFromCredential(req, body.tenantId);
    const result = await this.redis.claimIdempotency(tenantId, body.idempotencyKey);
    return {
      status: result.status,
      duplicate: result.status === 'duplicate',
      eventType: body.eventType ?? null,
      ...(result.ownerToken ? { ownerToken: result.ownerToken } : {}),
    };
  }

  @Post('release')
  @PlatformApi()
  @HttpCode(200)
  async release(@Req() req: PlatformRequest, @Body() body: ReleaseDto) {
    const tenantId = await this.tenantFromCredential(req, body.tenantId);
    const result = await this.redis.releaseIdempotency(
      tenantId,
      body.idempotencyKey,
      body.ownerToken,
    );
    if (result === 'not-owner') {
      throw new ForbiddenException('Idempotency claim belongs to another owner');
    }
    return { status: result };
  }

  /**
   * Tenant da credencial, com prova no banco: namespace de tenant
   * inexistente não pode ser envenenado, e corpo divergente é negado
   * em vez de silenciosamente ignorado.
   */
  private async tenantFromCredential(req: PlatformRequest, bodyTenantId?: string): Promise<string> {
    const tenantId = req.user?.tenantId ?? req.tenantId;
    if (!tenantId) {
      throw new ForbiddenException('tenant context required for platform idempotency');
    }
    if (bodyTenantId && bodyTenantId !== tenantId) {
      throw new ForbiddenException('tenantId in body does not match credential tenant');
    }
    const tenant = await this.prisma.tenant.findFirst({
      where: { id: tenantId },
      select: { id: true },
    });
    if (!tenant) {
      throw new ForbiddenException('credential tenant not found');
    }
    return tenant.id;
  }
}
