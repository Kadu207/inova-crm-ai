import { Prisma } from '../generated/prisma/client';
import { Actor, canSeeMargin } from '../common/document-access';

export type ProposalWithItems = Prisma.ProposalGetPayload<{ include: { items: true } }>;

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
