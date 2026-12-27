import { csvAmountHeaderCurrency, csvCurrencySymbolsMatch, matchesCsvAmountHeader, type CsvAmountFormat } from '@mintea/core/domain/csvImport';
import { csvDecimal, csvNumberFormat, type CsvNumberChoice } from '@mintea/core/domain/csvNumbers';
import { formatExactMoney } from '@mintea/core/domain/money';
import type { AccountRow, HoldingAssetClass, InvestmentHoldingPriceRow, InvestmentHoldingRow, InvestmentOpenLot, InvestmentOpenLotPosition } from '../types/database';

export const HOLDING_ASSET_CLASSES: { value: HoldingAssetClass; label: string }[] = [
  { value: 'stock', label: 'Stocks' },
  { value: 'fund', label: 'Funds & ETFs' },
  { value: 'bond', label: 'Bonds' },
  { value: 'cash', label: 'Cash' },
  { value: 'crypto', label: 'Crypto' },
  { value: 'other', label: 'Other' },
];

export const STALE_HOLDING_PRICE_DAYS = 30;
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);
const MICROS = 1_000_000n;
const MICROS_PRODUCT_PER_CENT = 10_000_000_000n;
const DAY_MS = 86_400_000;

/** Parse a nonnegative, six-decimal financial input without arithmetic on floats. */
export function parseHoldingMicros(value: string): number | null {
  return parseHoldingDecimal(value, 6);
}

export function parseHoldingCents(value: string): number | null {
  return parseHoldingDecimal(value, 2);
}

function parseHoldingDecimal(value: string, places: number): number | null {
  const trimmed = value.trim();
  if (trimmed.length > 32) return null;
  const match = /^(\d{1,3}(?:,\d{3})+|\d*)(?:\.(\d*))?$/.exec(trimmed);
  if (!match || !(match[1] || match[2])) return null;
  if ((match[2]?.length ?? 0) > places) return null;
  const whole = BigInt((match[1] ?? '').replace(/,/g, '') || '0');
  const fraction = BigInt((match[2] ?? '').padEnd(places, '0'));
  const result = whole * 10n ** BigInt(places) + fraction;
  return result <= MAX_SAFE ? Number(result) : null;
}

export function formatHoldingMicros(value: number): string {
  const micros = BigInt(value);
  const whole = micros / MICROS;
  const decimals = String(micros % MICROS).padStart(6, '0').replace(/0+$/, '');
  return decimals ? `${whole}.${decimals}` : String(whole);
}

export const formatHoldingMoney = formatExactMoney;

/** Multiply first and round only the resulting position value, once, to cents. */
export function holdingValueCents(quantityMicros: number, unitPriceMicros: number): number {
  if (!Number.isSafeInteger(quantityMicros) || quantityMicros <= 0 ||
      !Number.isSafeInteger(unitPriceMicros) || unitPriceMicros < 0) {
    throw new RangeError('Enter a positive quantity and a nonnegative price.');
  }
  const product = BigInt(quantityMicros) * BigInt(unitPriceMicros);
  const cents = (product + MICROS_PRODUCT_PER_CENT / 2n) / MICROS_PRODUCT_PER_CENT;
  if (cents > MAX_SAFE) throw new RangeError('The position value exceeds the supported amount.');
  return Number(cents);
}

export const MAX_INVESTMENT_OPEN_LOTS = 100;

/** Compare dated purchase evidence without supplying a missing holding basis. */
export function summarizeInvestmentOpenLots(
  position: InvestmentOpenLotPosition,
  lots: readonly InvestmentOpenLot[],
  reviewedPosition?: InvestmentOpenLotPosition,
) {
  let quantity = 0n;
  let purchaseCost = 0n;
  let fees = 0n;
  for (const lot of lots) {
    if (!Number.isSafeInteger(lot.quantity_micros) || lot.quantity_micros <= 0 ||
        !Number.isSafeInteger(lot.purchase_cost_cents) || lot.purchase_cost_cents < 0 ||
        !Number.isSafeInteger(lot.fees_cents) || lot.fees_cents < 0) return null;
    quantity += BigInt(lot.quantity_micros);
    purchaseCost += BigInt(lot.purchase_cost_cents);
    fees += BigInt(lot.fees_cents);
  }
  const cost = purchaseCost + fees;
  if (quantity > MAX_SAFE || cost > MAX_SAFE || lots.length > MAX_INVESTMENT_OPEN_LOTS) return null;
  const quantityMicros = Number(quantity);
  const costCents = Number(cost);
  return {
    quantityMicros, costCents, purchaseCostCents: Number(purchaseCost), feesCents: Number(fees),
    quantityDifferenceMicros: quantityMicros - position.quantity_micros,
    costDifferenceCents: position.cost_basis_cents === null ? null : costCents - position.cost_basis_cents,
    holdingChanged: reviewedPosition !== undefined && (
      position.name !== reviewedPosition.name || position.ticker !== reviewedPosition.ticker || position.currency !== reviewedPosition.currency ||
      position.asset_class !== reviewedPosition.asset_class || position.quantity_micros !== reviewedPosition.quantity_micros ||
      position.cost_basis_cents !== reviewedPosition.cost_basis_cents
    ),
  };
}

