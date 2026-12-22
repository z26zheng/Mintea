import type { QueryFunctionContext } from '@tanstack/react-query';
import { ensurePageReadActive, readExportPages } from '../domain/exportPages';
import { isInvestmentReturnAccount } from '../domain/investmentReturn';
import type { AccountRow, InvestmentCashFlowRow } from '../types/database';
import { unwrap, type MinteaClient } from './client';

export type InvestmentCashFlowFields = Pick<InvestmentCashFlowRow, 'flow_date' | 'direction' | 'amount_cents'>;

export async function fetchInvestmentReturnInputs(client: MinteaClient, account: AccountRow, today: string, signal: QueryFunctionContext['signal']) {
  async function verifyAccount() {
    const current = unwrap(await client.from('accounts').select('*').eq('id', account.id)
      .eq('household_id', account.household_id).abortSignal(signal).single());
    if (!isInvestmentReturnAccount(current) || current.currency !== account.currency || current.visibility !== account.visibility
      || current.owner_user_id !== account.owner_user_id) throw new Error('Investment account access or currency changed. Reopen the return estimate.');
  }
  await verifyAccount();
  const [balances, flows] = await Promise.all([
    readExportPages(async (cursor, limit) => {
      let query = client.from('account_balances').select('id,date,balance_cents::text,balance_currency,investment_currency')
        .eq('account_id', account.id).eq('household_id', account.household_id).lt('date', today).order('id').limit(limit).abortSignal(signal);
      if (cursor) query = query.gt('id', cursor);
      return unwrap(await query.overrideTypes<{
        id: string; date: string; balance_cents: string; balance_currency: string | null; investment_currency: string | null;
      }[], { merge: false }>());
    }, undefined, { signal }),
    readExportPages(async (cursor, limit) => {
      let query = client.from('investment_cash_flows').select('*').eq('account_id', account.id).order('id').limit(limit).abortSignal(signal);
      if (cursor) query = query.gt('id', cursor);
      return unwrap(await query);
    }, undefined, { signal }),
  ]);
  // An empty page can also mean records changed or stopped being visible.
  // Confirm both source counts before using an apparently complete journal.
  const [balanceCount, flowCount] = await Promise.all([
    client.from('account_balances').select('id', { count: 'exact', head: true })
      .eq('account_id', account.id).eq('household_id', account.household_id).lt('date', today).abortSignal(signal),
    client.from('investment_cash_flows').select('id', { count: 'exact', head: true })
      .eq('account_id', account.id).abortSignal(signal),
    verifyAccount(),
  ]);
  ensurePageReadActive(signal);
  if (balanceCount.error || flowCount.error || balanceCount.count !== balances.length || flowCount.count !== flows.length) {
    throw new Error('The recorded balances or cash flows changed or could not be verified. Refresh before comparing returns.');
  }
  return {
    snapshots: balances.map(({ date, balance_cents, balance_currency, investment_currency }) => {
      const cents = Number(balance_cents);
      return { date, balanceCents: Number.isSafeInteger(cents) ? cents : Number.NaN, currency: balance_currency ?? investment_currency };
    }).sort((a, b) => b.date.localeCompare(a.date)),
    flows: flows.sort((a, b) => b.flow_date.localeCompare(a.flow_date) || a.direction.localeCompare(b.direction)),
  };
}

export async function saveInvestmentCashFlow(client: MinteaClient, input: {
  accountId: string;
  currency: string;
  requestId: string;
  fields: InvestmentCashFlowFields;
  existing?: Pick<InvestmentCashFlowRow, 'id' | 'updated_at'>;
}): Promise<InvestmentCashFlowRow> {
  if (!Number.isSafeInteger(input.fields.amount_cents) || input.fields.amount_cents <= 0) throw new Error('Enter a positive amount in whole cents.');
  const table = client.from('investment_cash_flows');
  const write = input.existing ? table.update(input.fields).eq('id', input.existing.id).eq('account_id', input.accountId)
    .eq('updated_at', input.existing.updated_at).eq('currency', input.currency)
    : table.upsert({ ...input.fields, account_id: input.accountId, currency: input.currency, create_request_id: input.requestId },
      { onConflict: 'account_id,create_request_id', ignoreDuplicates: true });
  const result = await write.select('*').maybeSingle();
  if (result.error?.code === '23505') throw new Error('A total for this date and direction already exists. Edit that entry.');
  if (result.error) unwrap(result);
  if (result.data) return result.data;
  if (input.existing) throw new Error('This cash flow changed or is unavailable. Reopen it before saving.');

  const existing = unwrap(await table.select('*').eq('account_id', input.accountId).eq('create_request_id', input.requestId).single());
  if (existing.currency !== input.currency || (Object.keys(input.fields) as (keyof InvestmentCashFlowFields)[])
    .some((key) => existing[key] !== input.fields[key])) throw new Error('This cash flow was already saved. Reopen it before making changes.');
  return existing;
}

export async function deleteInvestmentCashFlow(client: MinteaClient, row: Pick<InvestmentCashFlowRow, 'id' | 'account_id' | 'updated_at'>) {
  const result = await client.from('investment_cash_flows').delete().eq('id', row.id).eq('account_id', row.account_id)
    .eq('updated_at', row.updated_at).select('id').maybeSingle();
  if (result.error) unwrap(result);
  if (!result.data) throw new Error('This cash flow changed or is unavailable. Reopen it before removing.');
}
