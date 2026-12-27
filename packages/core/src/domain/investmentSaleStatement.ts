import type { InvestmentDisposalRow } from '../types/database';
import { centsToCsvAmount, toCsv, type CsvColumn } from './csv';
import { formatHoldingMicros } from './holdings';
import { investmentDisposalAmounts, summarizeInvestmentDisposals } from './investmentDisposals';
import { isCashFlowDate } from './planning';

type StatementScope = { ownerId: string; accountId: string | null; year: string };
type StatementSale = InvestmentDisposalRow & ReturnType<typeof investmentDisposalAmounts> & { appliedLotBasis: bigint | null };

function appliedLotBasis(row: InvestmentDisposalRow) {
  const receipt = row.lot_reconciliation;
  if (receipt?.status !== 'applied') return null;
  const basis = row.cost_basis_cents === null ? null : String(row.cost_basis_cents);
  if (receipt.trade_date !== row.trade_date || receipt.currency !== row.currency || receipt.security_name !== row.security_name ||
      receipt.ticker !== row.ticker || receipt.quantity_micros !== String(row.quantity_micros) || receipt.statement_basis_cents !== basis ||
      typeof receipt.selected_basis_cents !== 'string' || !/^\d{1,16}$/.test(receipt.selected_basis_cents)) {
    throw new Error('An applied purchase lot receipt no longer matches the sale. Review its details before exporting.');
  }
  const selected = BigInt(receipt.selected_basis_cents);
  if (basis !== null && selected !== BigInt(basis)) {
    throw new Error('The applied purchase lot basis and the recorded sale basis differ. Review the sale before exporting.');
  }
  return selected;
}

export function investmentSaleStatementYears(rows: readonly InvestmentDisposalRow[]) {
  return [...new Set(rows.filter(({ voided_at, trade_date }) => voided_at === null && isCashFlowDate(trade_date))
    .map(({ trade_date }) => trade_date.slice(0, 4)))].sort().reverse();
}

/** Use the latest active record per sale returned by the owner-only sales RPC. */
export function buildInvestmentSaleStatement(rows: readonly InvestmentDisposalRow[], scope: StatementScope) {
  if (!scope.ownerId || !/^(?!0000)\d{4}$/.test(scope.year)) throw new Error('Choose a calendar year to review.');
  const seen = new Set<string>();
  const groups = new Map<string, StatementSale[]>();
  for (const row of rows) {
    if (row.owner_user_id !== scope.ownerId || (scope.accountId !== null && row.account_id !== scope.accountId) || seen.has(row.id)) {
      throw new Error('Could not verify the recorded sales for this account scope. Refresh and try again.');
    }
    seen.add(row.id);
    if (row.voided_at !== null || row.trade_date.slice(0, 4) !== scope.year) continue;
    const amounts = [row.gross_proceeds_cents, row.selling_fees_cents, ...(row.cost_basis_cents === null ? [] : [row.cost_basis_cents])];
    if (!isCashFlowDate(row.trade_date) || !/^[A-Z]{3}$/.test(row.currency) ||
        !Number.isSafeInteger(row.revision) || row.revision < 1 ||
        !Number.isSafeInteger(row.quantity_micros) || row.quantity_micros <= 0 ||
        amounts.some((amount) => !Number.isSafeInteger(amount) || amount < 0)) {
      throw new Error('A recorded sale has invalid dates or amounts. Review the sale before exporting.');
    }
    const key = JSON.stringify([row.currency, row.account_id]);
    const group = groups.get(key) ?? [];
    group.push({ ...row, ...investmentDisposalAmounts(row), appliedLotBasis: appliedLotBasis(row) });
    groups.set(key, group);
  }

  const results = [...groups.entries()].map(([id, sales]) => {
    sales.sort((a, b) => b.trade_date.localeCompare(a.trade_date) || a.id.localeCompare(b.id));
    const { account_id, account_name, currency } = sales[0]!;
    return {
      id, accountId: account_id, accountName: account_name, currency, sales,
      ...summarizeInvestmentDisposals(sales, currency),
      unknownBasisProceeds: sales.reduce((sum, sale) => sale.gain === null ? sum + sale.netProceeds : sum, 0n),
    };
  }).sort((a, b) => a.currency.localeCompare(b.currency) || a.accountName.localeCompare(b.accountName) || a.accountId.localeCompare(b.accountId));
  return { year: scope.year, groups: results, saleCount: results.reduce((sum, group) => sum + group.sales.length, 0) };
}

const csvColumns: ReadonlyArray<CsvColumn<StatementSale>> = [
  { header: 'Currency', value: (row) => row.currency },
  { header: 'Account', value: (row) => row.account_name },
  { header: 'Account ID', value: (row) => row.account_id },
  { header: 'Trade date', value: (row) => row.trade_date },
  { header: 'Security', value: (row) => row.security_name },
  { header: 'Ticker', value: (row) => row.ticker },
  { header: 'Quantity sold', value: (row) => formatHoldingMicros(row.quantity_micros) },
  { header: 'Gross proceeds', value: (row) => centsToCsvAmount(row.gross_proceeds_cents) },
  { header: 'Selling fees', value: (row) => centsToCsvAmount(row.selling_fees_cents) },
  { header: 'Net proceeds', value: (row) => centsToCsvAmount(row.netProceeds) },
  { header: 'Statement cost basis', value: (row) => row.cost_basis_cents === null ? null : centsToCsvAmount(row.cost_basis_cents) },
  { header: 'Realized gain or loss', value: (row) => row.gain === null ? null : centsToCsvAmount(row.gain) },
  { header: 'Statement basis status', value: (row) => row.cost_basis_cents === null ? 'Unknown' : 'Recorded' },
  { header: 'Purchase lot status', value: (row) => row.lot_reconciliation?.status ?? 'None' },
  { header: 'Applied lot basis (reference)', value: (row) => row.appliedLotBasis === null ? null : centsToCsvAmount(row.appliedLotBasis) },
  { header: 'Sale ID', value: (row) => row.id },
  { header: 'Sale revision', value: (row) => row.revision },
];

export type InvestmentSaleStatement = ReturnType<typeof buildInvestmentSaleStatement>;

/** Export one row per active sale, grouped by currency and account. */
export function investmentSaleStatementCsv(statement: InvestmentSaleStatement) {
  return toCsv(statement.groups.flatMap(({ sales }) => sales), csvColumns);
}
