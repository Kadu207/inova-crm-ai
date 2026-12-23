import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { ConfigService } from '@nestjs/config';
import { JwtPayload } from '../common/constants';
import { PrismaService } from '../prisma/prisma.service';
import { resolveJwtSecret } from './jwt-secret';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(
    configService: ConfigService,
    private readonly prisma: PrismaService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: resolveJwtSecret(configService),
    });
  }

  async validate(payload: JwtPayload): Promise<JwtPayload> {
    if (!payload.tenantId || !payload.sub || typeof payload.tokenVersion !== 'number') {
      throw new UnauthorizedException('Invalid token payload');
    }
    const [tenant, user] = await Promise.all([
      this.prisma.tenant.findUnique({ where: { id: payload.tenantId } }),
      this.prisma.withTenant(payload.tenantId, (tx) =>
        tx.user.findFirst({
          where: { id: payload.sub, tenantId: payload.tenantId },
        }),
      ),
    ]);
    if (
      !tenant ||
      tenant.status === 'SUSPENDED' ||
      tenant.status === 'CANCELLED' ||
      !user ||
      !user.isActive ||
      user.tokenVersion !== payload.tokenVersion
    ) {
      throw new UnauthorizedException('Session revoked');
    }
    // Role/email always come from the database, never from a stale token claim.
    return {
      sub: user.id,
      email: user.email,
      tenantId: tenant.id,
      role: user.role,
      tokenVersion: user.tokenVersion,
    };
  }
}
