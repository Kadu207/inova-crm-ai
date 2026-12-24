import { BadRequestException } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client';

/**
 * Money rules for propostas e OS (docs/spec-propostas-os.md).
 * Totals are always computed here, in the backend — the API never accepts
 * a total from the client. All values are Decimal, rounded to cents.
 */

export type MoneyInput = number | string | Prisma.Decimal;

export function money(value: MoneyInput | null | undefined): Prisma.Decimal {
  if (value === null || value === undefined) return new Prisma.Decimal(0);
  // String() first: avoids binary float artifacts from JSON numbers.
  const decimal = value instanceof Prisma.Decimal ? value : new Prisma.Decimal(String(value));
  return decimal.toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
}

function quantity(value: MoneyInput): Prisma.Decimal {
  const decimal = value instanceof Prisma.Decimal ? value : new Prisma.Decimal(String(value));
  return decimal.toDecimalPlaces(3, Prisma.Decimal.ROUND_HALF_UP);
}

export interface ProposalLineInput {
  kind: 'EQUIPMENT' | 'SERVICE' | 'OPTIONAL';
  quantity?: MoneyInput;
  unitValue: MoneyInput;
  unitCost?: MoneyInput | null;
  optionalAccepted?: boolean;
}

export interface ProposalTotals {
  lineTotals: Prisma.Decimal[];
  subtotalEquipment: Prisma.Decimal;
  subtotalServices: Prisma.Decimal;
  optionalsTotal: Prisma.Decimal;
  discountValue: Prisma.Decimal;
  totalValue: Prisma.Decimal;
  totalCost: Prisma.Decimal;
  marginValue: Prisma.Decimal;
}

export function computeProposalTotals(
  items: ProposalLineInput[],
  discountInput: MoneyInput | null | undefined,
): ProposalTotals {
  let subtotalEquipment = new Prisma.Decimal(0);
  let subtotalServices = new Prisma.Decimal(0);
  let optionalsTotal = new Prisma.Decimal(0);
  let totalCost = new Prisma.Decimal(0);
  const lineTotals: Prisma.Decimal[] = [];

  for (const item of items) {
    const qty = quantity(item.quantity ?? 1);
    if (qty.lessThanOrEqualTo(0)) {
      throw new BadRequestException('Quantidade do item deve ser maior que zero');
    }
    const unitValue = money(item.unitValue);
    if (unitValue.lessThan(0)) {
      throw new BadRequestException('Valor unitário do item não pode ser negativo');
    }
    const lineTotal = qty.mul(unitValue).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
    lineTotals.push(lineTotal);

    if (item.kind === 'EQUIPMENT') subtotalEquipment = subtotalEquipment.add(lineTotal);
    if (item.kind === 'SERVICE') subtotalServices = subtotalServices.add(lineTotal);
    if (item.kind === 'OPTIONAL' && item.optionalAccepted) {
      optionalsTotal = optionalsTotal.add(lineTotal);
    }
    // Cost only counts for lines that are part of the sold total.
    const countsInTotal = item.kind !== 'OPTIONAL' || item.optionalAccepted;
    if (countsInTotal && item.unitCost !== null && item.unitCost !== undefined) {
      totalCost = totalCost.add(
        qty.mul(money(item.unitCost)).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP),
      );
    }
  }

  const discountValue = money(discountInput);
  if (discountValue.lessThan(0)) {
    throw new BadRequestException('Desconto não pode ser negativo');
  }
  const base = subtotalEquipment.add(subtotalServices);
  if (discountValue.greaterThan(base)) {
    throw new BadRequestException(
      'Desconto não pode ser maior que o subtotal de equipamentos e serviços',
    );
  }

  const totalValue = base.add(optionalsTotal).sub(discountValue);
  return {
    lineTotals,
    subtotalEquipment,
    subtotalServices,
    optionalsTotal,
    discountValue,
    totalValue,
    totalCost,
    marginValue: totalValue.sub(totalCost),
  };
}