export function daysSinceHoldingPrice(asOf: string, today: string): number {
  return Math.max(0, Math.floor((Date.parse(today) - Date.parse(asOf)) / DAY_MS));
}

export function summarizeHoldingPriceHistory(rows: readonly InvestmentHoldingPriceRow[], position: Pick<InvestmentHoldingRow, 'id' | 'currency'>) {
  const observations = rows.filter(({ holding_id, currency }) => holding_id === position.id && currency === position.currency)
    .map((row) => ({
      ...row,
      valueCents: row.quantity_micros === null ? null : holdingValueCents(row.quantity_micros, row.unit_price_micros),
    }))
    .sort((a, b) => b.price_as_of.localeCompare(a.price_as_of));
  const plotted = observations.slice(0, 24).reverse();
  const first = plotted[0];
  const latest = plotted.at(-1);
  const changeMicros = first && latest && plotted.length > 1 ? latest.unit_price_micros - first.unit_price_micros : null;
  const changeRatio = changeMicros !== null && first && first.unit_price_micros > 0 ? changeMicros / first.unit_price_micros : null;
  return { observations, plotted, first, latest, changeMicros, changeRatio };
}

export type HoldingMoverObservation = InvestmentHoldingPriceRow & { valueCents: number | null };
type HoldingMoverEvidence = {
  holding: InvestmentHoldingRow;
  opening: HoldingMoverObservation | null;
  closing: HoldingMoverObservation | null;
};
export type HoldingMover = HoldingMoverEvidence & (
  | { kind: 'comparable'; changeCents: number; quantityCents: bigint; priceCents: bigint; roundingCents: bigint }
  | { kind: 'coverage'; closingValueCents: number }
  | { kind: 'unknown' }
);

/** Add only actual dated observations. Today's holding quantity never supplies a missing historical quantity. */
export function indexHoldingMoverHistory(
  holdings: readonly InvestmentHoldingRow[], rows: readonly InvestmentHoldingPriceRow[], today: string,
) {
  const positions = new Map(holdings.map((holding) => [holding.id, { holding, readings: new Map<string, HoldingMoverObservation>(), firstValued: null as string | null }]));
  const dates = new Map<string, { observed: number; valued: Set<string> }>();
  for (const row of rows) {
    const position = positions.get(row.holding_id);
    if (!position || usableHoldingPriceAge(row.price_as_of, today) === null) continue;
    if (position.readings.has(row.price_as_of)) throw new Error('A position has conflicting observations on the same date.');
    let valueCents: number | null = null;
    if (row.currency === position.holding.currency && row.quantity_micros !== null) {
      try { valueCents = holdingValueCents(row.quantity_micros, row.unit_price_micros); }
      catch (error) { if (!(error instanceof RangeError)) throw error; }
    }
    position.readings.set(row.price_as_of, { ...row, valueCents });
    const date = dates.get(row.price_as_of) ?? { observed: 0, valued: new Set<string>() };
    date.observed++;
    if (valueCents !== null) {
      date.valued.add(row.holding_id);
      if (position.firstValued === null || row.price_as_of < position.firstValued) position.firstValued = row.price_as_of;
    }
    dates.set(row.price_as_of, date);
  }
  const sorted = [...dates].sort(([a], [b]) => b.localeCompare(a));
  // Start with the newest pair that can explain a real position change.
  let suggested: { start: string; end: string } | null = null;
  const latestDates = new Map<string, string>();
  for (const [date, { valued }] of sorted) {
    for (const id of valued) {
      const end = latestDates.get(id);
      if (!end) latestDates.set(id, date);
      else if (!suggested || end > suggested.end) suggested = { start: date, end };
    }
  }
  if (!suggested && sorted[0] && sorted[1]) suggested = { start: sorted[1][0], end: sorted[0][0] };
  return {
    positions,
    dates: sorted.map(([date, { observed, valued }]) => ({ date, observed, valued: valued.size })),
    suggested,
  };
}

export type HoldingMoverHistory = ReturnType<typeof indexHoldingMoverHistory>;

function roundHoldingChange(product: bigint) {
  const cents = ((product < 0n ? -product : product) + MICROS_PRODUCT_PER_CENT / 2n) / MICROS_PRODUCT_PER_CENT;
  return product < 0n ? -cents : cents;
}

/** Price effect applies the unit-price change to closing quantity. Quantity effect
 * values the unit change at the opening price. Displayed effects round to cents. */
