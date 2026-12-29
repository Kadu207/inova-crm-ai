import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { User, UserRole } from '../generated/prisma/client';
import * as bcrypt from 'bcrypt';
import { PrismaService } from '../prisma/prisma.service';
import { CreateUserDto, UpdateUserDto } from './dto/user.dto';
import { ROLE_PERMISSIONS } from './roles';
import {
  IdempotencyAttempt,
  IdempotencyService,
  IdempotentResult,
} from '../idempotency/idempotency.service';

export type SafeUser = Omit<
  User,
  'passwordHash' | 'tokenVersion' | 'failedLoginAttempts' | 'lockedUntil'
>;

@Injectable()
export class IdentityService {
  private readonly idempotency: IdempotencyService;
  constructor(
    private readonly prisma: PrismaService,
    @Optional() idempotency?: IdempotencyService,
  ) {
    this.idempotency = idempotency ?? new IdempotencyService(prisma);
  }

  permissions() {
    return ROLE_PERMISSIONS;
  }

  async findAll(tenantId: string): Promise<SafeUser[]> {
    const users = await this.prisma.user.findMany({ where: { tenantId } });
    return users.map((user) => this.toSafeUser(user));
  }

  async findOne(tenantId: string, id: string): Promise<SafeUser> {
    const user = await this.prisma.user.findFirst({ where: { id, tenantId } });
    if (!user) throw new NotFoundException(`User ${id} not found`);
    return this.toSafeUser(user);
  }

  async create(
    tenantId: string,
    dto: CreateUserDto,
    attempt: IdempotencyAttempt = {},
  ): Promise<SafeUser> {
    return (await this.createIdempotent(tenantId, dto, attempt)).result;
  }

  /**
   * Spec 061 fatia 3 (classe C): retry com a mesma chave devolve o
   * usuário criado (sem hash); e-mail duplicado intencional segue 409.
   * A senha entra só no fingerprint HMAC, nunca em snapshot/resposta.
   */
  createIdempotent(
    tenantId: string,
    dto: CreateUserDto,
    attempt: IdempotencyAttempt = {},
  ): Promise<IdempotentResult<SafeUser>> {
    this.assertAssignableRole(dto.role);
    const name = this.normalizeName(dto.name);
    const email = dto.email.trim().toLowerCase();
    return this.idempotency.executeCreate<SafeUser & { id: string }>({
      tenantId,
      attempt,
      operationId: 'user.create',
      resourceType: 'user',
      fingerprintPayload: { dto: { ...dto, email, name } },
      replayRoles: [UserRole.ADMIN],
      create: async (tx) => {
        const existing = await tx.user.findFirst({
          where: { tenantId, email },
          select: { id: true },
        });
        if (existing) throw new ConflictException('Email already exists');
        const passwordHash = await bcrypt.hash(dto.password, 12);
        const user = await tx.user.create({
          data: {
            tenantId,
            email,
            name,
            passwordHash,
            role: (dto.role as UserRole | undefined) ?? UserRole.SUPPORT,
          },
        });
        return this.toSafeUser(user);
      },
      reload: async (tx, id) => {
        const user = await tx.user.findFirst({ where: { id, tenantId } });
        return user ? this.toSafeUser(user) : null;
      },
    });
  }

  async update(
    tenantId: string,
    id: string,
    dto: UpdateUserDto,
    actorId?: string,
  ): Promise<SafeUser> {
    this.assertAssignableRole(dto.role);
    const name = dto.name === undefined ? undefined : this.normalizeName(dto.name);
    return this.prisma.withTenant(tenantId, async (tx) => {
      const current = await tx.user.findFirst({ where: { id, tenantId } });
      if (!current) throw new NotFoundException(`User ${id} not found`);
      const role = (dto.role as UserRole | undefined) ?? current.role;
      const isActive = dto.isActive ?? current.isActive;
      if (actorId === id && (!isActive || role !== current.role)) {
        throw new ForbiddenException('You cannot deactivate or change your own role');
      }
      const accessChanged = role !== current.role || isActive !== current.isActive;
      const updated = await tx.user.update({
        where: { id: current.id },
        data: {
          ...(name === undefined ? {} : { name }),
          role,
          isActive,
          ...(accessChanged ? { tokenVersion: { increment: 1 } } : {}),
        },
      });
      if (accessChanged) {
        await tx.refreshToken.updateMany({
          where: { tenantId, userId: id, revokedAt: null },
          data: { revokedAt: new Date() },
        });
      }
      return this.toSafeUser(updated);
    });
  }

  private toSafeUser(user: User): SafeUser {
    const {
      passwordHash: _passwordHash,
      tokenVersion: _tokenVersion,
      failedLoginAttempts: _failedLoginAttempts,
      lockedUntil: _lockedUntil,
      ...safe
    } = user;
    return safe;
  }

  private normalizeName(name: string | undefined): string {
    const normalized = name?.trim();
    if (!normalized) throw new BadRequestException('Name is required');
    return normalized;
  }

  private assertAssignableRole(role: string | undefined): void {
    if (role === UserRole.SUPER_ADMIN) {
      throw new ForbiddenException('SUPER_ADMIN cannot be assigned via identity API');
    }
  }
}
