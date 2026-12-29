import { queryOptions } from '@tanstack/react-query';
import { fetchAccounts, fetchPlaidItems } from './accounts';
import { fetchCategories, fetchCategoryGroups, fetchMerchants } from './categories';
import { unwrap, type MinteaClient } from './client';
import type { IsoDate } from '../domain/dates';
import { ensurePageReadActive, readExportPages } from '../domain/exportPages';
import type { AccountRow, BillOccurrenceRow, BillPlanRow, CardStatementPayment, ReviewedBillPaymentMatch } from '../types/database';
import type { CardStatementPlan } from '../domain/cardStatements';
import { CASH_HISTORY_DAYS, isPaycheckCategory, type CashActivity } from '../domain/cashForecast';
import { isValidIsoDate, toIsoDateInTimeZone } from '../domain/dates';
import { reportCurrencyCode } from '../domain/reports';
import {
  addBillDays,
  addBillMonths,
  collectBillPayments,
  detectOverdueEstimates,
  detectRecurringBills,
  isActiveBillAccount,
  type BillPayment,
  type RecurringHistoryRow,
} from '../domain/recurring';

const PAGE_SIZE = 1000;
const HISTORY_LIMIT = 12_000;
// Three annual charges must remain visible until the next renewal, including
// the matching tolerance on the oldest and newest dates.
const HISTORY_MONTHS = 37;
// Use the SDK's signal type without bringing DOM globals into the core package.
type RequestSignal = Parameters<ReturnType<MinteaClient['rpc']>['abortSignal']>[0];

export function recurringBillsQuery(
  client: MinteaClient,
  scope: { householdId: string; userId: string; today: IsoDate },
) {
  return queryOptions({
    queryKey: ['transactions', 'recurring-bills', scope.userId, scope.householdId, scope.today],
    queryFn: ({ signal }) => fetchRecurringHistory(client, scope, undefined, signal),
    staleTime: 60_000,
  });
}

export async function fetchRecurringHistory(
  client: MinteaClient,
  scope: { householdId: string; today: IsoDate },
  accountIds?: string[],
  signal?: RequestSignal,
) {
  const [{ rows, truncated }, visibleAccounts, categories, groups, merchants] = await Promise.all([
    fetchCandidateRows(client, scope, { accountIds, signal }),
    fetchAccounts(client, signal),
    fetchCategories(client),
    fetchCategoryGroups(client),
    fetchMerchants(client),
  ]);
  const accounts = visibleAccounts.filter((account) => account.household_id === scope.householdId && isActiveBillAccount(account));
  const reference = { accounts, categories, groups, merchants };
  const bills = detectRecurringBills(rows, reference, scope.today);
  return {
    bills,
    overdueEstimates: truncated ? [] : detectOverdueEstimates(rows, reference, scope.today, bills),
    payments: collectBillPayments(rows, reference, scope.today),
    // A row can still disprove a saved match after its payee becomes unusable for inference.
    paymentRevisions: new Map(rows.map(({ id, updated_at }) => [id, updated_at])),
    accounts,
    truncated,
  };
}

