import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { AuditAction, Prisma, Tenant, User, UserRole } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  AuthProfileDto,
  AuthResponseDto,
  ChangePasswordDto,
  LoginDto,
  RefreshDto,
  RegisterDto,
} from './dto/auth.dto';
import { JwtPayload } from '../common/constants';

const MAX_FAILED_LOGINS = 5;
const LOCKOUT_MS = 15 * 60_000;
// Valid bcrypt hash used only to keep timing similar when the user is absent/inactive.
const DUMMY_HASH = '$2b$12$C6UzMDM.H6dfI/f/IKcEeO7ZBQ5Q5Q5Q5Q5Q5Q5Q5Q5Q5Q5Q5Q5Q5Q';

type SessionUser = Pick<User, 'id' | 'email' | 'name' | 'role' | 'tokenVersion'>;
type SessionTenant = Pick<Tenant, 'id' | 'slug' | 'name'>;

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
  ) {}

  async register(dto: RegisterDto): Promise<AuthResponseDto> {
    if (process.env.NODE_ENV === 'production' && process.env.ALLOW_PUBLIC_REGISTER !== 'true') {
      throw new ForbiddenException('Public registration is disabled');
    }
    const tenantSlug = dto.tenantSlug.trim().toLowerCase();
    const email = dto.email.trim().toLowerCase();
    const existing = await this.prisma.tenant.findUnique({
      where: { slug: tenantSlug },
    });
    if (existing) throw new ConflictException('Tenant slug already exists');
    const passwordHash = await bcrypt.hash(dto.password, 12);
    const tenant = await this.prisma.tenant.create({
      data: { slug: tenantSlug, name: dto.tenantName },
    });
    return this.prisma.withTenant(tenant.id, async (tx) => {
      const user = await tx.user.create({
        data: {
          tenantId: tenant.id,
          email,
          name: dto.name,
          passwordHash,
          role: UserRole.ADMIN,
        },
      });
      return this.issueSession(tx, user, tenant);
    });
  }

  async login(dto: LoginDto): Promise<AuthResponseDto> {
    const tenantSlug = dto.tenantSlug.trim().toLowerCase();
    const email = dto.email.trim().toLowerCase();
    const tenant = await this.prisma.tenant.findUnique({
      where: { slug: tenantSlug },
    });
    if (!tenant || tenant.status === 'SUSPENDED' || tenant.status === 'CANCELLED') {
      await bcrypt.compare(dto.password, DUMMY_HASH).catch(() => false);
      throw new UnauthorizedException('Invalid credentials');
    }
    return this.prisma.withTenant(tenant.id, async (tx) => {
      const user = await tx.user.findUnique({
        where: { tenantId_email: { tenantId: tenant.id, email } },
      });
      const locked = !!user?.lockedUntil && user.lockedUntil.getTime() > Date.now();
      const valid = await bcrypt
        .compare(dto.password, user?.passwordHash ?? DUMMY_HASH)
        .catch(() => false);
      if (!user || !user.isActive || locked || !valid) {
        let result = 'failed';
        if (user && user.isActive && !locked && !valid) {
          const attempts = user.failedLoginAttempts + 1;
          if (attempts >= MAX_FAILED_LOGINS) result = 'locked';
          await tx.user.update({
            where: { id: user.id },
            data: {
              failedLoginAttempts: attempts,
              lockedUntil: attempts >= MAX_FAILED_LOGINS ? new Date(Date.now() + LOCKOUT_MS) : null,
            },
          });
        } else if (locked) {
          result = 'locked';
        }
        // Spec 041: auditoria de login (sem senha) para monitoramento.
        await tx.auditLog.create({
          data: {
            tenantId: tenant.id,
            userId: user?.id,
            action: AuditAction.LOGIN,
            entityType: 'auth',
            entityId: user?.id,
            metadata: { result, email },
          },
        });
        throw new UnauthorizedException('Invalid credentials');
      }
      if (user.failedLoginAttempts !== 0 || user.lockedUntil) {
        await tx.user.update({
          where: { id: user.id },
          data: { failedLoginAttempts: 0, lockedUntil: null },
        });
      }
      await tx.auditLog.create({
        data: {
          tenantId: tenant.id,
          userId: user.id,
          action: AuditAction.LOGIN,
          entityType: 'auth',
          entityId: user.id,
          metadata: { result: 'success', email },
        },
      });
      return this.issueSession(tx, user, tenant);
    });
  }

  async refresh(dto: RefreshDto): Promise<AuthResponseDto> {
    const tenant = await this.prisma.tenant.findUnique({
      where: { slug: dto.tenantSlug.trim().toLowerCase() },
    });
    if (!tenant || tenant.status === 'SUSPENDED' || tenant.status === 'CANCELLED') {
      throw new UnauthorizedException('Invalid refresh token');
    }
    const tokenHash = this.hashRefreshToken(dto.refreshToken);
    return this.prisma.withTenant(tenant.id, async (tx) => {
      const stored = await tx.refreshToken.findUnique({
        where: { tokenHash },
        include: { user: true },
      });
      if (!stored || stored.tenantId !== tenant.id) {
        throw new UnauthorizedException('Invalid refresh token');
      }
      if (stored.revokedAt) {
        // Spec 061 fatia 3b: corrida de refresh (duas abas/retry de rede)
        // com o mesmo token — o vencedor rotacionou há instantes
        // (lastUsedAt da rotação). O perdedor recebe 401 SEM revogar a
        // sessão nova nem bumpar tokenVersion; nenhum token novo é
        // emitido a partir do token velho. Reuso fora da janela curta
        // continua matando todas as sessões (detecção de roubo).
        const graceMs = Math.min(
          300_000,
          Math.max(0, Number(process.env.REFRESH_REUSE_GRACE_MS ?? 60_000) || 0),
        );
        const rotatedAt = stored.lastUsedAt?.getTime() ?? 0;
        if (graceMs > 0 && rotatedAt > 0 && Date.now() - rotatedAt <= graceMs) {
          throw new UnauthorizedException('Invalid refresh token');
        }
        // Reuse of a rotated/revoked token: kill every session for this user.
        await tx.refreshToken.updateMany({
          where: {
            tenantId: tenant.id,
            userId: stored.userId,
            revokedAt: null,
          },
          data: { revokedAt: new Date() },
        });
        await tx.user.update({
          where: { id: stored.userId },
          data: { tokenVersion: { increment: 1 } },
        });
        throw new UnauthorizedException('Invalid refresh token');
      }
      if (stored.expiresAt.getTime() <= Date.now() || !stored.user.isActive) {
        throw new UnauthorizedException('Invalid refresh token');
      }
      const rotated = await tx.refreshToken.updateMany({
        where: { id: stored.id, revokedAt: null },
        data: { revokedAt: new Date(), lastUsedAt: new Date() },
      });
      if (rotated.count !== 1) throw new UnauthorizedException('Invalid refresh token');
      return this.issueSession(tx, stored.user, tenant, stored.familyId);
    });
  }

  async logout(user: JwtPayload, refreshToken?: string): Promise<{ ok: true }> {
    if (!user.tenantId) throw new UnauthorizedException('Tenant context required');
    await this.prisma.withTenant(user.tenantId, async (tx) => {
      if (refreshToken) {
        await tx.refreshToken.updateMany({
          where: {
            tenantId: user.tenantId,
            userId: user.sub,
            tokenHash: this.hashRefreshToken(refreshToken),
            revokedAt: null,
          },
          data: { revokedAt: new Date() },
        });
      } else {
        await tx.refreshToken.updateMany({
          where: { tenantId: user.tenantId, userId: user.sub, revokedAt: null },
          data: { revokedAt: new Date() },
        });
        await tx.user.update({
          where: { id: user.sub },
          data: { tokenVersion: { increment: 1 } },
        });
      }
    });
    return { ok: true };
  }

  async changePassword(user: JwtPayload, dto: ChangePasswordDto): Promise<AuthResponseDto> {
    if (!user.tenantId) throw new UnauthorizedException('Tenant context required');
    if (dto.currentPassword === dto.newPassword) {
      throw new BadRequestException('New password must differ from current password');
    }
    const tenant = await this.prisma.tenant.findUnique({
      where: { id: user.tenantId },
    });
    if (!tenant) throw new UnauthorizedException('Invalid credentials');
    return this.prisma.withTenant(tenant.id, async (tx) => {
      const current = await tx.user.findFirst({
        where: { id: user.sub, tenantId: tenant.id },
      });
      const valid = current
        ? await bcrypt.compare(dto.currentPassword, current.passwordHash).catch(() => false)
        : false;
      if (!current || !current.isActive || !valid) {
        throw new UnauthorizedException('Invalid credentials');
      }
      const passwordHash = await bcrypt.hash(dto.newPassword, 12);
      const updated = await tx.user.update({
        where: { id: current.id },
        data: {
          passwordHash,
          tokenVersion: { increment: 1 },
          failedLoginAttempts: 0,
          lockedUntil: null,
        },
      });
      await tx.refreshToken.updateMany({
        where: { tenantId: tenant.id, userId: current.id, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      return this.issueSession(tx, updated, tenant);
    });
  }

  async me(userId: string, tenantId: string): Promise<AuthProfileDto | null> {
    const user = await this.prisma.withTenant(tenantId, (tx) =>
      tx.user.findFirst({
        where: { id: userId, tenantId },
        include: { tenant: true },
      }),
    );
    if (!user || !user.isActive) return null;
    return {
      tenantId: user.tenant.id,
      tenantSlug: user.tenant.slug,
      tenantName: user.tenant.name,
      userId: user.id,
      userName: user.name,
      email: user.email,
      role: user.role,
    };
  }

  private async issueSession(
    tx: Prisma.TransactionClient,
    user: SessionUser,
    tenant: SessionTenant,
    familyId: string = randomUUID(),
  ): Promise<AuthResponseDto> {
    const refreshToken = randomBytes(48).toString('base64url');
    const ttlDays = Math.min(30, Math.max(1, Number(process.env.REFRESH_TOKEN_TTL_DAYS ?? 7) || 7));
    await tx.refreshToken.create({
      data: {
        tenantId: tenant.id,
        userId: user.id,
        tokenHash: this.hashRefreshToken(refreshToken),
        familyId,
        expiresAt: new Date(Date.now() + ttlDays * 24 * 60 * 60_000),
      },
    });
    const payload: JwtPayload = {
      sub: user.id,
      email: user.email,
      tenantId: tenant.id,
      role: user.role,
      tokenVersion: user.tokenVersion,
    };
    return {
      accessToken: this.jwtService.sign(payload),
      refreshToken,
      tenantId: tenant.id,
      tenantSlug: tenant.slug,
      tenantName: tenant.name,
      userId: user.id,
      userName: user.name,
      email: user.email,
      role: user.role,
    };
  }

  private hashRefreshToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }
}
