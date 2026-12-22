import type { QueryFunctionContext } from '@tanstack/react-query';
import type { HoldingAssetClass, InvestmentHoldingPriceRow, InvestmentHoldingRow, InvestmentOpenLot } from '../types/database';
import { EXPORT_ROW_LIMIT, readExportPages } from '../domain/exportPages';
import type { HoldingImportReview, HoldingImportRow } from '../domain/holdings';
import { unwrap, type MinteaClient } from './client';

export type HoldingFields = {
  name: string;
  ticker: string | null;
  asset_class: HoldingAssetClass;
  quantity_micros: number;
  unit_price_micros: number;
  price_as_of: string;
  cost_basis_cents: number | null;
};

export async function fetchInvestmentAccounts(client: MinteaClient, householdId: string) {
  const accounts = await readExportPages(async (cursor, limit) => {
    let query = client.from('accounts').select('*').eq('household_id', householdId)
      .eq('type', 'investment').eq('is_hidden', false).is('deleted_at', null).order('id').limit(limit);
    if (cursor) query = query.gt('id', cursor);
    return unwrap(await query);
  });
  return accounts.sort((a, b) => a.display_order - b.display_order || a.name.localeCompare(b.name));
}

export async function fetchInvestmentHoldings(client: MinteaClient): Promise<InvestmentHoldingRow[]> {
  return readExportPages(async (cursor, limit) => {
    let query = client.from('investment_holdings').select('*').order('id').limit(limit);
    if (cursor) query = query.gt('id', cursor);
    return unwrap(await query);
  });
}

/** When unscoped, returns price observations visible under holding RLS for archive export. */
export async function fetchInvestmentHoldingPrices(client: MinteaClient, holdingId?: string): Promise<InvestmentHoldingPriceRow[]> {
  return readExportPages(async (cursor, limit) => {
    let query = client.from('investment_holding_prices').select('*').order('id').limit(limit);
    if (holdingId) query = query.eq('holding_id', holdingId);
    if (cursor) query = query.gt('id', cursor);
    return unwrap(await query);
  });
}

export async function fetchHoldingMoverPrices(
  client: MinteaClient, accounts: readonly string[], currency: string, holdings: readonly InvestmentHoldingRow[],
  signal: QueryFunctionContext['signal'],
): Promise<InvestmentHoldingPriceRow[]> {
  const batchSize = 80;
  const ids = holdings.map(({ id }) => id).sort();
  const rows: InvestmentHoldingPriceRow[] = [];
  for (let index = 0; index < ids.length; index += batchSize) {
    const batch = ids.slice(index, index + batchSize);
    const page = await readExportPages(async (cursor, limit) => {
      let request = client.from('investment_holding_prices').select('*').in('holding_id', batch).order('id').limit(limit);
      if (cursor) request = request.gt('id', cursor);
      return unwrap(await request.abortSignal(signal));
    }, undefined, { signal, limit: EXPORT_ROW_LIMIT - rows.length });
    rows.push(...page);
  }

  // A revoked grant can look like an empty page. Recheck the scoped holdings
  // before interpreting an absent price as a gap in the recorded history.
  const expected = new Map(holdings.map(({ id, updated_at }) => [id, updated_at]));
  for (let index = 0; index < accounts.length; index += batchSize) {
    const batch = accounts.slice(index, index + batchSize);
    const current = await readExportPages(async (cursor, limit) => {
      let request = client.from('investment_holdings').select('id,updated_at').in('account_id', batch)
        .eq('currency', currency).order('id').limit(limit);
      if (cursor) request = request.gt('id', cursor);
      return unwrap(await request.abortSignal(signal));
    }, undefined, { signal });
    for (const { id, updated_at } of current) {
      if (expected.get(id) !== updated_at) throw new Error('Holdings changed. Refresh the portfolio and compare again.');
      expected.delete(id);
    }
  }
  if (expected.size) throw new Error('Holdings changed or are unavailable. Refresh the portfolio and compare again.');
  return rows;
}

export async function saveInvestmentHoldingPrice(client: MinteaClient, input: {
  holdingId: string;
  asOf: string;
  priceMicros: number;
  quantityMicros: number | null;
  expectedUpdatedAt?: string;
}): Promise<InvestmentHoldingPriceRow> {
  return unwrap(await client.rpc('save_investment_holding_price', {
    p_holding_id: input.holdingId,
    p_price_as_of: input.asOf,
    p_unit_price_micros: input.priceMicros,
    ...(input.quantityMicros === null ? {} : { p_quantity_micros: input.quantityMicros }),
    ...(input.expectedUpdatedAt ? { p_expected_updated_at: input.expectedUpdatedAt } : {}),
  }).single());
}