export function compareHoldingMovers(history: HoldingMoverHistory, start: string, end: string) {
  if (start >= end || !history.dates.some(({ date }) => date === start) || !history.dates.some(({ date }) => date === end)) return null;
  const movers: Extract<HoldingMover, { kind: 'comparable' }>[] = [];
  const coverage: Extract<HoldingMover, { kind: 'coverage' }>[] = [];
  const unknown: Extract<HoldingMover, { kind: 'unknown' }>[] = [];
  let openingCents = 0n;
  let closingCents = 0n;
  let quantityCents = 0n;
  let priceCents = 0n;
  let roundingCents = 0n;
  let newCoverageCents = 0n;
  for (const { holding, readings, firstValued } of history.positions.values()) {
    const opening = readings.get(start) ?? null;
    const closing = readings.get(end) ?? null;
    const evidence = { holding, opening, closing };
    if (opening && opening.valueCents !== null && closing && closing.valueCents !== null) {
      const changeCents = closing.valueCents - opening.valueCents;
      const openingQty = BigInt(opening.quantity_micros!);
      const closingQty = BigInt(closing.quantity_micros!);
      const openingPrice = BigInt(opening.unit_price_micros);
      const closingPrice = BigInt(closing.unit_price_micros);
      const quantity = roundHoldingChange((closingQty - openingQty) * openingPrice);
      const price = roundHoldingChange(closingQty * (closingPrice - openingPrice));
      const rounding = BigInt(changeCents) - quantity - price;
      openingCents += BigInt(opening.valueCents);
      closingCents += BigInt(closing.valueCents);
      quantityCents += quantity;
      priceCents += price;
      roundingCents += rounding;
      movers.push({ ...evidence, kind: 'comparable', changeCents, quantityCents: quantity, priceCents: price, roundingCents: rounding });
    } else if (closing && closing.valueCents !== null && firstValued && firstValued > start) {
      newCoverageCents += BigInt(closing.valueCents);
      coverage.push({ ...evidence, kind: 'coverage', closingValueCents: closing.valueCents });
    } else unknown.push({ ...evidence, kind: 'unknown' });
  }
  const byName = (a: HoldingMover, b: HoldingMover) => a.holding.name.localeCompare(b.holding.name) || a.holding.id.localeCompare(b.holding.id);
  movers.sort((a, b) => Math.abs(b.changeCents) - Math.abs(a.changeCents) || byName(a, b));
  coverage.sort((a, b) => b.closingValueCents - a.closingValueCents || byName(a, b));
  unknown.sort(byName);
  return { movers, coverage, unknown, openingCents, closingCents, changeCents: closingCents - openingCents,
    quantityCents, priceCents, roundingCents, newCoverageCents };
}

function totalCents(values: number[]) {
  const total = values.reduce((sum, cents) => sum + BigInt(cents), 0n);
  if (total > MAX_SAFE || total < -MAX_SAFE) throw new RangeError('The combined value exceeds the supported amount.');
  return Number(total);
}

export function visibleInvestmentAccounts(accounts: AccountRow[]): AccountRow[] {
  return accounts.filter((account) => account.type === 'investment' && !account.deleted_at && !account.is_hidden);
}

export type ValuedHolding = InvestmentHoldingRow & {
  valueCents: number;
  gainCents: number | null;
  priceAgeDays: number | null;
};

/** Group matching entered names and tickers without assuming an exchange or security catalog. */
export function holdingConcentrationKey(position: Pick<InvestmentHoldingRow, 'id' | 'asset_class' | 'currency' | 'name' | 'ticker'>) {
  const ticker = position.ticker?.trim().toUpperCase();
  const name = position.name.trim().replace(/\s+/g, ' ').toLowerCase();
  return ticker ? JSON.stringify([position.currency, position.asset_class, ticker, name]) : position.id;
}