/** Recent credits and pending payments for a private Bills review. */
export async function fetchBillReviewEvidence(
  client: MinteaClient,
  scope: { householdId: string; today: IsoDate; timezone: string },
  signal?: RequestSignal,
) {
  const allAccounts = await fetchAccounts(client);
  const accounts = allAccounts.filter((account) => account.household_id === scope.householdId && isActiveBillAccount(account));
  const connections = accounts.some(({ plaid_item_id }) => plaid_item_id) ? await fetchPlaidItems(client) : [];
  const bankItems = new Map(connections.filter(({ household_id }) => household_id === scope.householdId)
    .map((connection) => [connection.id, connection]));
  const readyAccounts = accounts.filter((account) => {
    if (!account.plaid_item_id) return true;
    const item = bankItems.get(account.plaid_item_id);
    return item?.status === 'good' && item.last_synced_at &&
      toIsoDateInTimeZone(new Date(item.last_synced_at), scope.timezone) >= addBillDays(scope.today, -2);
  });
  const historyStart = addBillDays(scope.today, -CASH_HISTORY_DAYS);
  const rows: RecurringHistoryRow[] = [];
  const seen = new Set<string>();
  for (let start = 0; start < readyAccounts.length; start += 50) {
    const accountIds = readyAccounts.slice(start, start + 50).map(({ id }) => id);
    const result = await fetchCandidateRows(client, scope, { accountIds, signal, reviewStart: historyStart, seen });
    if (result.truncated || rows.length + result.rows.length > HISTORY_LIMIT) throw new Error('Bill review history is incomplete.');
    rows.push(...result.rows);
  }

  const { categories, groups, merchants } = await fetchPaymentReferences(client, scope.householdId, rows, signal);
  const accountById = new Map(readyAccounts.map((account) => [account.id, account]));
  const groupTypes = new Map(groups.map(({ id, type }) => [id, type]));
  const categoryById = new Map(categories.map((category) => [category.id, category]));
  const merchantNames = new Map(merchants.map(({ id, name }) => [id, name]));
  const credits: CashActivity[] = rows.flatMap((row) => {
    const account = accountById.get(row.account_id);
    const currency = reportCurrencyCode(row.currency);
    if (row.has_splits || !account?.is_asset || account.type !== 'depository' || !currency || reportCurrencyCode(account.currency) !== currency ||
        !Number.isSafeInteger(row.amount_cents) || row.amount_cents <= 0) return [];
    const category = row.category_id ? categoryById.get(row.category_id) : undefined;
    const group = category && groupTypes.get(category.group_id);
    if (group === 'transfer') return [];
    const income = group === 'income';
    return [{
      id: row.id, date: row.date, accountId: row.account_id, currency, amountCents: row.amount_cents,
      payee: (row.merchant_id && merchantNames.get(row.merchant_id)) || row.original_description || row.description,
      income, expenseCredit: group === 'expense' && category?.system_key !== 'uncategorized',
      paycheck: Boolean(income && category && isPaycheckCategory(category.name)), pending: row.is_pending,
    }];
  });
  return {
    accounts: readyAccounts,
    historyStart,
    credits,
    nearbyPayments: collectBillPayments(rows, { accounts: readyAccounts, categories, groups, merchants }, scope.today, { includePending: true }),
  };
}

/** Complete, account-scoped references for matching posted payments in a calendar export. */
export async function fetchCalendarBillHistory(
  client: MinteaClient,
  scope: { householdId: string; today: IsoDate },
  accounts: AccountRow[],
  signal: RequestSignal,
) {
  const rows: RecurringHistoryRow[] = [];
  const seen = new Set<string>();
  for (let start = 0; start < accounts.length; start += 50) {
    const accountIds = accounts.slice(start, start + 50).map(({ id }) => id);
    const result = await fetchCandidateRows(client, scope, { accountIds, signal, seen });
    if (result.truncated || rows.length + result.rows.length > HISTORY_LIMIT) {
      throw new Error('Payment history is too large to verify every calendar reminder.');
    }
    rows.push(...result.rows);
  }

  const reference = { accounts, ...await fetchPaymentReferences(client, scope.householdId, rows, signal) };
  return {
    bills: detectRecurringBills(rows, reference, scope.today),
    payments: collectBillPayments(rows, reference, scope.today),
    paymentRevisions: new Map(rows.map(({ id, updated_at }) => [id, updated_at])),
  };
}

async function fetchPaymentReferences(
  client: MinteaClient, householdId: string, rows: RecurringHistoryRow[], signal?: RequestSignal,
) {
  const [categories, merchants] = await Promise.all([
    fetchReferencedRows(rows.map(({ category_id }) => category_id), (ids) => {
      const query = client.from('categories').select('id,name,icon,group_id,system_key').eq('household_id', householdId).in('id', ids);
      return signal ? query.abortSignal(signal) : query;
    }),
    fetchReferencedRows(rows.map(({ merchant_id }) => merchant_id), (ids) => {
      const query = client.from('merchants').select('id,name').eq('household_id', householdId).in('id', ids);
      return signal ? query.abortSignal(signal) : query;
    }),
  ]);
  const groups = await fetchReferencedRows(categories.map(({ group_id }) => group_id), (ids) => {
    const query = client.from('category_groups').select('id,type').eq('household_id', householdId).in('id', ids);
    return signal ? query.abortSignal(signal) : query;
  });
  return { categories, merchants, groups };
}

