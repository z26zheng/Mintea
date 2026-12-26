import type { InvestmentDisposalRow, InvestmentHoldingRow, InvestmentOpenLot, InvestmentSaleLotAllocation } from '../types/database';

export type InvestmentDisposalAmounts = Pick<InvestmentDisposalRow, 'gross_proceeds_cents' | 'selling_fees_cents' | 'cost_basis_cents'>;
export type InvestmentDisposalFields = InvestmentDisposalAmounts
  & Pick<InvestmentDisposalRow, 'trade_date' | 'security_name' | 'ticker' | 'quantity_micros' | 'currency'>;

export function isInvestmentSaleHolding(
  sale: Pick<InvestmentDisposalRow, 'account_id' | 'currency' | 'ticker' | 'security_name'>,
  holding: Pick<InvestmentHoldingRow, 'account_id' | 'currency' | 'ticker' | 'name'>,
) {
  const normalize = (value: string) => value.trim().toLowerCase().replace(/\s+/g, ' ');
  return sale.account_id === holding.account_id && sale.currency === holding.currency && (
    sale.ticker && holding.ticker ? normalize(sale.ticker) === normalize(holding.ticker)
      : normalize(sale.security_name) === normalize(holding.name)
  );
}

/** Compare explicit statement allocations against the current open lot evidence. */
export function reviewInvestmentSaleLots(
  sale: Pick<InvestmentDisposalRow, 'trade_date' | 'quantity_micros' | 'cost_basis_cents'>,
  lots: readonly InvestmentOpenLot[],
  allocations: readonly InvestmentSaleLotAllocation[],
) {
  const quantity = (value: number) => Number.isSafeInteger(value) && value > 0;
  const money = (value: number) => Number.isSafeInteger(value) && value >= 0;
  if (!quantity(sale.quantity_micros) || (sale.cost_basis_cents !== null && !money(sale.cost_basis_cents))) return null;
  const byId = new Map(lots.map((lot) => [lot.id, lot]));
  if (byId.size !== lots.length || lots.some((lot) =>
    !quantity(lot.quantity_micros) || !money(lot.purchase_cost_cents) || !money(lot.fees_cents))) return null;

  let soldQuantity = 0n;
  let soldBasis = 0n;
  const seen = new Set<string>();
  const evidence = [];
  for (const allocation of allocations) {
    const lot = byId.get(allocation.lot_id);
    if (!lot || seen.has(lot.id) || lot.purchased_on > sale.trade_date ||
        !quantity(allocation.quantity_micros) || allocation.quantity_micros > lot.quantity_micros ||
        !money(allocation.purchase_cost_cents) || allocation.purchase_cost_cents > lot.purchase_cost_cents ||
        !money(allocation.fees_cents) || allocation.fees_cents > lot.fees_cents) return null;
    if (allocation.quantity_micros === lot.quantity_micros &&
        (allocation.purchase_cost_cents !== lot.purchase_cost_cents || allocation.fees_cents !== lot.fees_cents)) return null;
    seen.add(lot.id);
    soldQuantity += BigInt(allocation.quantity_micros);
    soldBasis += BigInt(allocation.purchase_cost_cents) + BigInt(allocation.fees_cents);
    evidence.push({ lot, allocation });
  }
  const openQuantity = lots.reduce((sum, lot) => sum + BigInt(lot.quantity_micros), 0n);
  const openBasis = lots.reduce((sum, lot) => sum + BigInt(lot.purchase_cost_cents) + BigInt(lot.fees_cents), 0n);
  if (openQuantity > BigInt(Number.MAX_SAFE_INTEGER) || openBasis > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  const unassignedQuantity = BigInt(sale.quantity_micros) - soldQuantity;
  const unassignedBasis = sale.cost_basis_cents === null ? null : BigInt(sale.cost_basis_cents) - soldBasis;
  return {
    evidence, soldQuantity, soldBasis, openQuantity, openBasis, unassignedQuantity, unassignedBasis,
    remainingQuantity: openQuantity - soldQuantity, remainingBasis: openBasis - soldBasis,
    matches: unassignedQuantity === 0n && (unassignedBasis === null || unassignedBasis === 0n),
  };
}

export function investmentDisposalAmounts(row: InvestmentDisposalAmounts) {
  const netProceeds = BigInt(row.gross_proceeds_cents) - BigInt(row.selling_fees_cents);
  const gain = row.cost_basis_cents === null ? null : netProceeds - BigInt(row.cost_basis_cents);
  return { netProceeds, gain };
}

/** Roll up one currency at a time. An unknown basis never enters the gain subtotal. */
export function summarizeInvestmentDisposals(rows: readonly InvestmentDisposalRow[], currency: string) {
  let netProceeds = 0n;
  let knownGain = 0n;
  let knownCount = 0;
  let unknownCount = 0;
  for (const row of rows) {
    if (row.currency !== currency || row.voided_at !== null) continue;
    const amounts = investmentDisposalAmounts(row);
    netProceeds += amounts.netProceeds;
    if (amounts.gain === null) unknownCount++;
    else {
      knownGain += amounts.gain;
      knownCount++;
    }
  }
  return { netProceeds, knownGain: knownCount ? knownGain : null, knownCount, unknownCount };
}
