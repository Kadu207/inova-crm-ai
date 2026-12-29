import { BadRequestException } from '@nestjs/common';
import { DocumentSequenceKind, Prisma } from '../generated/prisma/client';

/**
 * Numeração sequencial por tenant/tipo/ano (PROP-2026-0001, OS-2026-0001).
 * Roda dentro da transação com app.tenant_id (RLS) da criação do documento.
 */
export async function nextDocumentNumber(
  tx: Prisma.TransactionClient,
  tenantId: string,
  kind: DocumentSequenceKind,
  prefix: string,
  now = new Date(),
): Promise<string> {
  const year = Number(
    new Intl.DateTimeFormat('en-US', { timeZone: 'America/Sao_Paulo', year: 'numeric' }).format(
      now,
    ),
  );
  const sequence = await tx.documentSequence.upsert({
    where: { tenantId_kind_year: { tenantId, kind, year } },
    create: { tenantId, kind, year, lastValue: 1 },
    update: { lastValue: { increment: 1 } },
  });
  return `${prefix}-${year}-${String(sequence.lastValue).padStart(4, '0')}`;
}

export async function auditDocumentEvent(
  tx: Prisma.TransactionClient,
  tenantId: string,
  userId: string | null,
  entityType: 'Proposal' | 'ServiceOrder',
  entityId: string,
  event: string,
  metadata: Record<string, unknown> = {},
): Promise<void> {
  await tx.auditLog.create({
    data: {
      tenantId,
      userId,
      action: event === 'created' ? 'CREATE' : 'UPDATE',
      entityType,
      entityId,
      metadata: { source: 'crm', event, ...metadata } as Prisma.InputJsonValue,
    },
  });
}

/** Vínculo precisa existir dentro do tenant; id de outro tenant não existe. */
export async function assertTenantLink(
  findFirst: (args: { where: { id: string; tenantId: string } }) => Promise<unknown>,
  tenantId: string,
  field: string,
  id: string | undefined | null,
): Promise<void> {
  if (!id) return;
  const found = await findFirst({ where: { id, tenantId } });
  if (!found) {
    throw new BadRequestException(`${field} não encontrado neste tenant`);
  }
}
