import { Prisma } from '../generated/prisma/client';
import { Actor, canSeeMargin } from '../common/document-access';

export const PROPOSAL_INCLUDE = {
  items: { orderBy: { sortOrder: 'asc' } },
  lead: { select: { id: true, title: true } },
  company: { select: { id: true, name: true, document: true } },
  contact: { select: { id: true, name: true, email: true, phone: true } },
  createdBy: { select: { id: true, name: true } },
  approvedBy: { select: { id: true, name: true } },
  serviceOrder: { select: { id: true, number: true, status: true } },
} as const;

export type ProposalWithItems = Prisma.ProposalGetPayload<{ include: typeof PROPOSAL_INCLUDE }>;

/**
 * Resposta da proposta conforme quem pede: custo/margem e nota interna de
 * aprovação só para diretor/gestor/comercial; hash do token de aceite nunca
 * sai. A remoção é no backend — frontend não esconde regra.
 */
export function presentProposal(
  proposal: ProposalWithItems,
  actor: Actor | null,
): Record<string, unknown> {
  const { acceptanceTokenHash: _hash, totalCost, approvalNote, items, ...rest } = proposal;
  const presentedItems = items.map((item) => {
    if (canSeeMargin(actor)) return item;
    const { unitCost: _unitCost, ...itemRest } = item;
    return itemRest;
  });
  if (!canSeeMargin(actor)) {
    return { ...rest, items: presentedItems };
  }
  const marginValue = proposal.totalValue.sub(totalCost);
  const marginPercent = proposal.totalValue.isZero()
    ? null
    : marginValue.mul(100).div(proposal.totalValue).toDecimalPlaces(2);
  return { ...rest, approvalNote, totalCost, marginValue, marginPercent, items: presentedItems };
}
