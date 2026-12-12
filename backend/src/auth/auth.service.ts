import {
  Injectable,
  UnauthorizedException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';
import { UserRole } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { LoginDto, RegisterDto, AuthResponseDto } from './dto/auth.dto';
import { JwtPayload } from '../common/constants';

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

    const existing = await this.prisma.tenant.findUnique({
      where: { slug: dto.tenantSlug },
    });
    if (existing) {
      throw new ConflictException('Tenant slug already exists');
    }

    const passwordHash = await bcrypt.hash(dto.password, 12);

    // tenants has no RLS; create tenant first, then user under RLS context.
    const tenant = await this.prisma.tenant.create({
      data: {
        slug: dto.tenantSlug,
        name: dto.tenantName,
      },
    });

    const user = await this.prisma.withTenant(tenant.id, (tx) =>
      tx.user.create({
        data: {
          tenantId: tenant.id,
          email: dto.email,
          name: dto.name,
          passwordHash,
          role: UserRole.ADMIN,
        },
      }),
    );

    return this.buildAuthResponse(
      user.id,
      user.email,
      user.name,
      tenant.id,
      tenant.slug,
      tenant.name,
      user.role,
    );
  }

  async login(dto: LoginDto): Promise<AuthResponseDto> {
    const tenantSlug = dto.tenantSlug.trim().toLowerCase();
    const email = dto.email.trim().toLowerCase();

    const tenant = await this.prisma.tenant.findUnique({
      where: { slug: tenantSlug },
    });
    if (!tenant || tenant.status === 'SUSPENDED' || tenant.status === 'CANCELLED') {
      throw new UnauthorizedException('Invalid credentials');
    }

    const user = await this.prisma.withTenant(tenant.id, (tx) =>
      tx.user.findUnique({
        where: {
          tenantId_email: { tenantId: tenant.id, email },
        },
      }),
    );

    if (!user || !user.isActive) {
      throw new UnauthorizedException('Invalid credentials');
    }

    const valid = await bcrypt.compare(dto.password, user.passwordHash);
    if (!valid) {
      throw new UnauthorizedException('Invalid credentials');
    }

    return this.buildAuthResponse(
      user.id,
      user.email,
      user.name,
      tenant.id,
      tenant.slug,
      tenant.name,
      user.role,
    );
  }

  async me(userId: string, tenantId: string): Promise<AuthResponseDto | null> {
    const user = await this.prisma.withTenant(tenantId, (tx) =>
      tx.user.findFirst({
        where: { id: userId, tenantId },
        include: { tenant: true },
      }),
    );
    if (!user || !user.isActive) {
      return null;
    }
    return this.buildAuthResponse(
      user.id,
      user.email,
      user.name,
      user.tenant.id,
      user.tenant.slug,
      user.tenant.name,
      user.role,
    );
  }

  private buildAuthResponse(
    userId: string,
    email: string,
    userName: string,
    tenantId: string,
    tenantSlug: string,
    tenantName: string,
    role: UserRole,
  ): AuthResponseDto {
    const payload: JwtPayload = { sub: userId, email, tenantId, role };
    return {
      accessToken: this.jwtService.sign(payload),
      tenantId,
      tenantSlug,
      tenantName,
      userId,
      userName,
      email,
      role,
    };
  }
}
