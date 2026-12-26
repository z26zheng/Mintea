import type { QueryFunctionContext } from '@tanstack/react-query';

import { unwrap, type MinteaClient } from './client';
import { readReferenceRateRows } from './referenceRates';
import { isHistoricalWorthRange, readHistoricalWorthEntries, type HistoricalWorthScope } from '../domain/netWorthEstimate';
import type { AccountRow } from '../types/database';

export const historicalCurrencyBalancesKey = ['historical-currency-balances'] as const;

export async function readHistoricalWorth(
  client: MinteaClient, accounts: readonly AccountRow[], scope: HistoricalWorthScope,
  signal: QueryFunctionContext['signal'],
) {
  if (!isHistoricalWorthRange(scope.asOf, scope.start, scope.end)) throw new Error('Choose two dates within the last 90 calendar days.');
  const data = unwrap(await client.rpc('read_historical_currency_balances', {
    p_viewer_id: scope.viewerId, p_household_id: scope.householdId, p_start: scope.start, p_end: scope.end,
  }).abortSignal(signal));
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Couldn’t verify historical balances.');
  return {
    entries: readHistoricalWorthEntries(data.balances, accounts, scope),
    openingRates: readReferenceRateRows(data.openingRates, scope.start),
    closingRates: readReferenceRateRows(data.closingRates, scope.end),
  };
}