export interface ServiceOrderLineInput {
  kind: 'SERVICE' | 'MATERIAL' | 'EQUIPMENT';
  quantity?: MoneyInput;
  unitValue?: MoneyInput;
  unitCost?: MoneyInput | null;
}

export interface ServiceOrderTotals {
  lineTotals: Prisma.Decimal[];
  laborTotal: Prisma.Decimal;
  materialsTotal: Prisma.Decimal;
  travelValue: Prisma.Decimal;
  subtotal: Prisma.Decimal;
  discountPercent: Prisma.Decimal | null;
  discountValue: Prisma.Decimal;
  totalValue: Prisma.Decimal;
  totalCost: Prisma.Decimal;
  marginValue: Prisma.Decimal;
}

export function computeServiceOrderTotals(
  items: ServiceOrderLineInput[],
  options: {
    travelValue?: MoneyInput | null;
    discountValue?: MoneyInput | null;
    discountPercent?: MoneyInput | null;
  },
): ServiceOrderTotals {
  let laborTotal = new Prisma.Decimal(0);
  let materialsTotal = new Prisma.Decimal(0);
  let totalCost = new Prisma.Decimal(0);
  const lineTotals: Prisma.Decimal[] = [];

  for (const item of items) {
    const qty = quantity(item.quantity ?? 1);
    if (qty.lessThanOrEqualTo(0)) {
      throw new BadRequestException('Quantidade do item deve ser maior que zero');
    }
    const unitValue = money(item.unitValue ?? 0);
    if (unitValue.lessThan(0)) {
      throw new BadRequestException('Valor unitário do item não pode ser negativo');
    }
    // EQUIPMENT lines are the registry of the client's equipment (modelo v2):
    // they never enter the totals, whatever value was typed.
    const lineTotal =
      item.kind === 'EQUIPMENT'
        ? new Prisma.Decimal(0)
        : qty.mul(unitValue).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
    lineTotals.push(lineTotal);
    if (item.kind === 'SERVICE') laborTotal = laborTotal.add(lineTotal);
    if (item.kind === 'MATERIAL') materialsTotal = materialsTotal.add(lineTotal);
    if (item.kind !== 'EQUIPMENT' && item.unitCost !== null && item.unitCost !== undefined) {
      totalCost = totalCost.add(
        qty.mul(money(item.unitCost)).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP),
      );
    }
  }

  const travelValue = money(options.travelValue);
  if (travelValue.lessThan(0)) {
    throw new BadRequestException('Deslocamento não pode ser negativo');
  }
  const subtotal = laborTotal.add(materialsTotal).add(travelValue);

  const hasPercent = options.discountPercent !== null && options.discountPercent !== undefined;
  const hasValue = options.discountValue !== null && options.discountValue !== undefined;
  if (hasPercent && hasValue) {
    throw new BadRequestException('Informe desconto em % ou em R$, não os dois');
  }
  let discountPercent: Prisma.Decimal | null = null;
  let discountValue = new Prisma.Decimal(0);
  if (hasPercent) {
    discountPercent = money(options.discountPercent);
    if (discountPercent.lessThan(0) || discountPercent.greaterThan(100)) {
      throw new BadRequestException('Desconto percentual deve estar entre 0 e 100');
    }
    discountValue = subtotal
      .mul(discountPercent)
      .div(100)
      .toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
  } else if (hasValue) {
    discountValue = money(options.discountValue);
  }
  if (discountValue.lessThan(0)) {
    throw new BadRequestException('Desconto não pode ser negativo');
  }
  if (discountValue.greaterThan(subtotal)) {
    throw new BadRequestException('Desconto não pode ser maior que o subtotal da OS');
  }

  const totalValue = subtotal.sub(discountValue);
  return {
    lineTotals,
    laborTotal,
    materialsTotal,
    travelValue,
    subtotal,
    discountPercent,
    discountValue,
    totalValue,
    totalCost,
    marginValue: totalValue.sub(totalCost),
  };
}