async function fetchReferencedRows<Row extends { id: string }>(
  references: (string | null)[],
  load: (ids: string[]) => PromiseLike<{ data: Row[] | null; error: { message: string } | null }>,
): Promise<Row[]> {
  const ids = [...new Set(references.filter((id): id is string => id !== null))];
  const rows: Row[] = [];
  for (let start = 0; start < ids.length; start += 50) {
    const batch = ids.slice(start, start + 50);
    const found = new Map(unwrap(await load(batch)).map((row) => [row.id, row]));
    for (const id of batch) {
      const row = found.get(id);
      if (!row) throw new Error('Could not verify all payment details. Refresh and try again.');
      rows.push(row);
    }
  }
  return rows;
}

/** Read only the caller's posted ledger through the existing account-visibility policies. */
async function fetchCandidateRows(
  client: MinteaClient, { householdId, today }: { householdId: string; today: IsoDate },
  { accountIds, signal, reviewStart, seen = new Set<string>() }: {
    accountIds?: string[]; signal?: RequestSignal; reviewStart?: IsoDate; seen?: Set<string>;
  },
) {
  const rows: RecurringHistoryRow[] = [];
  const start = reviewStart ?? addBillMonths(today, -HISTORY_MONTHS);
  let cursor: RecurringHistoryRow | undefined;
  for (;;) {
    let query = client
      .from('transactions')
      .select('id,date,account_id,merchant_id,category_id,description,original_description,amount_cents,currency,is_hidden,is_pending,deleted_at,parent_id,has_splits,transfer_pair_id,updated_at,plaid_category')
      .eq('household_id', householdId)
      .gte('date', start)
      .lte('date', today)
      .is('deleted_at', null)
      .is('parent_id', null)
      .is('transfer_pair_id', null)
      .eq('is_hidden', false);

    // Keep the original debit for exact bill settlement. Allocations never
    // represent additional payments, and split credits are not payroll evidence.
    if (!reviewStart) query = query.lt('amount_cents', 0).eq('is_pending', false);
    if (accountIds) query = query.in('account_id', accountIds);
    if (signal) query = query.abortSignal(signal);
    if (cursor) {
      query = query.or(`date.lt.${cursor.date},and(date.eq.${cursor.date},id.lt.${cursor.id})`);
    }

    const limit = Math.min(PAGE_SIZE, HISTORY_LIMIT - rows.length + 1);
    const page = unwrap(await query
      .order('date', { ascending: false })
      .order('id', { ascending: false })
      .limit(limit));
    if (!page.length) return { rows, truncated: false };
    for (const row of page) {
      // An edit can move a payment across the date cursor or into a later
      // account batch. Neither version alone verifies the rest of this read.
      if (seen.has(row.id)) throw new Error('Payment history changed while loading. Refresh and try again.');
      if (cursor && (row.date > cursor.date || row.date === cursor.date && row.id >= cursor.id)) {
        throw new Error('Could not read a complete payment history. Refresh and try again.');
      }
      seen.add(row.id);
      rows.push(row);
      cursor = row;
    }
    if (rows.length > HISTORY_LIMIT) return { rows: rows.slice(0, HISTORY_LIMIT), truncated: true };
  }
}

export * from '../domain/recurring';

type PlanScope = { userId: string; householdId: string };
export type BillPlanInput = Pick<BillPlanRow,
  | 'name' | 'amount_cents' | 'currency' | 'cadence' | 'anchor_date'
  | 'state' | 'account_id' | 'source_payment_id' | 'evidence_ids'
> & Partial<Pick<BillPlanRow, 'classification' | 'month_anchor_day' | 'review_renewal'>>;

export type FinalBillReview = { billId: string; cancellationDate: string; revision: string };

type SubscriptionReviewFields = Pick<BillPlanRow,
  'review_renewal' | 'reviewed_renewal_date' | 'cancellation_effective_date' | 'cancellation_payee_key'
>;
export type SubscriptionReviewPatch =
  | (Partial<SubscriptionReviewFields> & { amount_cents?: never })
  | ({ amount_cents: number } & Partial<Record<keyof SubscriptionReviewFields, never>>);

