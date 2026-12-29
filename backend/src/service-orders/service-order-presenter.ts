import { Prisma, UserRole } from '../generated/prisma/client';
import { Actor, canSeeMargin } from '../common/document-access';
import {
  computePaymentSimulations,
  effectivePaymentOptions,
  maskDocument,
} from '../common/client-data';

export const SERVICE_ORDER_INCLUDE = {
  items: { orderBy: { sortOrder: 'asc' } },
  entries: { orderBy: { entryDate: 'asc' } },
  lead: { select: { id: true, title: true } },
  company: { select: { id: true, name: true, document: true } },
  contact: { select: { id: true, name: true, email: true, phone: true } },
  assignedTo: { select: { id: true, name: true, role: true } },
  proposal: { select: { id: true, number: true, status: true } },
} as const;

export type ServiceOrderWithItems = Prisma.ServiceOrderGetPayload<{
  include: typeof SERVICE_ORDER_INCLUDE;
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
  // Spec 072: documento do cliente completo só para diretor/gestor/comercial.
  if (!canSeeMargin(actor)) {
    rest.clientDocument = maskDocument(rest.clientDocument);
    if (rest.company) {
      rest.company = { ...rest.company, document: maskDocument(rest.company.document) };
    }
  }
  // Spec 050: VIEWER lê a OS, mas sem fotos (nem as URLs).
  if (actor?.role === UserRole.VIEWER) {
    rest.photoUrls = [];
  }
  const presentedItems = items.map((item) => {
    if (canSeeMargin(actor)) return item;
    const { unitCost: _unitCost, ...itemRest } = item;
    return itemRest;
  });
  const simulations = computePaymentSimulations(order.totalValue, order);
  const paymentSimulations = simulations.map((simulation) =>
    canSeeMargin(actor)
      ? simulation
      : {
          method: simulation.method,
          installments: simulation.installments,
          feeBearer: simulation.feeBearer,
          ...(simulation.feeBearer === 'CLIENT'
            ? { feePercent: simulation.feePercent, feeValue: simulation.feeValue }
            : {}),
          baseTotal: simulation.baseTotal,
          customerTotal: simulation.customerTotal,
          installmentValue: simulation.installmentValue,
          lastInstallmentValue: simulation.lastInstallmentValue,
        },
  );
  const paymentOptions = effectivePaymentOptions(order).map((o) =>
    canSeeMargin(actor)
      ? o
      : {
          method: o.method,
          installments: o.installments,
          feeBearer: o.feeBearer,
          ...(o.feeBearer === 'CLIENT' ? { cardFeePercent: o.cardFeePercent } : {}),
        },
  );
  const payment = {
    paymentOptions,
    paymentSimulation: paymentSimulations[0] ?? null,
    paymentSimulations,
  };
  if (!canSeeMargin(actor)) {
    const { paymentCardFeePercent: _fee, ...safeRest } = rest;
    return { ...safeRest, ...payment, items: presentedItems };
  }
  const marginValue = order.totalValue.sub(totalCost);
  const marginPercent = order.totalValue.isZero()
    ? null
    : marginValue.mul(100).div(order.totalValue).toDecimalPlaces(2);
  return { ...rest, ...payment, totalCost, marginValue, marginPercent, items: presentedItems };
}