export function summarizeInvestmentHoldings(
  accounts: AccountRow[],
  holdings: InvestmentHoldingRow[],
  currency: string,
  today: string,
) {
  const investmentAccounts = visibleInvestmentAccounts(accounts);
  const ids = new Set(investmentAccounts.map((account) => account.id));
  const positions: ValuedHolding[] = holdings
    .filter((row) => row.currency === currency && ids.has(row.account_id))
    .map((row) => {
      const valueCents = holdingValueCents(row.quantity_micros, row.unit_price_micros);
      const priceAgeDays = usableHoldingPriceAge(row.price_as_of, today);
      return {
        ...row,
        valueCents,
        gainCents: priceAgeDays === null || row.cost_basis_cents === null ? null : valueCents - row.cost_basis_cents,
        priceAgeDays,
      };
    }).sort((a, b) => Number(a.priceAgeDays === null) - Number(b.priceAgeDays === null)
      || b.valueCents - a.valueCents || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  const priced = positions.filter((position) => position.priceAgeDays !== null);
  const currentValueCents = totalCents(priced.map((position) => position.valueCents));
  const known = priced.filter((position) => position.cost_basis_cents !== null);
  const knownBasisCents = known.length ? totalCents(known.map((position) => position.cost_basis_cents!)) : null;
  const knownValueCents = totalCents(known.map((position) => position.valueCents));
  const knownGainCents = knownBasisCents === null ? null : knownValueCents - knownBasisCents;
  let largestGain: ValuedHolding | null = null;
  let largestLoss: ValuedHolding | null = null;
  for (const position of known) {
    const gain = position.gainCents!;
    if (gain > (largestGain?.gainCents ?? 0)) largestGain = position;
    if (gain < (largestLoss?.gainCents ?? 0)) largestLoss = position;
  }
  const ratio = (cents: number) => currentValueCents > 0 ? cents / currentValueCents : 0;

  const byAccount = new Map<string, ValuedHolding[]>();
  const bySecurity = new Map<string, ValuedHolding[]>();
  for (const position of positions) {
    const accountPositions = byAccount.get(position.account_id);
    if (accountPositions) accountPositions.push(position);
    else byAccount.set(position.account_id, [position]);
  }
  for (const position of priced) {
    const key = holdingConcentrationKey(position);
    const matchingPositions = bySecurity.get(key);
    if (matchingPositions) matchingPositions.push(position);
    else bySecurity.set(key, [position]);
  }

  const concentration = [...bySecurity].flatMap(([key, group]) => {
    const first = group[0]!;
    const cents = totalCents(group.map((position) => position.valueCents));
    return cents > 0 ? [{
      key, name: first.name, ticker: first.ticker, label: first.ticker ? `${first.name} (${first.ticker})` : first.name,
      cents, ratio: ratio(cents), positionCount: group.length,
    }] : [];
  }).sort((a, b) => b.cents - a.cents || a.name.localeCompare(b.name) || a.key.localeCompare(b.key));

  const allocation = HOLDING_ASSET_CLASSES.map(({ value, label }) => {
    const classPositions = priced.filter((position) => position.asset_class === value);
    const cents = totalCents(classPositions.map((position) => position.valueCents));
    return { assetClass: value, label, cents, ratio: ratio(cents), positionCount: classPositions.length };
  }).filter((item) => item.cents > 0).sort((a, b) => b.cents - a.cents);

  const coverage = investmentAccounts.flatMap((account) => {
    const accountPositions = byAccount.get(account.id) ?? [];
    const matchingCurrency = account.currency === currency;
    if (!matchingCurrency && accountPositions.length === 0) return [];
    const pricedPositions = accountPositions.filter((position) => position.priceAgeDays !== null);
    const recordedCents = totalCents(pricedPositions.map((position) => position.valueCents));
    const balanceCents = matchingCurrency ? account.current_balance_cents : null;
    const comparable = (accountPositions.length === 0 || pricedPositions.length > 0) && balanceCents !== null && balanceCents > 0;
    return [{
      account,
      positions: accountPositions,
      pricedPositionCount: pricedPositions.length,
      recordedCents,
      balanceCents,
      coverageRatio: comparable ? recordedCents / balanceCents : null,
      balanceGapCents: comparable ? balanceCents - recordedCents : null,
    }];
  });

  return {
    positions,
    pricedPositionCount: priced.length,
    currentValueCents,
    allocation,
    concentration,
    topThreeRatio: ratio(totalCents(concentration.slice(0, 3).map((item) => item.cents))),
    coverage,
    staleCount: priced.filter((position) => (position.priceAgeDays ?? 0) > STALE_HOLDING_PRICE_DAYS).length,
    knownBasisCount: known.length,
    knownBasisCents,
    knownValueCents,
    knownValueRatio: currentValueCents > 0 ? ratio(knownValueCents) : null,
    knownGainCents,
    knownGainRatio: knownBasisCents && knownGainCents !== null ? knownGainCents / knownBasisCents : null,
    largestGain,
    largestLoss,
  };
}

type ExposureGroup = {
  key: string;
  label: string;
  detail?: string;
  cents: number;
  ratio: number;
  accountCount: number;
  positionIds: string[];
};

function holdingPriceDate(date: string) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || date.startsWith('0000-')) return null;
  const timestamp = Date.parse(date);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === date ? timestamp : null;
}

function usableHoldingPriceAge(date: string, today: string) {
  const priceDate = holdingPriceDate(date);
  const reportingDate = holdingPriceDate(today);
  return priceDate === null || reportingDate === null || priceDate > reportingDate
    ? null : (reportingDate - priceDate) / DAY_MS;
}

export const MAX_HOLDING_IMPORT_ROWS = 250;
export const MAX_HOLDING_IMPORT_COLUMNS = 40;
export const HOLDING_IMPORT_TEMPLATE = 'Name,Ticker,Asset class,Quantity,Unit price,Price date,Total cost basis,Currency\r\n';