export function billPlansQuery(client: MinteaClient, scope: PlanScope) {
  return queryOptions({
    queryKey: ['recurring-bill-plans', scope.userId, scope.householdId],
    queryFn: ({ signal }) => fetchBillTracking(client, scope, signal),
    refetchOnWindowFocus: 'always',
  });
}

function checkReviewedBillPayment(row: ReviewedBillPaymentMatch) {
  if (!row || typeof row.bill_id !== 'string' || !row.bill_id.trim() || typeof row.payment_id !== 'string' || !row.payment_id.trim() ||
      !isValidIsoDate(row.nominal_date) || !isValidIsoDate(row.payment_date) ||
      !Number.isSafeInteger(row.amount_cents) || row.amount_cents <= 0 ||
      typeof row.plan_revision !== 'string' || !Number.isFinite(Date.parse(row.plan_revision)) ||
      typeof row.payment_revision !== 'string' || !Number.isFinite(Date.parse(row.payment_revision)) ||
      (row.occurrence_revision !== null && (typeof row.occurrence_revision !== 'string' || !Number.isFinite(Date.parse(row.occurrence_revision)))) ||
      typeof row.review_token !== 'string' || !row.review_token.trim() || typeof row.payment_description !== 'string') {
    throw new Error('Could not verify the reviewed payment. Refresh Bills and try again.');
  }
}

export async function fetchReviewedBillPaymentCandidates(client: MinteaClient, scope: PlanScope,
  billId: string, nominalDate: string, signal?: RequestSignal,
): Promise<ReviewedBillPaymentMatch[]> {
  const query = client.rpc('list_reviewed_bill_payment_candidates', {
    p_household_id: scope.householdId, p_bill_id: billId, p_nominal_date: nominalDate, p_limit: 25,
  });
  const rows = unwrap(await (signal ? query.abortSignal(signal) : query));
  const seen = new Set<string>();
  for (const row of rows) {
    checkReviewedBillPayment(row);
    if (row.bill_id !== billId || row.nominal_date !== nominalDate || seen.has(row.payment_id)) {
      throw new Error('Could not verify these payment choices. Refresh Bills and try again.');
    }
    seen.add(row.payment_id);
  }
  return rows;
}

export type BillPaymentChoice = ReviewedBillPaymentMatch & { distinction?: string; indistinguishable?: boolean };

function paymentChoiceText(text: string) {
  return text.trim().replace(/\s+/g, ' ');
}

export async function fetchBillPaymentChoices(client: MinteaClient, scope: PlanScope, plan: BillPlanRow,
  nominalDate: string, signal?: RequestSignal,
): Promise<BillPaymentChoice[]> {
  ensurePageReadActive(signal);
  if (!plan.account_id || plan.household_id !== scope.householdId || plan.user_id !== scope.userId) return [];
  const candidates = await fetchReviewedBillPaymentCandidates(client, scope, plan.id, nominalDate, signal);
  ensurePageReadActive(signal);
  const groups = new Map<string, ReviewedBillPaymentMatch[]>();
  for (const candidate of candidates) {
    const key = JSON.stringify([
      paymentChoiceText(candidate.payment_description).toLowerCase(), candidate.amount_cents, candidate.payment_date,
    ]);
    const group = groups.get(key);
    if (group) group.push(candidate);
    else groups.set(key, [candidate]);
  }
  const duplicateGroups = [...groups.values()].filter((group) => group.length > 1);
  if (!duplicateGroups.length) return candidates;
  const duplicates = duplicateGroups.flat();

  // The empty account embedding filters the current audience without returning account data.
  const request = client.from('transactions')
    .select('id,updated_at,notes,original_description,funding:accounts!transactions_account_id_fkey!inner()')
    .in('id', duplicates.map(({ payment_id }) => payment_id))
    .eq('household_id', scope.householdId).eq('account_id', plan.account_id)
    .eq('funding.household_id', scope.householdId).eq('funding.owner_user_id', scope.userId)
    .eq('funding.visibility', 'private').eq('funding.is_hidden', false)
    .is('funding.deleted_at', null).is('funding.merged_into_account_id', null)
    .is('deleted_at', null).eq('is_hidden', false).eq('is_pending', false)
    .is('parent_id', null).is('transfer_pair_id', null).lt('amount_cents', 0);
  const response = await (signal ? request.abortSignal(signal) : request);
  ensurePageReadActive(signal);
  const failure = 'Could not verify these payment choices. Refresh Bills and try again.';
  if (response.error || !Array.isArray(response.data)) throw new Error(failure);
  const details = new Map(response.data.map((row) => [row.id, row]));
  if (response.data.length !== duplicates.length ||
      duplicates.some((candidate) => details.get(candidate.payment_id)?.updated_at !== candidate.payment_revision)) {
    throw new Error(failure);
  }

  const choices = new Map<string, BillPaymentChoice>();
  for (const group of duplicateGroups) {
    const labels = group.map(({ payment_id, payment_description }) => {
      const { notes, original_description } = details.get(payment_id)!;
      const description = paymentChoiceText(payment_description).toLowerCase();
      return [notes, original_description].filter((value): value is string => typeof value === 'string')
        .map(paymentChoiceText).filter((label) => label && label.toLowerCase() !== description);
    });
    for (const [index, candidate] of group.entries()) {
      const distinction = labels[index]!.find((label) => labels.every((other, otherIndex) =>
        otherIndex === index || other.every((value) => label.toLowerCase() !== value.toLowerCase())));
      choices.set(candidate.payment_id, distinction ? { ...candidate, distinction } : { ...candidate, indistinguishable: true });
    }
  }
  return candidates.map((candidate) => choices.get(candidate.payment_id) ?? candidate);
}

