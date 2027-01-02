import { AuditAction, Prisma } from '../generated/prisma/client';
import { sanitizeAuditMetadata } from '../audit/audit.service';

/**
 * Auditoria antes/depois das mutações de dinheiro (Spec 071 RNF-05/D-05),
 * no mecanismo existente (audit_logs + sanitizeAuditMetadata), gravada na
 * MESMA transação da mutação: ou os dois commitam, ou nenhum. O interceptor
 * global segue registrando a operação; este registro carrega o antes/depois.
 * Valores monetários vão como string de 2 casas (sem float, sem segredo;
 * agência/conta só mascaradas).
 */
export async function writeFinanceAudit(
  tx: Prisma.TransactionClient,
  input: {
    tenantId: string;
    actorId?: string;
    action: AuditAction;
    entityType: string;
    entityId: string;
    before: Record<string, unknown> | null;
    after: Record<string, unknown> | null;
    /**
     * Ação de domínio (Spec 071 D-05): SETTLE/REVERSE/RECONCILE/CLOSE. Vai em
     * metadata.action; o AuditAction do enum segue UPDATE/CREATE para o
     * interceptor global e as telas de auditoria existentes (spec 051).
     */
    metaAction?: string;
  },
): Promise<void> {
  await tx.auditLog.create({
    data: {
      tenantId: input.tenantId,
      userId: input.actorId,
      action: input.action,
      entityType: input.entityType,
      entityId: input.entityId,
      metadata: sanitizeAuditMetadata({
        ...(input.metaAction ? { action: input.metaAction } : {}),
        before: input.before ?? undefined,
        after: input.after ?? undefined,
      }) as Prisma.InputJsonValue,
    },
  });
}

/** Snapshot auditável de um lançamento (dinheiro como string 2 casas). */
export function entrySnapshot(entry: {
  direction: string;
  description: string;
  chartAccountId: string;
  costCenterId: string | null;
  accountId: string | null;
  companyId: string | null;
  contactId: string | null;
  amount: Prisma.Decimal;
  discount: Prisma.Decimal;
  interestFine: Prisma.Decimal;
  competenceDate: Date;
  dueDate: Date;
  status: string;
  recurrence: string;
}): Record<string, unknown> {
  return {
    direction: entry.direction,
    description: entry.description,
    chartAccountId: entry.chartAccountId,
    costCenterId: entry.costCenterId,
    accountId: entry.accountId,
    companyId: entry.companyId,
    contactId: entry.contactId,
    amount: entry.amount.toFixed(2),
    discount: entry.discount.toFixed(2),
    interestFine: entry.interestFine.toFixed(2),
    competenceDate: entry.competenceDate.toISOString(),
    dueDate: entry.dueDate.toISOString(),
    status: entry.status,
    recurrence: entry.recurrence,
  };
}

/** Snapshot auditável de conta/caixa (agência/conta só mascaradas). */
export function accountSnapshot(account: {
  name: string;
  kind: string;
  bank: string | null;
  agencyMasked: string | null;
  accountMasked: string | null;
  openingBalance: Prisma.Decimal;
  responsibleUserId: string | null;
  active: boolean;
}): Record<string, unknown> {
  return {
    name: account.name,
    kind: account.kind,
    bank: account.bank,
    agencyMasked: account.agencyMasked,
    accountMasked: account.accountMasked,
    openingBalance: account.openingBalance.toFixed(2),
    responsibleUserId: account.responsibleUserId,
    active: account.active,
  };
}