export const HOLDING_IMPORT_FIELDS = [
  { key: 'name', label: 'Name', required: true, headers: ['name', 'holding name', 'security name', 'security', 'description'] },
  { key: 'ticker', label: 'Ticker', required: false, headers: ['ticker', 'symbol', 'ticker symbol'] },
  { key: 'asset_class', label: 'Asset class', required: true, headers: ['asset class', 'security type', 'asset type'] },
  { key: 'quantity_micros', label: 'Quantity', required: true, headers: ['quantity', 'shares', 'units', 'shares held'] },
  { key: 'unit_price_micros', label: 'Unit price', required: true, headers: ['unit price', 'price', 'price per share', 'price per unit'] },
  { key: 'price_as_of', label: 'Price date', required: true, headers: ['price date', 'price as of', 'valuation date', 'as of date', 'date'] },
  { key: 'cost_basis_cents', label: 'Total cost basis', required: false, headers: ['total cost basis', 'cost basis', 'total cost'] },
  { key: 'currency', label: 'Currency', required: false, headers: ['currency', 'currency code', 'price currency'] },
] as const;

export type HoldingImportField = (typeof HOLDING_IMPORT_FIELDS)[number]['key'];
export type HoldingImportMapping = Partial<Record<HoldingImportField, number>>;
export type HoldingImportRow = Pick<InvestmentHoldingRow, HoldingImportField> & { line: number };
export type HoldingImportStatus = 'ready' | 'existing' | 'account_match' | 'file_match' | 'repeated';
export type HoldingImportReview = {
  rows: { line: number; status: HoldingImportStatus }[];
  revision: string;
  insertedCount: number;
  changed: boolean;
  replayed: boolean;
};

type HoldingImportGrid = { grid: string[][]; lines: number[] };
const assetClassAliases: Record<string, HoldingAssetClass> = {
  stock: 'stock', stocks: 'stock', equity: 'stock', equities: 'stock',
  fund: 'fund', funds: 'fund', etf: 'fund', etfs: 'fund', 'mutual fund': 'fund', 'funds & etfs': 'fund',
  bond: 'bond', bonds: 'bond', 'fixed income': 'bond', cash: 'cash',
  crypto: 'crypto', cryptocurrency: 'crypto', other: 'other',
};

export function detectHoldingImportColumns(header: readonly string[]): HoldingImportMapping {
  const normalized = header.map((cell) => cell.trim().toLowerCase().replace(/[\s_-]+/g, ' '));
  const mapping: HoldingImportMapping = {};
  for (const field of HOLDING_IMPORT_FIELDS) {
    const monetary = field.key === 'unit_price_micros' || field.key === 'cost_basis_cents';
    const matches = normalized.flatMap((cell, index) => {
      const match = monetary ? matchesCsvAmountHeader(header[index]!, field.headers) : field.headers.some((alias) => cell === alias);
      return match ? [index] : [];
    });
    if (matches.length === 1) mapping[field.key] = matches[0];
  }
  return mapping;
}

