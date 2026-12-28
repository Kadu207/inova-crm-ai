import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';

export type LgpdPurgeResult = {
  retentionDays: number;
  cutoff: string;
  purged: {
    companies: number;
    contacts: number;
    leads: number;
    opportunities: number;
    tasks: number;
    products: number;
    services: number;
    refreshTokens: number;
    auditLogs: number;
    fieldClientLinks: number;
    acceptanceTokensCleared: number;
    notificationTextsCleared: number;
    idempotencyRecords: number;
    fieldSyncOperations: number;
  };
};

@Injectable()
export class LgpdService {
  private readonly logger = new Logger(LgpdService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  retentionDays(): number {
    const raw = Number(this.config.get('LGPD_PURGE_RETENTION_DAYS', '30'));
    return Number.isFinite(raw) && raw > 0 ? raw : 30;
  }

  /** Spec 041: prazos configuráveis por env, alteráveis sem refazer o sistema. */
  private envDays(name: string, fallback: number): number {
    const raw = Number(this.config.get(name, String(fallback)));
    return Number.isFinite(raw) && raw > 0 ? raw : fallback;
  }

  /**
   * Hard-delete soft-deleted CRM rows older than retention (platform cron / API_TOKEN).
   * Iterates tenants with withTenant so RLS + tenantId filter apply.
   */
  async purgeExpired(): Promise<LgpdPurgeResult> {
    const days = this.retentionDays();
    const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

    const tenants = await this.prisma.tenant.findMany({ select: { id: true } });
    const totals = {
      companies: 0,
      contacts: 0,
      leads: 0,
      opportunities: 0,
      tasks: 0,
      products: 0,
      services: 0,
      refreshTokens: 0,
      auditLogs: 0,
      fieldClientLinks: 0,
      acceptanceTokensCleared: 0,
      notificationTextsCleared: 0,
      idempotencyRecords: 0,
      fieldSyncOperations: 0,
    };
    const refreshCutoff = new Date(
      Date.now() - this.envDays('RETENTION_REFRESH_TOKEN_DAYS', 30) * 24 * 60 * 60 * 1000,
    );
    const auditCutoff = new Date(
      Date.now() - this.envDays('RETENTION_AUDIT_LOG_DAYS', 730) * 24 * 60 * 60 * 1000,
    );
    // Spec 061 fatia 3b: texto do ledger de notificação só é necessário
    // p/ retry (janela de 24h); depois do prazo o texto (PII) é limpo e
    // fica só o registro de entrega. Registros de idempotência expirados
    // e operações de sync de campo antigas (> janela de 7 dias da chave)
    // são expurgados — repetir o expurgo é no-op (idempotente).
    const notificationTextCutoff = new Date(
      Date.now() - this.envDays('RETENTION_NOTIFICATION_TEXT_DAYS', 30) * 24 * 60 * 60 * 1000,
    );
    const fieldSyncCutoff = new Date(
      Date.now() - this.envDays('RETENTION_FIELD_SYNC_DAYS', 30) * 24 * 60 * 60 * 1000,
    );

    for (const tenant of tenants) {
      const tenantWhere = { tenantId: tenant.id, deletedAt: { lte: cutoff } };
      const counts = await this.prisma.withTenant(tenant.id, async (tx) => {
        const [
          companies,
          contacts,
          leads,
          opportunities,
          tasks,
          products,
          services,
          refreshTokens,
          auditLogs,
          fieldClientLinks,
          proposalTokens,
          serviceOrderTokens,
          notificationTexts,
          idempotencyRecords,
          fieldSyncOperations,
        ] = await Promise.all([
          tx.company.deleteMany({ where: tenantWhere }),
          tx.contact.deleteMany({ where: tenantWhere }),
          tx.lead.deleteMany({ where: tenantWhere }),
          tx.opportunity.deleteMany({ where: tenantWhere }),
          tx.task.deleteMany({ where: tenantWhere }),
          tx.product.deleteMany({ where: tenantWhere }),
          tx.service.deleteMany({ where: tenantWhere }),
          // Sessões mortas: expiradas ou revogadas há mais que o prazo.
          tx.refreshToken.deleteMany({
            where: {
              tenantId: tenant.id,
              OR: [{ expiresAt: { lte: refreshCutoff } }, { revokedAt: { lte: refreshCutoff } }],
            },
          }),
          tx.auditLog.deleteMany({
            where: { tenantId: tenant.id, createdAt: { lte: auditCutoff } },
          }),
          // Spec 049: hash de token de acompanhamento morto não fica p/ sempre.
          tx.fieldClientLink.deleteMany({
            where: {
              tenantId: tenant.id,
              OR: [{ expiresAt: { lte: cutoff } }, { revokedAt: { lte: cutoff } }],
            },
          }),
          // Spec 049: limpa hash de aceite expirado sem apagar o documento.
          tx.proposal.updateMany({
            where: {
              tenantId: tenant.id,
              acceptanceTokenHash: { not: null },
              acceptanceTokenExpiresAt: { lte: cutoff },
            },
            data: { acceptanceTokenHash: null },
          }),
          tx.serviceOrder.updateMany({
            where: {
              tenantId: tenant.id,
              acceptanceTokenHash: { not: null },
              acceptanceTokenExpiresAt: { lte: cutoff },
            },
            data: { acceptanceTokenHash: null },
          }),
          // Texto limpo só em estado terminal; pending com lease vivo não.
          tx.notificationDelivery.updateMany({
            where: {
              tenantId: tenant.id,
              state: { in: ['sent', 'unknown', 'failed'] },
              text: { not: '' },
              createdAt: { lte: notificationTextCutoff },
            },
            data: { text: '' },
          }),
          tx.idempotencyRecord.deleteMany({
            where: { tenantId: tenant.id, expiresAt: { lte: new Date() } },
          }),
          tx.fieldSyncOperation.deleteMany({
            where: { tenantId: tenant.id, createdAt: { lte: fieldSyncCutoff } },
          }),
        ]);
        return {
          companies: companies.count,
          contacts: contacts.count,
          leads: leads.count,
          opportunities: opportunities.count,
          tasks: tasks.count,
          products: products.count,
          services: services.count,
          refreshTokens: refreshTokens.count,
          auditLogs: auditLogs.count,
          fieldClientLinks: fieldClientLinks.count,
          acceptanceTokensCleared: proposalTokens.count + serviceOrderTokens.count,
          notificationTextsCleared: notificationTexts.count,
          idempotencyRecords: idempotencyRecords.count,
          fieldSyncOperations: fieldSyncOperations.count,
        };
      });

      totals.companies += counts.companies;
      totals.contacts += counts.contacts;
      totals.leads += counts.leads;
      totals.opportunities += counts.opportunities;
      totals.tasks += counts.tasks;
      totals.products += counts.products;
      totals.services += counts.services;
      totals.refreshTokens += counts.refreshTokens;
      totals.auditLogs += counts.auditLogs;
      totals.fieldClientLinks += counts.fieldClientLinks;
      totals.acceptanceTokensCleared += counts.acceptanceTokensCleared;
      totals.notificationTextsCleared += counts.notificationTextsCleared;
      totals.idempotencyRecords += counts.idempotencyRecords;
      totals.fieldSyncOperations += counts.fieldSyncOperations;
    }

    const result: LgpdPurgeResult = {
      retentionDays: days,
      cutoff: cutoff.toISOString(),
      purged: totals,
    };

    const total = Object.values(result.purged).reduce((a, b) => a + b, 0);
    this.logger.log(
      `LGPD purge: ${total} rows before ${result.cutoff} across ${tenants.length} tenants`,
    );

    return result;
  }
}
