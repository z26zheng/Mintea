import type { QueryFunctionContext } from '@tanstack/react-query';
import type { MinteaClient } from './client';

export const ECB_REFERENCE_RATES_URL = 'https://www.ecb.europa.eu/stats/policy_and_exchange_rates/euro_reference_exchange_rates/html/index.en.html';

export type ReferenceRateSet = {
  publishedOn: string;
  source: 'ecb';
  baseCurrency: 'EUR';
  /** Currency units per EUR as published decimal text, with EUR equal to '1'. */
  rates: Readonly<Record<string, string>>;
};

function isCalendarDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** An earlier publishedOn is possible for holidays or when imports have fallen behind. */
export async function readReferenceRates(
  client: MinteaClient, asOf: string, signal?: QueryFunctionContext['signal'],
): Promise<ReferenceRateSet | null> {
  if (!isCalendarDate(asOf)) throw new Error('Choose a valid date for reference rates.');

  const request = client.rpc('read_reference_rates', { p_as_of: asOf });
  const { data, error } = await (signal ? request.abortSignal(signal) : request);
  if (error) throw Object.assign(new Error(error.message), { code: error.code });
  return readReferenceRateRows(data ?? [], asOf);
}

export function readReferenceRateRows(data: unknown, asOf: string): ReferenceRateSet | null {
  const invalid = new Error('Could not verify the published reference rates.');
  if (!Array.isArray(data)) throw invalid;
  if (data.length === 0) return null;
  const row: Record<string, unknown> | null = data[0];
  if (data.length !== 1 || !row || typeof row !== 'object' || Array.isArray(row)) throw invalid;
  const { published_on, source, base_currency, rates } = row;
  if (typeof published_on !== 'string' || !isCalendarDate(published_on) || published_on > asOf || source !== 'ecb' || base_currency !== 'EUR'
      || !rates || typeof rates !== 'object' || Array.isArray(rates) || !('EUR' in rates) || rates.EUR !== '1') {
    throw invalid;
  }
  const quotes: Record<string, string> = {};
  for (const [currency, rate] of Object.entries(rates)) {
    if (!/^[A-Z]{3}$/.test(currency) || typeof rate !== 'string' || !/^\d{1,12}(\.\d{1,16})?$/.test(rate) || !/[1-9]/.test(rate)) {
      throw invalid;
    }
    quotes[currency] = rate;
  }
  return { publishedOn: published_on, source, baseCurrency: base_currency, rates: quotes };
}