export function prepareHoldingImport(
  source: HoldingImportGrid, mapping: HoldingImportMapping, currency: string, today: string, format?: CsvAmountFormat,
) {
  const [headers, ...data] = source.grid;
  const rows: HoldingImportRow[] = [];
  const issues: { line: number; message: string }[] = [];
  const fail = (problem: string, choice: CsvNumberChoice | null = null) => ({ rows, issues, problem, choice });
  if (!headers || !data.length) return fail('Choose a CSV with a header and at least one holding.');
  if (data.length > MAX_HOLDING_IMPORT_ROWS || headers.length > MAX_HOLDING_IMPORT_COLUMNS) {
    return fail(`Choose a CSV with up to ${MAX_HOLDING_IMPORT_ROWS} holdings and ${MAX_HOLDING_IMPORT_COLUMNS} columns.`);
  }
  if (!/^[A-Z]{3}$/.test(currency) || holdingPriceDate(today) === null) return fail('Choose an available investment account and reporting date.');
  const missing = HOLDING_IMPORT_FIELDS.filter(({ key, required }) => required && mapping[key] === undefined).map(({ label }) => label);
  if (missing.length) return fail(`Assign the required columns: ${missing.join(', ')}.`);
  const indices = Object.values(mapping);
  if (indices.some((index) => !Number.isInteger(index) || index < 0 || index >= headers.length) || new Set(indices).size !== indices.length) {
    return fail('Assign a different CSV column to each field.');
  }

  const mismatchedAmounts = HOLDING_IMPORT_FIELDS.flatMap(({ key, label, headers: aliases }) => {
    const column = mapping[key];
    if (column === undefined || (key !== 'unit_price_micros' && key !== 'cost_basis_cents')) return [];
    const { labels, symbols } = csvAmountHeaderCurrency(headers[column]!, aliases);
    return labels.some((code) => code !== currency) || !csvCurrencySymbolsMatch(symbols, currency) ? [{ key, label }] : [];
  });

  const numericColumns = HOLDING_IMPORT_FIELDS.filter(({ key }) =>
    (key === 'quantity_micros' || key === 'unit_price_micros' || key === 'cost_basis_cents') && mapping[key] !== undefined);
  const { choice, detected } = csvNumberFormat(data.flatMap((cells, index) => numericColumns.map(({ key, label }) => ({
    field: label.toLowerCase(), raw: cells[mapping[key]!] ?? '', line: source.lines[index + 1] ?? index + 2,
  }))));
  if (choice && !format) {
    issues.push({ line: choice.line, message: 'Choose the number format for ' + choice.field + '.' });
    return fail('Choose the number format before reviewing this file.', choice);
  }
  const number = (raw: string) => csvDecimal(raw, format ?? detected) ?? '';
  data.forEach((cells, index) => {
    const line = source.lines[index + 1] ?? index + 2;
    const cell = (key: HoldingImportField) => (cells[mapping[key] ?? -1] ?? '').trim();
    const name = cell('name').replace(/\s+/g, ' ').normalize('NFC');
    const ticker = cell('ticker').toUpperCase() || null;
    const asset = cell('asset_class').toLowerCase().replace(/\s+/g, ' ');
    const asset_class = Object.hasOwn(assetClassAliases, asset) ? assetClassAliases[asset] : undefined;
    const quantity_micros = parseHoldingMicros(number(cell('quantity_micros')));
    const unit_price_micros = parseHoldingMicros(number(cell('unit_price_micros')));
    const price_as_of = cell('price_as_of');
    const basis = cell('cost_basis_cents');
    const cost_basis_cents = basis ? parseHoldingDecimal(number(basis), 2) : null;
    const rowCurrency = cell('currency').toUpperCase() || currency;
    const mismatchedAmount = mismatchedAmounts.find(({ key }) => cell(key) !== '');
    let message: string | null = null;
    if (cells.length !== headers.length) message = 'Use the same number of columns as the header.';
    else if (!name || [...name].length > 80 || /[\x00-\x1f\x7f]/.test(name)) message = 'Enter a name of up to 80 characters.';
    else if (ticker && !/^[A-Z0-9][A-Z0-9.:/-]{0,15}$/.test(ticker)) message = 'Use a ticker of up to 16 letters, digits, or market punctuation.';
    else if (!asset_class) message = 'Choose stock, fund, bond, cash, crypto, or other as the asset class.';
    else if (rowCurrency !== currency) message = `Use the account currency, ${currency}, for every row.`;
    else if (mismatchedAmount) message = `The ${mismatchedAmount.label.toLowerCase()} column must use the account currency, ${currency}.`;
    else if (!quantity_micros) message = 'Enter a positive quantity with up to six decimal places.';
    else if (unit_price_micros === null) message = 'Enter a unit price of zero or more with up to six decimal places.';
    else if (holdingPriceDate(price_as_of) === null || price_as_of > today) message = 'Enter a price date through today using YYYY-MM-DD.';
    else if (basis && cost_basis_cents === null) message = 'Enter total cost basis with up to two decimal places, or leave it blank.';

    if (message || !asset_class || !quantity_micros || unit_price_micros === null) {
      issues.push({ line, message: message ?? 'Review this holding.' });
      return;
    }
    try {
      holdingValueCents(quantity_micros, unit_price_micros);
      rows.push({ line, name, ticker, asset_class, currency, quantity_micros, unit_price_micros, price_as_of, cost_basis_cents });
    } catch {
      issues.push({ line, message: 'The position value exceeds the supported amount.' });
    }
  });
  return { rows, issues, problem: null, choice };
}

function groupHoldings<T>(positions: readonly T[], keyOf: (position: T) => string | null) {
  const groups = new Map<string, T[]>();
  for (const position of positions) {
    const key = keyOf(position);
    if (key === null) continue;
    const current = groups.get(key);
    if (current) current.push(position);
    else groups.set(key, [position]);
  }
  return groups;
}