export async function readInvestmentOpenLots(client: MinteaClient, ownerId: string, holdingId: string, signal?: QueryFunctionContext['signal']) {
  const query = client.from('investment_open_lot_journals').select('*').eq('holding_id', holdingId).eq('owner_user_id', ownerId);
  const { data, error } = await (signal ? query.abortSignal(signal) : query).maybeSingle();
  if (error) unwrap({ data, error });
  return data;
}

export async function saveInvestmentOpenLots(client: MinteaClient, input: {
  householdId: string;
  holding: Pick<InvestmentHoldingRow, 'id' | 'updated_at'>;
  revision: number;
  lots: readonly InvestmentOpenLot[];
}) {
  return unwrap(await client.rpc('save_investment_open_lots', {
    p_household_id: input.householdId,
    p_holding_id: input.holding.id,
    p_expected_holding_updated_at: input.holding.updated_at,
    p_expected_revision: input.revision,
    p_lots: input.lots.map((lot) => ({ ...lot })),
  }).single());
}

export async function saveInvestmentHolding(
  client: MinteaClient,
  input: {
    accountId: string;
    currency: string;
    requestId: string;
    fields: HoldingFields;
    existing?: Pick<InvestmentHoldingRow, 'id' | 'updated_at'>;
  },
): Promise<InvestmentHoldingRow> {
  const table = client.from('investment_holdings');
  if (input.existing) {
    const { data, error } = await table.update(input.fields)
      .eq('id', input.existing.id).eq('account_id', input.accountId)
      .eq('currency', input.currency).eq('updated_at', input.existing.updated_at).select('*').maybeSingle();
    if (error) unwrap({ data, error });
    if (!data) throw new Error('This holding changed or is unavailable. Reopen it before saving.');
    return data;
  }

  const { data, error } = await table.upsert(
    { account_id: input.accountId, currency: input.currency, create_request_id: input.requestId, ...input.fields },
    { onConflict: 'account_id,create_request_id', ignoreDuplicates: true },
  ).select('*').maybeSingle();
  if (error && error.code !== 'MTH01') unwrap({ data, error });
  if (data) return data;

  // A before-insert trigger also checks a retry before the conflict can be ignored.
  const replay = await client.from('investment_holdings').select('*')
    .eq('account_id', input.accountId).eq('create_request_id', input.requestId).maybeSingle();
  if (replay.error) unwrap(replay);
  const existing = replay.data;
  if (!existing) {
    if (error) unwrap({ data, error });
    throw new Error('The holding is unavailable. Reopen the holding editor.');
  }
  if (existing.currency !== input.currency
      || (Object.keys(input.fields) as (keyof HoldingFields)[]).some((field) => existing[field] !== input.fields[field])) {
    throw new Error('This holding was already saved. Reopen it before making changes.');
  }
  return existing;
}

export async function deleteInvestmentHolding(
  client: MinteaClient,
  position: Pick<InvestmentHoldingRow, 'id' | 'account_id' | 'updated_at'>,
): Promise<void> {
  const { data, error } = await client.from('investment_holdings')
    .delete().eq('id', position.id).eq('account_id', position.account_id)
    .eq('updated_at', position.updated_at).select('id').maybeSingle();
  if (error) unwrap({ data, error });
  if (!data) throw new Error('This holding changed or is unavailable. Refresh it before removing.');
}

export async function reviewInvestmentHoldingImport(client: MinteaClient, input: {
  accountId: string;
  currency: string;
  rows: HoldingImportRow[];
  approval?: { revision: string; requestId: string };
}): Promise<HoldingImportReview> {
  const { accountId, currency, rows, approval } = input;
  const review = unwrap(await client.rpc('import_investment_holdings', {
    p_account_id: accountId,
    p_currency: currency,
    p_rows: rows.map((row) => ({ ...row })),
    ...(approval ? { p_revision: approval.revision, p_request_id: approval.requestId } : {}),
  }));
  const result = review as Partial<HoldingImportReview> | null;
  const knownStatuses = new Set(['ready', 'existing', 'account_match', 'file_match', 'repeated']);
  if (!result || !Array.isArray(result.rows) || typeof result.revision !== 'string' || !/^[a-f0-9]{64}$/.test(result.revision) ||
      !Number.isInteger(result.insertedCount) || result.insertedCount! < 0 || result.insertedCount! > rows.length ||
      typeof result.changed !== 'boolean' || typeof result.replayed !== 'boolean' ||
      (!result.replayed && (result.rows.length !== rows.length || result.rows.some((row, index) =>
        row?.line !== rows[index]?.line || !knownStatuses.has(row.status))))) {
    throw new Error('Mintea could not verify the import result. Review the CSV again or retry this confirmation.');
  }
  return result as HoldingImportReview;
}
