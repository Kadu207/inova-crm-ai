import {
  BadRequestException,
  Injectable,
  NotFoundException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { User, UserRole } from '@prisma/client';
import * as bcrypt from 'bcrypt';
import { PrismaService } from '../prisma/prisma.service';
import { CreateUserDto, UpdateUserDto } from './dto/user.dto';
import { ROLE_PERMISSIONS } from './roles';

@Injectable()
export class IdentityService {
  constructor(private readonly prisma: PrismaService) {}

  permissions() {
    return ROLE_PERMISSIONS;
  }

  async findAll(tenantId: string): Promise<Omit<User, 'passwordHash'>[]> {
    const users = await this.prisma.user.findMany({ where: { tenantId } });
    return users.map(({ passwordHash: _hash, ...user }) => user);
  }

  async findOne(tenantId: string, id: string): Promise<Omit<User, 'passwordHash'>> {
    const user = await this.prisma.user.findFirst({ where: { id, tenantId } });
    if (!user) throw new NotFoundException(`User ${id} not found`);
    const { passwordHash: _hash, ...safe } = user;
    return safe;
  }

  async create(tenantId: string, dto: CreateUserDto): Promise<Omit<User, 'passwordHash'>> {
    this.assertAssignableRole(dto.role);
    const name = this.normalizeName(dto.name);
    const existing = await this.prisma.user.findUnique({
      where: { tenantId_email: { tenantId, email: dto.email.trim().toLowerCase() } },
    });
    if (existing) throw new ConflictException('Email already exists');

    const passwordHash = await bcrypt.hash(dto.password, 12);
    const user = await this.prisma.user.create({
      data: {
        tenantId,
        email: dto.email.trim().toLowerCase(),
        name,
        passwordHash,
        role: (dto.role as UserRole | undefined) ?? UserRole.SUPPORT,
      },
    });
    const { passwordHash: _hash, ...safe } = user;
    return safe;
  }

  async update(
    tenantId: string,
    id: string,
    dto: UpdateUserDto,
  ): Promise<Omit<User, 'passwordHash'>> {
    this.assertAssignableRole(dto.role);
    const name = this.normalizeName(dto.name);
    await this.findOne(tenantId, id);
    const result = await this.prisma.user.updateMany({
      where: { id, tenantId },
      data: {
        name,
        role: (dto.role as UserRole | undefined) ?? UserRole.SUPPORT,
      },
    });
    if (result.count === 0) throw new NotFoundException(`User ${id} not found`);
    return this.findOne(tenantId, id);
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
