import type { QueryFunctionContext } from '@tanstack/react-query';
import type { InvestmentDisposalFields } from '../domain/investmentDisposals';
import type { AccountRow, InvestmentSaleLotAllocation } from '../types/database';
import { unwrap, type MinteaClient } from './client';
import { readExportPages } from '../domain/exportPages';

export const investmentDisposalsKey = (userId: string, householdId: string) =>
  ['investment-disposals', userId, householdId] as const;

export async function fetchInvestmentDisposals(
  client: MinteaClient, householdId: string, accountId: string | null, signal: QueryFunctionContext['signal'],
) {
  return readExportPages(async (cursor, limit) => unwrap(await client.rpc('list_investment_disposals', {
    p_household_id: householdId, p_account_id: accountId, p_after_id: cursor ?? null, p_limit: limit,
  }).abortSignal(signal)), undefined, { pageSize: 500, signal });
}

export async function saveInvestmentDisposal(client: MinteaClient, input: {
  householdId: string;
  account: Pick<AccountRow, 'id' | 'updated_at'>;
  id: string;
  revision: number;
  fields: InvestmentDisposalFields;
  voided: boolean;
}) {
  const { householdId, account, id, revision, fields, voided } = input;
  return unwrap(await client.rpc('save_investment_disposal', {
    p_household_id: householdId, p_account_id: account.id, p_account_updated_at: account.updated_at,
    p_id: id, p_revision: revision, p_currency: fields.currency, p_trade_date: fields.trade_date,
    p_security_name: fields.security_name, p_ticker: fields.ticker, p_quantity_micros: fields.quantity_micros,
    p_gross_proceeds_cents: fields.gross_proceeds_cents, p_selling_fees_cents: fields.selling_fees_cents,
    p_cost_basis_cents: fields.cost_basis_cents, p_void: voided,
  }).single());
}

export async function reconcileInvestmentSaleLots(client: MinteaClient, input: {
  householdId: string;
  account: Pick<AccountRow, 'id' | 'updated_at'>;
  saleId: string;
  saleRevision: number;
  action: 'apply' | 'undo' | 'release';
  holding?: { id: string; updated_at: string };
  journalRevision?: number;
  allocations?: InvestmentSaleLotAllocation[];
}) {
  return unwrap(await client.rpc('reconcile_investment_sale_lots', {
    p_household_id: input.householdId, p_account_id: input.account.id, p_account_updated_at: input.account.updated_at,
    p_sale_id: input.saleId, p_sale_revision: input.saleRevision, p_action: input.action,
    p_holding_id: input.holding?.id ?? null, p_holding_updated_at: input.holding?.updated_at ?? null,
    p_journal_revision: input.journalRevision ?? null, p_allocations: input.allocations ?? null,
  }).single());
}