/** Exposure describes only dated manual entries in the selected currency and account scope. */
export function summarizeHoldingExposure(
  accounts: AccountRow[],
  positions: readonly ValuedHolding[],
  enteredHoldings: readonly InvestmentHoldingRow[],
  currency: string,
  today: string,
) {
  const activeAccounts = visibleInvestmentAccounts(accounts);
  const accountIds = new Set(activeAccounts.map(({ id }) => id));
  const inScope = positions.filter((row) => row.currency === currency && accountIds.has(row.account_id));
  const eligible = inScope.flatMap((row) => {
    const age = usableHoldingPriceAge(row.price_as_of, today);
    if (age === null || !Number.isSafeInteger(row.valueCents) || row.valueCents < 0) return [];
    return [{ row, recent: age <= STALE_HOLDING_PRICE_DAYS }];
  });
  const valued = eligible.map(({ row }) => row).filter(({ valueCents }) => valueCents > 0);
  const total = totalCents(valued.map(({ valueCents }) => valueCents));
  const share = (cents: number) => total > 0 ? cents / total : 0;
  const measure = (key: string, label: string, rows: readonly ValuedHolding[], detail?: string): ExposureGroup => {
    const cents = totalCents(rows.map(({ valueCents }) => valueCents));
    return { key, label, detail, cents, ratio: share(cents), accountCount: new Set(rows.map(({ account_id }) => account_id)).size,
      positionIds: rows.map(({ id }) => id) };
  };
  const sort = (a: ExposureGroup, b: ExposureGroup) => b.cents - a.cents || a.label.localeCompare(b.label) || a.key.localeCompare(b.key);
  const securityPositions = groupHoldings(valued.filter(({ asset_class }) => asset_class !== 'cash'),
    (row) => `security:${holdingConcentrationKey(row)}`);
  const securities = [...securityPositions]
    .map(([key, rows]) => measure(key, rows[0]!.name, rows, rows[0]!.ticker ?? undefined)).sort(sort);
  const allocation = HOLDING_ASSET_CLASSES.map(({ value: assetClass, label }) => ({
    ...measure(`asset:${assetClass}`, label, valued.filter(({ asset_class }) => asset_class === assetClass)), assetClass,
  })).filter(({ cents }) => cents > 0).sort(sort);
  const byAccount = groupHoldings(valued, ({ account_id }) => account_id);
  const accountShares = activeAccounts.flatMap((account) => {
    const rows = byAccount.get(account.id) ?? [];
    if (!rows.length && account.currency !== currency) return [];
    return {
      ...measure(`account:${account.id}`, account.name, rows),
      balanceCents: account.currency === currency && Number.isSafeInteger(account.current_balance_cents)
        ? account.current_balance_cents : null,
      balanceCurrency: account.currency,
    };
  }).sort(sort);

  const overlaps = securities.filter(({ accountCount }) => accountCount > 1);
  const overlapCents = totalCents(overlaps.map(({ cents }) => cents));
  const accountLabels = new Map(activeAccounts.map(({ id, name }) => [id, name]));
  const overlapAccounts = new Map(overlaps.map(({ key }) => [
    key,
    [...groupHoldings(securityPositions.get(key)!, ({ account_id }) => account_id)]
      .map(([accountId, rows]) => measure(`overlap:${JSON.stringify([key, accountId])}`, accountLabels.get(accountId)!, rows))
      .sort(sort),
  ]));
  const symbol = (row: InvestmentHoldingRow) => row.asset_class !== 'cash' ? row.ticker?.trim().toUpperCase() || null : null;
  const aliases = [...groupHoldings(inScope, symbol)].flatMap(([ticker, rows]) => {
    if (new Set(rows.map(holdingConcentrationKey)).size < 2) return [];
    return [{
      ticker, key: `ticker:${ticker}`, positionIds: rows.map(({ id }) => id),
      accountCount: new Set(rows.map(({ account_id }) => account_id)).size,
    }];
  }).sort((a, b) => a.ticker.localeCompare(b.ticker));
  const otherCurrencies = enteredHoldings.filter((row) => accountIds.has(row.account_id) && row.currency !== currency);
  const byCurrency = [...groupHoldings(otherCurrencies, ({ currency: unit }) => unit)].map(([unit, rows]) => ({
    currency: unit, count: rows.length,
  })).sort((a, b) => a.currency.localeCompare(b.currency));
  const displayedSymbols = new Set(inScope.map(symbol).filter((ticker) => ticker !== null));
  const currencyOverlap = [...groupHoldings(otherCurrencies, symbol)].flatMap(([ticker, rows]) => displayedSymbols.has(ticker) ? [{
    ticker, currencies: [...new Set(rows.map((row) => row.currency))].sort(),
  }] : []).sort((a, b) => a.ticker.localeCompare(b.ticker));

  const recentValue = totalCents(eligible.filter(({ recent }) => recent).map(({ row }) => row.valueCents));
  const dates = eligible.map(({ row }) => row.price_as_of).sort();
  const staleIds = eligible.filter(({ recent }) => !recent).map(({ row }) => row.id);
  const zeroPriceIds = eligible.filter(({ row }) => row.unit_price_micros === 0).map(({ row }) => row.id);
  const excludedIds = new Set(inScope.map(({ id }) => id));
  for (const { row } of eligible) excludedIds.delete(row.id);
  const positiveBalances = accountShares.filter((account) => (account.balanceCents ?? 0) > 0);
  const contributors = new Map([
    ...[...securities, ...allocation, ...accountShares, ...aliases].map(({ key, positionIds }) => [key, positionIds] as const),
    ...[...overlapAccounts.values()].flatMap((groups) => groups.map(({ key, positionIds }) => [key, positionIds] as const)),
    ['price:older', staleIds], ['price:zero', zeroPriceIds], ['price:excluded', [...excludedIds]],
  ]);
  return {
    total, securities, allocation, accountShares, overlaps, overlapAccounts, overlapCents, overlapRatio: share(overlapCents),
    aliases, byCurrency, currencyOverlap, contributors,
    topThreeRatio: share(totalCents(securities.slice(0, 3).map(({ cents }) => cents))),
    cash: allocation.find(({ assetClass }) => assetClass === 'cash'),
    hasCashEntries: eligible.some(({ row }) => row.asset_class === 'cash'),
    dates: { oldest: dates[0], newest: dates.at(-1), recentRatio: total > 0 ? share(recentValue) : null, staleIds, zeroPriceIds, excludedIds: [...excludedIds] },
    accountsWithoutValue: positiveBalances.filter(({ cents }) => cents === 0).length,
    accountsAboveBalance: positiveBalances.filter(({ cents, balanceCents }) => cents > balanceCents!).length,
  };
}

