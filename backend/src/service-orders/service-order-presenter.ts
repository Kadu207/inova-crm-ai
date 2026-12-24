import { Prisma } from '../generated/prisma/client';
import { Actor, canSeeMargin } from '../common/document-access';

export type ServiceOrderWithItems = Prisma.ServiceOrderGetPayload<{
  include: { items: true; entries: true };
}>;

/**
 * Resposta da OS conforme quem pede: custo/margem só para
 * diretor/gestor/comercial; técnico, leitura e cliente nunca veem.
 * Hash do token de aceite nunca sai.
 */
export function presentServiceOrder(
  order: ServiceOrderWithItems,
  actor: Actor | null,
): Record<string, unknown> {
  const { acceptanceTokenHash: _hash, totalCost, items, ...rest } = order;
  const presentedItems = items.map((item) => {
    if (canSeeMargin(actor)) return item;
    const { unitCost: _unitCost, ...itemRest } = item;
    return itemRest;
  });
  if (!canSeeMargin(actor)) {
    return { ...rest, items: presentedItems };
  }
  const marginValue = order.totalValue.sub(totalCost);
  const marginPercent = order.totalValue.isZero()
    ? null
    : marginValue.mul(100).div(order.totalValue).toDecimalPlaces(2);
  return { ...rest, totalCost, marginValue, marginPercent, items: presentedItems };
}
