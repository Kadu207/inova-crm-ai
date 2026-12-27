import { Injectable } from '@nestjs/common';
import { AuditAction, Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';

export interface AuditEntryInput {
  tenantId: string;
  userId?: string;
  action: AuditAction;
  entityType: string;
  entityId?: string;
  metadata?: Record<string, unknown>;
  ipAddress?: string;
}

export type AuditSource = 'crm' | 'slatec';

export interface AuditListFilters {
  page?: number;
  pageSize?: number;
  action?: AuditAction;
  entityType?: string;
  userId?: string;
  source?: AuditSource;
  search?: string;
  from?: Date;
  to?: Date;
}

const SENSITIVE_KEY =
  /password|passwd|secret|token|authorization|api[-_]?key|credential|signature|photo|data[-_]?url|base64/i;

/** Remove chaves sensíveis da metadata (recursivo) antes de gravar. */
export function sanitizeAuditMetadata(
  metadata: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (!metadata) return undefined;
  const clean: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(metadata)) {
    if (SENSITIVE_KEY.test(key)) continue;
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      clean[key] = sanitizeAuditMetadata(value as Record<string, unknown>);
    } else {
      clean[key] = value;
    }
  }
  return clean;
}

@Injectable()
export class AuditService {
  constructor(private readonly prisma: PrismaService) {}

  /** Spec 051: consulta filtrável/paginada, sempre restrita ao tenant. */
  async list(tenantId: string, filters: AuditListFilters = {}) {
    const page = Math.max(1, Math.floor(filters.page ?? 1) || 1);
    const pageSize = Math.min(100, Math.max(1, Math.floor(filters.pageSize ?? 20) || 20));
    const where: Prisma.AuditLogWhereInput = { tenantId };
    if (filters.action) where.action = filters.action;
    if (filters.entityType) where.entityType = filters.entityType;
    if (filters.userId) where.userId = filters.userId;
    if (filters.source) {
      where.metadata = { path: ['source'], equals: filters.source };
    }
    if (filters.from || filters.to) {
      where.createdAt = {
        ...(filters.from ? { gte: filters.from } : {}),
        ...(filters.to ? { lte: filters.to } : {}),
      };
    }
    const search = filters.search?.trim();
    if (search) {
      where.OR = [
        { entityType: { contains: search, mode: 'insensitive' } },
        { entityId: { contains: search, mode: 'insensitive' } },
        { user: { name: { contains: search, mode: 'insensitive' } } },
        { user: { email: { contains: search, mode: 'insensitive' } } },
      ];
    }
    const [data, total] = await Promise.all([
      this.prisma.auditLog.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: { user: { select: { id: true, name: true, email: true, role: true } } },
      }),
      this.prisma.auditLog.count({ where }),
    ]);
    return { data, meta: { page, pageSize, total } };
  }

  /** Compatível com a consulta anterior (últimos N do tenant). */
  async findAll(tenantId: string, limit = 100) {
    const { data } = await this.list(tenantId, { page: 1, pageSize: limit });
    return data;
  }

  /** Spec 051: resumo do tenant para os cartões da tela de Auditoria. */
  async summary(tenantId: string) {
    const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const [total, last24h, crm, slatec, byActionRows] = await Promise.all([
      this.prisma.auditLog.count({ where: { tenantId } }),
      this.prisma.auditLog.count({ where: { tenantId, createdAt: { gte: since24h } } }),
      this.prisma.auditLog.count({
        where: { tenantId, metadata: { path: ['source'], equals: 'crm' } },
      }),
      this.prisma.auditLog.count({
        where: { tenantId, metadata: { path: ['source'], equals: 'slatec' } },
      }),
      this.prisma.auditLog.groupBy({
        by: ['action'],
        where: { tenantId },
        _count: { _all: true },
      }),
    ]);
    return {
      total,
      last24h,
      bySource: { crm, slatec },
      byAction: byActionRows.map((row) => ({ action: row.action, count: row._count._all })),
    };
  }

  /**
   * Spec 068: ator de serviço (token n8n/api, sub sem linha em `users`) não
   * pode sumir da auditoria. A FK de user_id rejeita a 1ª gravação sem
   * inserir nada; grava-se uma vez com userId nulo e o ator na metadata.
   * Qualquer outra falha propaga (quem chama decide; interceptor só avisa).
   */
  async log(entry: AuditEntryInput) {
    const data = {
      tenantId: entry.tenantId,
      userId: entry.userId,
      action: entry.action,
      entityType: entry.entityType,
      entityId: entry.entityId,
      metadata: sanitizeAuditMetadata(entry.metadata) as Prisma.InputJsonValue | undefined,
      ipAddress: entry.ipAddress,
    };
    try {
      return await this.prisma.auditLog.create({ data });
    } catch (error) {
      const code = (error as { code?: unknown } | null)?.code;
      if (code !== 'P2003' || !entry.userId) throw error;
      return this.prisma.auditLog.create({
        data: {
          ...data,
          userId: undefined,
          metadata: sanitizeAuditMetadata({
            ...entry.metadata,
            actorId: entry.userId,
            actorKind: 'service',
          }) as Prisma.InputJsonValue,
        },
      });
    }
  }
}
