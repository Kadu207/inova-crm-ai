import { Prisma } from '../generated/prisma/client';
import { Actor, canSeeMargin } from '../common/document-access';
import {
  computePaymentSimulations,
  effectivePaymentOptions,
  maskDocument,
  missingClientFields,
} from '../common/client-data';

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
 * sai. Documento do cliente (spec 072): completo só no detalhe para
 * diretor/gestor/comercial — lista, VIEWER, SUPPORT e página pública
 * recebem mascarado do backend. Simulação de pagamento é calculada aqui;
 * líquido/taxa interna só para comercial (taxa repassada ao cliente é
 * transparente para ele).
 */
export function presentProposal(
  proposal: ProposalWithItems,
  actor: Actor | null,
  options: { list?: boolean } = {},
): Record<string, unknown> {
  const { acceptanceTokenHash: _hash, totalCost, approvalNote, items, ...rest } = proposal;
  const commercial = canSeeMargin(actor);
  const presentedItems = items.map((item) => {
    if (commercial) return item;
    const { unitCost: _unitCost, ...itemRest } = item;
    return itemRest;
  });

  const fullDocument = commercial && !options.list;
  const clientDocument = fullDocument ? rest.clientDocument : maskDocument(rest.clientDocument);
  const company = rest.company
    ? {
        ...rest.company,
        document: fullDocument ? rest.company.document : maskDocument(rest.company.document),
      }
    : rest.company;

  const simulations = computePaymentSimulations(proposal.totalValue, proposal);
  const presentSimulation = (simulation: (typeof simulations)[number]) =>
    commercial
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
        };
  const paymentSimulations = simulations.map(presentSimulation);
  const paymentSimulation = paymentSimulations[0] ?? null;
  const paymentOptions = effectivePaymentOptions(proposal).map((o) =>
    commercial
      ? o
      : {
          method: o.method,
          installments: o.installments,
          feeBearer: o.feeBearer,
          ...(o.feeBearer === 'CLIENT' ? { cardFeePercent: o.cardFeePercent } : {}),
        },
  );
  const base = {
    ...rest,
    clientDocument,
    company,
    paymentOptions,
    paymentSimulation,
    paymentSimulations,
    missingClientFields: missingClientFields(proposal),
    items: presentedItems,
  };
  if (!commercial) {
    return base;
  }
  const marginValue = proposal.totalValue.sub(totalCost);
  const marginPercent = proposal.totalValue.isZero()
    ? null
    : marginValue.mul(100).div(proposal.totalValue).toDecimalPlaces(2);
  return { ...base, approvalNote, totalCost, marginValue, marginPercent };
}