export async function saveReviewedBillPaymentMatch(client: MinteaClient, scope: PlanScope,
  review: ReviewedBillPaymentMatch, requestId: string, remove: boolean, signal?: RequestSignal,
): Promise<ReviewedBillPaymentMatch> {
  const query = client.rpc('save_reviewed_bill_payment_match', {
    p_household_id: scope.householdId, p_bill_id: review.bill_id, p_nominal_date: review.nominal_date,
    p_plan_revision: review.plan_revision, p_occurrence_revision: review.occurrence_revision,
    p_payment_id: review.payment_id, p_payment_revision: review.payment_revision,
    p_review_token: review.review_token, p_remove: remove, p_request_id: requestId,
  });
  const row = unwrap(await (signal ? query.abortSignal(signal) : query).single());
  checkReviewedBillPayment(row);
  if (row.bill_id !== review.bill_id || row.nominal_date !== review.nominal_date || row.payment_id !== review.payment_id ||
      row.payment_date !== review.payment_date || row.amount_cents !== review.amount_cents) {
    throw new Error('Could not verify the saved payment choice. Check the due date before trying again.');
  }
  return row;
}

export async function fetchReviewedBillPaymentMatches(client: MinteaClient, scope: PlanScope, signal?: RequestSignal,
): Promise<ReviewedBillPaymentMatch[] | undefined> {
  const rows: ReviewedBillPaymentMatch[] = [];
  const seen = new Set<string>();
  let cursor: ReviewedBillPaymentMatch | undefined;
  for (;;) {
    let query = client.rpc('read_reviewed_bill_payment_matches', { p_household_id: scope.householdId })
      .order('bill_id').order('nominal_date').limit(PAGE_SIZE);
    if (cursor) query = query.or(`bill_id.gt.${cursor.bill_id},and(bill_id.eq.${cursor.bill_id},nominal_date.gt.${cursor.nominal_date})`);
    const result = await (signal ? query.abortSignal(signal) : query);
    const { error } = result;
    if (!cursor && !signal?.aborted && (error?.code === 'PGRST202' || (error?.code === '42883' &&
        /^function (?:public\.)?read_reviewed_bill_payment_matches\(/.test(error.message)))) return undefined;
    const page: ReviewedBillPaymentMatch[] = unwrap(result);
    if (!page.length) return rows;
    for (const row of page) {
      checkReviewedBillPayment(row);
      if (seen.has(row.payment_id) || (cursor && (row.bill_id < cursor.bill_id ||
          row.bill_id === cursor.bill_id && row.nominal_date <= cursor.nominal_date))) {
        throw new Error('Could not read a complete set of bill payment matches. Refresh and try again.');
      }
      seen.add(row.payment_id);
      rows.push(row);
      cursor = row;
    }
  }
}

export async function fetchBillTracking(client: MinteaClient, scope: PlanScope, signal?: RequestSignal) {
  const plans = await readExportPages(async (cursor, size) => {
    let query = client.from('recurring_bill_plans').select('*')
      .eq('household_id', scope.householdId).eq('user_id', scope.userId).order('id').limit(size);
    if (cursor) query = query.gt('id', cursor);
    if (signal) query = query.abortSignal(signal);
    return unwrap(await query);
  });
  plans.sort((first, second) => first.name.localeCompare(second.name) || first.id.localeCompare(second.id));
  const overrides: BillOccurrenceRow[] = [];
  const liveIds = plans.filter(({ state, card_account_id }) => state === 'tracked' || card_account_id).map(({ id }) => id);
  for (let offset = 0; offset < liveIds.length; offset += 50) {
    const ids = liveIds.slice(offset, offset + 50);
    let cursor: BillOccurrenceRow | undefined;
    for (;;) {
      let query = client.from('recurring_bill_occurrences').select('*').in('bill_id', ids)
        .order('bill_id').order('nominal_date').limit(PAGE_SIZE);
      if (cursor) query = query.or(
        `bill_id.gt.${cursor.bill_id},and(bill_id.eq.${cursor.bill_id},nominal_date.gt.${cursor.nominal_date})`,
      );
      if (signal) query = query.abortSignal(signal);
      const page = unwrap(await query);
      if (!page.length) break;
      for (const row of page) {
        if (cursor && (row.bill_id < cursor.bill_id || row.bill_id === cursor.bill_id && row.nominal_date <= cursor.nominal_date)) {
          throw new Error('Could not read a complete bill schedule.');
        }
        overrides.push(row);
        cursor = row;
      }
    }
  }
  const statementPayments: CardStatementPayment[] = plans.some((plan) => plan.card_account_id)
    ? await readExportPages(async (cursor, size) => {
      let request = client.rpc('read_card_statement_payment_matches', { p_household_id: scope.householdId }).order('bill_id').limit(size);
      if (cursor) request = request.gt('bill_id', cursor);
      if (signal) request = request.abortSignal(signal);
      return unwrap(await request).map((item) => ({ ...item, id: item.bill_id }));
    }) : [];
  const reviewedPaymentMatches = plans.some(({ state, account_id, card_account_id }) => state === 'tracked' && account_id && !card_account_id)
    ? await fetchReviewedBillPaymentMatches(client, scope, signal) : undefined;
  if (reviewedPaymentMatches?.length) {
    const revisions = new Map(plans.map(({ id, updated_at }) => [id, updated_at]));
    const occurrenceRevisions = new Map(overrides.map(({ bill_id, nominal_date, updated_at }) => [`${bill_id}/${nominal_date}`, updated_at]));
    if (reviewedPaymentMatches.some((match) => revisions.get(match.bill_id) !== match.plan_revision ||
        (occurrenceRevisions.get(`${match.bill_id}/${match.nominal_date}`) ?? null) !== match.occurrence_revision)) {
      throw new Error('Bill schedules changed while checking their payment matches. Refresh and try again.');
    }
  }
  return { plans, overrides, statementPayments, reviewedPaymentMatches };
}

export async function fetchBillPlan(client: MinteaClient, scope: PlanScope, id: string, signal?: RequestSignal): Promise<BillPlanRow | null> {
  let lookup = client.from('recurring_bill_plans').select('*').eq('id', id)
    .eq('household_id', scope.householdId).eq('user_id', scope.userId);
  if (signal) lookup = lookup.abortSignal(signal);
  const { data, error } = await lookup.maybeSingle();
  if (error) throw new Error('Could not check the latest bill schedule. Try again.');
  return data;
}

export type CardStatementInput = {
  cardId: string;
  paymentAccountId: string;
  currency: string;
  statementDate: string;
  dueDate: string;
  statementCents: number;
  minimumCents: number;
  plannedCents: number | null;
};

export async function saveCardStatement(client: MinteaClient, householdId: string, input: CardStatementInput,
  previous?: Pick<CardStatementPlan, 'id' | 'updated_at'>,
) {
  return unwrap(await client.rpc('save_reviewed_card_statement', {
    p_household_id: householdId, p_card_id: input.cardId, p_payment_id: input.paymentAccountId, p_currency: input.currency,
    p_statement_date: input.statementDate, p_due_date: input.dueDate, p_statement_cents: input.statementCents,
    p_minimum_cents: input.minimumCents, p_planned_cents: input.plannedCents,
    p_plan_id: previous?.id ?? null, p_plan_revision: previous?.updated_at ?? null,
  }));
}

export async function saveBillPlan(
  client: MinteaClient,
  scope: PlanScope,
  input: BillPlanInput,
  id?: string,
  editedAt?: string,
  creationId?: string,
  signal?: RequestSignal,
): Promise<void> {
  if (signal?.aborted) throw new Error('The bill request was canceled before it started.');
  const table = client.from('recurring_bill_plans');
  if (id) {
    const patch = input.classification === 'bill'
      ? { ...input, review_renewal: false, reviewed_renewal_date: null }
      : input;
    if (!editedAt) throw new Error('Reopen the bill to review the latest schedule.');
    const edit = table.update(patch).eq('id', id).eq('updated_at', editedAt)
      .eq('household_id', scope.householdId).eq('user_id', scope.userId);
    const { data, error } = await (signal ? edit.abortSignal(signal) : edit).select('id').maybeSingle();
    if (!error && !data) throw new Error('This bill changed. Close the editor and refresh before editing again.');
    if (error) throw new Error('Could not save the bill. Refresh and try again.');
    return;
  }
  const insert = table.insert({ ...input, ...(creationId ? { id: creationId } : {}),
    user_id: scope.userId, household_id: scope.householdId });
  const { error } = await (signal ? insert.abortSignal(signal) : insert);
  if (error?.code === '23505') throw new Error('This bill is already tracked. Open its existing schedule to edit it.');
  if (error) throw new Error('Could not save the bill. Refresh and try again.');
}

export async function checkReviewedFinalBillChargeRequest(
  client: MinteaClient, scope: PlanScope, requestId: string, signal?: RequestSignal,
): Promise<'saved' | 'missing' | 'deleted'> {
  const unavailable = 'Could not verify the final charge. Check your Bills workspace.';
  if (signal?.aborted) throw new Error(unavailable);
  const request = client.rpc('check_reviewed_final_bill_charge_request', {
    p_household_id: scope.householdId, p_request_id: requestId,
  });
  const { data, error } = await (signal ? request.abortSignal(signal) : request);
  if (signal?.aborted || error || (data !== 'saved' && data !== 'missing' && data !== 'deleted')) {
    throw new Error(unavailable);
  }
  return data;
}

export async function readReviewedFinalBillCharge(
  client: MinteaClient, scope: PlanScope, reviewed: FinalBillReview, signal?: RequestSignal,
): Promise<string | null> {
  const unavailable = 'Could not check the final charge. Refresh Bills and try again.';
  if (signal?.aborted) throw new Error(unavailable);
  const request = client.rpc('read_reviewed_final_bill_charge', {
    p_household_id: scope.householdId, p_subscription_id: reviewed.billId,
    p_plan_revision: reviewed.revision, p_cancellation_date: reviewed.cancellationDate,
  });
  const { data, error } = await (signal ? request.abortSignal(signal) : request);
  if (signal?.aborted) throw new Error(unavailable);
  if (error) throw Object.assign(new Error(unavailable), { code: error.code });
  return data;
}

export async function saveReviewedFinalBillCharge(
  client: MinteaClient, scope: PlanScope, reviewed: FinalBillReview, input: BillPlanInput, requestId: string, signal?: RequestSignal,
): Promise<void> {
  if (signal?.aborted) throw new Error('The bill request was canceled before it started.');
  if (input.cadence !== 'once' || input.classification !== 'bill' || input.state !== 'tracked' || input.source_payment_id ||
    input.evidence_ids.length || input.month_anchor_day != null || input.review_renewal) {
    throw new Error('Review this final charge as a one-time bill before saving.');
  }
  const request = client.rpc('save_reviewed_final_bill_charge', {
    p_household_id: scope.householdId, p_request_id: requestId, p_subscription_id: reviewed.billId,
    p_plan_revision: reviewed.revision, p_cancellation_date: reviewed.cancellationDate,
    p_name: input.name, p_amount_cents: input.amount_cents, p_currency: input.currency,
    p_due_date: input.anchor_date, p_account_id: input.account_id,
  });
  const { data, error } = await (signal ? request.abortSignal(signal) : request);
  if (error?.code === '40001') throw new Error('The cancellation or final charge changed. Check the latest schedule.');
  if (error?.code === '23505') {
    const code = error.message === 'A final charge already exists for this cancellation. Find it in Manage.'
      ? 'final-charge-conflict' : error.code;
    throw Object.assign(new Error('A matching bill already exists. Check the saved schedules in Manage.'), { code });
  }
  if (error || data !== requestId) throw new Error('Could not confirm the final charge. Check the latest schedule before trying again.');
}

export async function updateBillPlan(
  client: MinteaClient,
  plan: Pick<BillPlanRow, 'id' | 'updated_at'>,
  patch: Partial<Pick<BillPlanRow, 'state' | 'amount_cents'>>,
) {
  const { data, error } = await client.from('recurring_bill_plans').update(patch)
    .eq('id', plan.id).eq('updated_at', plan.updated_at).select('id').maybeSingle();
  if (error) throw new Error('Could not update the bill. Refresh and try again.');
  if (!data) throw new Error('This bill changed. Review the latest schedule before updating it.');
}

export async function updateSubscriptionReview(
  client: MinteaClient,
  scope: PlanScope,
  id: string,
  revision: string,
  patch: SubscriptionReviewPatch,
  signal?: RequestSignal,
) {
  let write = client.from('recurring_bill_plans').update(patch)
    .eq('id', id).eq('user_id', scope.userId).eq('household_id', scope.householdId)
    .eq('classification', 'subscription').eq('state', 'tracked').eq('updated_at', revision)
    .select('id');
  if (signal) write = write.abortSignal(signal);
  const { data, error } = await write.maybeSingle();
  if (error) throw new Error('Could not save the subscription update. Try again.');
  if (!data) throw new Error('This subscription changed. Refresh and review the latest schedule.');
}

export async function adoptManualSubscriptionPrice(
  client: MinteaClient,
  scope: PlanScope,
  id: string,
  revision: string,
  evidence: BillPayment & { nominalDate: IsoDate; dueDate: IsoDate },
  today: IsoDate,
) {
  const { data, error } = await client.rpc('adopt_manual_subscription_price', {
    p_household_id: scope.householdId, p_bill_id: id, p_plan_revision: revision,
    p_nominal_date: evidence.nominalDate, p_due_date: evidence.dueDate, p_reporting_date: today,
    p_payment_id: evidence.id, p_payment_date: evidence.date, p_amount_cents: evidence.amountCents,
  });
  if (error) throw new Error('Could not save the subscription update. Try again.');
  if (!data) throw new Error('The charge or subscription changed. Refresh and review the current amount before applying it.');
}

export async function removeBillPlan(client: MinteaClient, plan: Pick<BillPlanRow, 'id' | 'updated_at'>) {
  const { data, error } = await client.from('recurring_bill_plans').delete()
    .eq('id', plan.id).eq('updated_at', plan.updated_at).select('id').maybeSingle();
  if (error) throw new Error('Could not stop tracking this bill. Refresh and try again.');
  if (!data) throw new Error('This bill changed. Close this message and review the latest schedule.');
}

export async function saveBillOccurrence(
  client: MinteaClient,
  occurrence: Omit<BillOccurrenceRow, 'updated_at'>,
  revision: string | null,
  planRevision: string,
  signal?: RequestSignal,
) {
  const request = client.rpc('save_reviewed_bill_occurrence', {
    p_bill_id: occurrence.bill_id,
    p_plan_revision: planRevision,
    p_nominal_date: occurrence.nominal_date,
    p_occurrence_revision: revision,
    p_status: occurrence.status,
    p_moved_date: occurrence.moved_date,
    p_ignored_payment_ids: occurrence.ignored_payment_ids,
  });
  const { data, error } = await (signal ? request.abortSignal(signal) : request);
  if (error?.code === '40001') throw new Error('This bill or payment changed. Review the latest schedule.');
  if (error) throw new Error('Could not update the due date. Refresh and try again.');
  if (!data) throw new Error('This bill or due date changed. Review the latest schedule.');
}

export * from '../domain/billCalendar';