type HoldingAllocation = { assetClass: HoldingAssetClass; cents: number };
type HoldingTargetWeights = Partial<Record<HoldingAssetClass, number>>;
export const HOLDING_TARGET_TOTAL = 10_000;

/** Split a whole amount exactly, assigning leftover units by largest remainder. */
function apportionHoldingAmount(total: bigint, weights: readonly bigint[], denominator: bigint) {
  const portions = weights.map((weight, index) => {
    const product = total * weight;
    return { index, amount: product / denominator, remainder: product % denominator };
  });
  const left = Number(total - portions.reduce((sum, part) => sum + part.amount, 0n));
  const priority = [...portions].sort((a, b) => a.remainder === b.remainder ? a.index - b.index : a.remainder > b.remainder ? -1 : 1);
  for (const part of priority.slice(0, left)) part.amount += 1n;
  return portions.map(({ amount }) => Number(amount));
}

function enteredAllocation(allocation: readonly HoldingAllocation[]) {
  const byClass = new Map(allocation.map(({ assetClass, cents }) => [assetClass, cents]));
  if (byClass.size !== allocation.length || allocation.some(({ assetClass, cents }) =>
    !HOLDING_ASSET_CLASSES.some(({ value }) => value === assetClass) || !Number.isSafeInteger(cents) || cents < 0,
  )) return null;
  const amounts = HOLDING_ASSET_CLASSES.map(({ value }) => BigInt(byClass.get(value) ?? 0));
  const total = amounts.reduce((sum, cents) => sum + cents, 0n);
  return total > 0n && total <= MAX_SAFE ? { amounts, total } : null;
}

/** Express the entered mix as hundredths of a percent totaling 100%. */
export function currentHoldingTargetWeights(allocation: readonly HoldingAllocation[]): HoldingTargetWeights | null {
  const current = enteredAllocation(allocation);
  if (!current) return null;
  const weights = apportionHoldingAmount(BigInt(HOLDING_TARGET_TOTAL), current.amounts, current.total);
  return Object.fromEntries(HOLDING_ASSET_CLASSES.map(({ value }, index) => [value, weights[index]!]));
}

/** Use only one already-scoped currency. The hypothetical deposit enters as cash. */
export function compareHoldingAllocation(
  allocation: readonly HoldingAllocation[], targetWeights: HoldingTargetWeights, addedCashCents: number,
) {
  const current = enteredAllocation(allocation);
  const weights = HOLDING_ASSET_CLASSES.map(({ value }) => targetWeights[value] ?? 0);
  if (!current || !Number.isSafeInteger(addedCashCents) || addedCashCents < 0 ||
    weights.some((weight) => !Number.isInteger(weight) || weight < 0 || weight > HOLDING_TARGET_TOTAL) ||
    weights.reduce((sum, weight) => sum + weight, 0) !== HOLDING_TARGET_TOTAL) return null;
  const addedCash = BigInt(addedCashCents);
  const total = current.total + addedCash;
  if (total > MAX_SAFE) return null;
  const targets = apportionHoldingAmount(total, weights.map((weight) => BigInt(weight)), BigInt(HOLDING_TARGET_TOTAL));
  const rows = HOLDING_ASSET_CLASSES.map(({ value: assetClass, label }, index) => {
    const currentAmount = current.amounts[index]!;
    const modeledAmount = currentAmount + (assetClass === 'cash' ? addedCash : 0n);
    const targetCents = targets[index]!;
    return {
      assetClass, label, currentCents: Number(currentAmount), modeledCents: Number(modeledAmount),
      modeledRatio: Number(modeledAmount) / Number(total),
      targetWeight: weights[index]!, targetCents, gapCents: targetCents - Number(modeledAmount),
    };
  });
  return { enteredCents: Number(current.total), modeledCents: Number(total), addedCashCents, rows };
}
