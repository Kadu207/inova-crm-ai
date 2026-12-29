import { Injectable, NotFoundException, BadRequestException, Optional } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { BulkJob, BulkJobStatus, BulkJobType, UserRole } from '../generated/prisma/client';
import {
  IdempotencyAttempt,
  IdempotencyService,
  IdempotentResult,
} from '../idempotency/idempotency.service';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { notDeleted } from '../common/soft-delete';
import { CreateBulkExportDto, CreateBulkImportDto } from './dto/bulk.dto';

const MAX_ROWS = 5_000;

@Injectable()
export class BulkService {
  private readonly idempotency: IdempotencyService;

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    @Optional() idempotency?: IdempotencyService,
  ) {
    this.idempotency = idempotency ?? new IdempotencyService(prisma);
  }

  findAll(tenantId: string): Promise<BulkJob[]> {
    return this.prisma.bulkJob.findMany({
      where: { tenantId },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
  }

  async findOne(tenantId: string, id: string): Promise<BulkJob> {
    const job = await this.prisma.bulkJob.findFirst({
      where: { id, tenantId },
    });
    if (!job) throw new NotFoundException(`BulkJob ${id} not found`);
    return job;
  }

  async startExport(
    tenantId: string,
    dto: CreateBulkExportDto,
    actorUserId?: string,
    attempt: IdempotencyAttempt = {},
  ): Promise<BulkJob> {
    return (await this.startExportIdempotent(tenantId, dto, actorUserId, attempt)).result;
  }

  /**
   * Spec 061 fatia 3 (classe D com chave curta): exportação intencional
   * nova gera arquivo novo (chave nova); clique duplo/retry da mesma
   * tentativa devolve o mesmo job, sem gerar outro arquivo.
   */
  async startExportIdempotent(
    tenantId: string,
    dto: CreateBulkExportDto,
    actorUserId?: string,
    attempt: IdempotencyAttempt = {},
  ): Promise<IdempotentResult<BulkJob>> {
    const module = dto.module.toLowerCase();
    if (!['leads', 'contacts', 'companies'].includes(module)) {
      throw new BadRequestException('module must be leads|contacts|companies');
    }
    return this.idempotency.executeCreate<BulkJob>({
      tenantId,
      attempt: {
        actorId: attempt.actorId ?? actorUserId,
        idempotencyKey: attempt.idempotencyKey,
      },
      operationId: 'bulk.export.create',
      resourceType: 'bulk-job',
      fingerprintPayload: { module },
      replayRoles: [UserRole.ADMIN, UserRole.MANAGER],
      create: async (tx) => {
        const rows = await this.loadRows(tenantId, module);
        const csv = this.toCsv(rows);
        const job = await tx.bulkJob.create({
          data: {
            tenantId,
            type: BulkJobType.EXPORT,
            module,
            status: BulkJobStatus.DONE,
            createdById: actorUserId,
            rowCount: rows.length,
          },
        });
        const fileKey = `${tenantId}/bulk/${job.id}.csv`;
        await this.storage.putObject(fileKey, csv, 'text/csv');
        return tx.bulkJob.update({ where: { id: job.id }, data: { fileKey } });
      },
      reload: (tx, id) => tx.bulkJob.findFirst({ where: { id, tenantId } }),
    });
  }

  async startImport(
    tenantId: string,
    dto: CreateBulkImportDto,
    actorUserId?: string,
    attempt: IdempotencyAttempt = {},
  ): Promise<BulkJob> {
    return (await this.startImportIdempotent(tenantId, dto, actorUserId, attempt)).result;
  }

  /**
   * Spec 061 fatia 3 (classe B/C): importação é uma tentativa só — claim
   * + job + todas as linhas na mesma transação. Retry com a mesma chave
   * devolve o job original sem duplicar nenhuma linha; arquivo editado
   * com a mesma chave é 422 (fingerprint do hash do CSV). Importar o
   * mesmo arquivo de novo intencionalmente exige chave nova.
   */
  async startImportIdempotent(
    tenantId: string,
    dto: CreateBulkImportDto,
    actorUserId?: string,
    attempt: IdempotencyAttempt = {},
  ): Promise<IdempotentResult<BulkJob>> {
    const module = dto.module.toLowerCase();
    if (!['leads', 'contacts'].includes(module)) {
      throw new BadRequestException('module must be leads|contacts');
    }
    if (!dto.csv?.trim()) {
      throw new BadRequestException('csv required');
    }
    const lines = dto.csv.trim().split(/\r?\n/);
    if (lines.length < 2) throw new BadRequestException('CSV needs header + rows');
    if (lines.length - 1 > MAX_ROWS) {
      throw new BadRequestException(`Max ${MAX_ROWS} rows`);
    }
    const header = lines[0].split(',').map((h) => h.trim().toLowerCase());
    const csvHash = createHash('sha256').update(dto.csv).digest('hex');

    return this.idempotency.executeCreate<BulkJob>({
      tenantId,
      attempt: {
        actorId: attempt.actorId ?? actorUserId,
        idempotencyKey: attempt.idempotencyKey,
      },
      operationId: 'bulk.import.create',
      resourceType: 'bulk-job',
      fingerprintPayload: { module, csvHash },
      replayRoles: [UserRole.ADMIN, UserRole.MANAGER],
      create: async (tx) => {
        let imported = 0;
        for (const line of lines.slice(1)) {
          if (!line.trim()) continue;
          const cols = line.split(',').map((c) => c.trim());
          const row: Record<string, string> = {};
          header.forEach((h, i) => {
            row[h] = cols[i] ?? '';
          });
          if (module === 'leads') {
            if (!row.title) continue;
            await tx.lead.create({
              data: {
                tenantId,
                title: row.title,
                notes: row.notes || undefined,
                createdById: actorUserId,
                updatedById: actorUserId,
              },
            });
            imported += 1;
          } else {
            if (!row.name) continue;
            await tx.contact.create({
              data: {
                tenantId,
                name: row.name,
                email: row.email || undefined,
                phone: row.phone || undefined,
                createdById: actorUserId,
                updatedById: actorUserId,
              },
            });
            imported += 1;
          }
        }
        const job = await tx.bulkJob.create({
          data: {
            tenantId,
            type: BulkJobType.IMPORT,
            module,
            status: BulkJobStatus.DONE,
            createdById: actorUserId,
            rowCount: imported,
          },
        });
        const fileKey = `${tenantId}/bulk/${job.id}-import.csv`;
        await this.storage.putObject(fileKey, dto.csv, 'text/csv');
        return tx.bulkJob.update({ where: { id: job.id }, data: { fileKey } });
      },
      reload: (tx, id) => tx.bulkJob.findFirst({ where: { id, tenantId } }),
    });
  }

  async getExportCsv(tenantId: string, id: string): Promise<string> {
    const job = await this.findOne(tenantId, id);
    if (job.type !== BulkJobType.EXPORT || !job.fileKey) {
      throw new BadRequestException('Export file not available');
    }
    if (!job.fileKey.startsWith(`${tenantId}/`)) {
      throw new BadRequestException('Invalid export file key');
    }
    return this.storage.getObjectText(job.fileKey);
  }

  private async loadRows(
    tenantId: string,
    module: string,
  ): Promise<Record<string, string | number | null>[]> {
    if (module === 'leads') {
      const rows = await this.prisma.lead.findMany({
        where: { tenantId, ...notDeleted },
        take: MAX_ROWS,
        orderBy: { createdAt: 'desc' },
      });
      return rows.map((r) => ({
        id: r.id,
        title: r.title,
        status: r.status,
        source: r.source,
        score: r.score,
        notes: r.notes,
      }));
    }
    if (module === 'contacts') {
      const rows = await this.prisma.contact.findMany({
        where: { tenantId, ...notDeleted },
        take: MAX_ROWS,
        orderBy: { name: 'asc' },
      });
      return rows.map((r) => ({
        id: r.id,
        name: r.name,
        email: r.email,
        phone: r.phone,
      }));
    }
    const rows = await this.prisma.company.findMany({
      where: { tenantId, ...notDeleted },
      take: MAX_ROWS,
      orderBy: { name: 'asc' },
    });
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      document: r.document,
      website: r.website,
    }));
  }

  private toCsv(rows: Record<string, string | number | null>[]): string {
    if (rows.length === 0) return 'id\n';
    const keys = Object.keys(rows[0]);
    const escape = (v: string | number | null): string => {
      const s = v == null ? '' : String(v);
      return s.includes(',') || s.includes('"') || s.includes('\n')
        ? `"${s.replace(/"/g, '""')}"`
        : s;
    };
    const lines = [keys.join(',')];
    for (const row of rows) {
      lines.push(keys.map((k) => escape(row[k] ?? null)).join(','));
    }
    return lines.join('\n');
  }
}
