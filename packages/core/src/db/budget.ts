import type { MinteaClient } from './client';
import { unwrap } from './client';
import { fetchAccounts } from './accounts';
import { readExportPages } from '../domain/exportPages';
import {
  BUDGET_CURRENCY, budgetMonth, budgetMonthRange, describeIrregularBudget, planIrregularBudgetRepeat, sharedBudgetActivity, shiftBudgetMonth,
  type IrregularBudgetSchedule, type MonthlyBudgetBucket,
} from '../domain/budget';
import {
  breakdownByCategory,
  buildGroupTypeByCategoryId,
  reportCurrencyCode,
  reportableTransactions,
  type BreakdownRow,
} from '../domain/reports';
import type { BudgetCategoryPlanRow, BudgetIrregularCadence, BudgetIrregularFundingKind, BudgetIrregularFundingRow, BudgetIrregularTargetRow, BudgetMonthCapRow } from '../types/database';
import { fetchReportPeriod, type ReportPeriodData } from './reports';

export type BudgetMonthActivity = {
  rows: BreakdownRow[];
  otherCurrencies: string[];
  accountCurrencies?: string[];
  truncated: boolean;
  familyAccountIds?: string[];
};

async function fetchSharedBudgetPeriod(
  client: MinteaClient, range: { start: string; end: string }, householdId: string, currency?: string,
) {
  const accountIds = (await fetchAccounts(client)).filter((account) => account.household_id === householdId &&
    account.visibility === 'family' && !account.deleted_at && !account.merged_into_account_id).map(({ id }) => id).sort();
  const period = await fetchReportPeriod(client, range, false, { householdId, accountIds: new Set(accountIds), familyOnly: true, ...(currency ? { currency } : {}) });
  return { ...period, accountIds };
}

async function withBudgetSourceRevision<T extends object>(client: MinteaClient, householdId: string, range: { start: string; end: string }, read: () => Promise<T>) {
  const revision = async () => unwrap(await client.rpc('read_budget_source_revision', {
    p_household_id: householdId, p_start: range.start, p_end: range.end,
  }));
  const sourceRevision = await revision();
  const data = await read();
  if (sourceRevision !== await revision()) throw new Error('Family spending or budget eligibility changed while loading. Review the latest amounts.');
  return { ...data, sourceRevision };
}

export async function fetchBudgetPlans(
  client: MinteaClient,
  month: string,
  householdId?: string,
): Promise<BudgetCategoryPlanRow[]> {
  const date = budgetMonth(month);
  return readExportPages(async (cursor, size) => {
    let query = client.from('budget_category_plans').select('*').eq('month', date).order('id').limit(size);
    if (householdId) query = query.eq('household_id', householdId);
    if (cursor) query = query.gt('id', cursor);
    return unwrap(await query);
  });
}

export async function fetchBudgetSpending(
  client: MinteaClient,
  month: string,
  through?: string,
  scope: 'personal' | 'shared' = 'personal',
  householdId?: string,
): Promise<BudgetMonthActivity> {
  const range = budgetMonthRange(month);
  if (through && through < range.start) {
    return { rows: [], otherCurrencies: [], truncated: false };
  }
  const bounds = {
    start: range.start,
    end: through && through < range.end ? through : range.end,
  };
  const shared = scope === 'shared' && householdId ? await fetchSharedBudgetPeriod(client, bounds, householdId) : null;
  const personalAccounts = scope === 'personal' && householdId
    ? (await fetchAccounts(client)).filter((account) => account.household_id === householdId &&
      !account.deleted_at && !account.merged_into_account_id)
    : undefined;
  const personal = householdId && personalAccounts
    ? { householdId, accountIds: new Set(personalAccounts.map(({ id }) => id)) }
    : undefined;
  const accountScope = personalAccounts ? {
    accountCurrencies: [...new Set(personalAccounts.map(({ currency }) => reportCurrencyCode(currency))
      .filter((currency): currency is string => currency !== null))].sort(),
  } : {};
  const period = shared ?? await fetchReportPeriod(client, bounds, false, personal);
  if (scope === 'personal' && !personal && period.transactions.some(({ account }) => !account)) {
    throw new Error('The accounts in this budget changed. Refresh to check access again.');
  }
  const activity = budgetMonthActivity(period, scope, householdId);
  if (!activity.truncated || !personal) return { ...activity, ...accountScope };

  // A busy foreign-currency ledger can exhaust the general read even when
  // the USD budget fits. Keep the detected foreign codes as a navigation hint.
  const usd = await fetchReportPeriod(client, bounds, false, { ...personal, currency: BUDGET_CURRENCY });
  return { ...budgetMonthActivity(usd, scope, householdId), ...accountScope, otherCurrencies: activity.otherCurrencies };
}

function budgetMonthActivity(
  { transactions, categories, groups, truncated, accountIds }: ReportPeriodData & { accountIds?: string[] },
  scope: 'personal' | 'shared', householdId?: string,
): BudgetMonthActivity {
  const types = buildGroupTypeByCategoryId(categories, groups);
  const householdActivity = householdId ? transactions.filter((row) => row.household_id === householdId) : transactions;
  const activity = scope === 'shared' ? sharedBudgetActivity(householdActivity) : householdActivity;
  const { rows } = breakdownByCategory(
    activity.filter((row) => reportCurrencyCode(row.currency) === BUDGET_CURRENCY),
    types,
  );
  const otherCurrencies = [...new Set(
    reportableTransactions(activity, types).flatMap((row) => {
      const currency = reportCurrencyCode(row.currency);
      return currency && currency !== BUDGET_CURRENCY ? [currency] : [];
    }),
  )].sort();
  return { rows, otherCurrencies, truncated, ...(accountIds ? { familyAccountIds: accountIds } : {}) };
}

export function fetchReviewedBudgetCarry(client: MinteaClient, sourceMonth: string, householdId: string) {
  const range = budgetMonthRange(sourceMonth);
  return withBudgetSourceRevision(client, householdId, range, async () =>
    budgetMonthActivity(await fetchSharedBudgetPeriod(client, range, householdId, BUDGET_CURRENCY), 'shared', householdId));
}

/** Average net expense activity across the three completed months ending here. */
export async function fetchBudgetSuggestions(
  client: MinteaClient,
  lastMonth: string,
  householdId?: string,
): Promise<Map<string, number>> {
  return (await fetchBudgetSuggestionHistory(client, lastMonth, householdId)).suggestions;
}

export async function fetchBudgetSuggestionHistory(client: MinteaClient, lastMonth: string, householdId?: string) {
  const months = [-2, -1, 0].map((offset) => shiftBudgetMonth(lastMonth, offset));
  const range = { start: months[0]!, end: budgetMonthRange(lastMonth).end };
  const shared = householdId ? await fetchSharedBudgetPeriod(client, range, householdId, BUDGET_CURRENCY) : null;
  const accountIds = shared?.accountIds ?? [];
  const { transactions, categories, groups, truncated } = shared ?? await fetchReportPeriod(client, range);
  const types = buildGroupTypeByCategoryId(categories, groups);
  const usd = sharedBudgetActivity(transactions).filter((row) =>
    reportCurrencyCode(row.currency) === BUDGET_CURRENCY && (!householdId || row.household_id === householdId));
  const observed = new Set(reportableTransactions(usd, types).map((row) => row.date.slice(0, 7)));
  const missingMonths = months.filter((month) => !observed.has(month.slice(0, 7)));
  const suggestions = new Map<string, number>();
  const outOfRange = new Set<string>();

  if (!truncated && !missingMonths.length) {
    for (const { id, amountCents } of breakdownByCategory(usd, types).rows) {
      if (!Number.isSafeInteger(amountCents)) outOfRange.add(id);
      else if (amountCents > 0) suggestions.set(id, Number((BigInt(amountCents) + 1n) / 3n));
    }
  }
  return { suggestions, outOfRange, missingMonths, range, truncated, accountIds, categories, groups };
}

export function fetchReviewedBudgetSuggestionHistory(client: MinteaClient, lastMonth: string, householdId: string) {
  const range = { start: shiftBudgetMonth(lastMonth, -2), end: budgetMonthRange(lastMonth).end };
  return withBudgetSourceRevision(client, householdId, range, () => fetchBudgetSuggestionHistory(client, lastMonth, householdId));
}

export async function applyBudgetHistoryReset(client: MinteaClient, input: {
  householdId: string;
  month: string;
  accountIds: string[];
  sourceRevision: string;
  rows: { categoryId: string; categoryUpdatedAt: string; plannedCents: number; expectedPlan: Pick<BudgetCategoryPlanRow, 'id' | 'updated_at'> | null }[];
}): Promise<number> {
  if (!input.rows.length || input.rows.some(({ plannedCents }) => !Number.isSafeInteger(plannedCents) || plannedCents <= 0)) {
    throw new Error('Review the suggested limits before saving.');
  }
  return unwrap(await client.rpc('apply_budget_history_reset', {
    p_household_id: input.householdId, p_month: budgetMonth(input.month), p_family_accounts: input.accountIds,
    p_source_revision: input.sourceRevision,
    p_rows: input.rows.map(({ categoryId, categoryUpdatedAt, plannedCents, expectedPlan }) => ({
      category_id: categoryId, category_updated_at: categoryUpdatedAt, planned_cents: plannedCents, expected_id: expectedPlan?.id ?? null,
      expected_updated_at: expectedPlan?.updated_at ?? null,
    })),
  }));
}

export async function applyReviewedBudgetCopy(client: MinteaClient, input: {
  householdId: string;
  month: string;
  sourceRevision: string | null;
  rows: { categoryId: string; categoryUpdatedAt: string; plannedCents: number; carryForwardCents: number;
    includeCarry: boolean; sourceId: string; sourceUpdatedAt: string }[];
}): Promise<number> {
  return unwrap(await client.rpc('apply_reviewed_budget_copy', {
    p_household_id: input.householdId, p_month: budgetMonth(input.month), p_source_revision: input.sourceRevision,
    p_rows: input.rows.map((row) => ({ category_id: row.categoryId, category_updated_at: row.categoryUpdatedAt,
      planned_cents: row.plannedCents, carry_forward_cents: row.carryForwardCents, include_carry: row.includeCarry,
      source_id: row.sourceId, source_updated_at: row.sourceUpdatedAt })),
  }));
}

export async function applyReviewedBudgetCarry(client: MinteaClient, input: {
  householdId: string;
  month: string;
  sourceRevision: string;
  rows: { categoryId: string; categoryUpdatedAt: string; sourceId: string; sourceUpdatedAt: string;
    destinationId: string; destinationUpdatedAt: string; plannedCents: number }[];
}): Promise<number> {
  return unwrap(await client.rpc('apply_reviewed_budget_carry', {
    p_household_id: input.householdId, p_month: budgetMonth(input.month), p_source_revision: input.sourceRevision,
    p_rows: input.rows.map((row) => ({ category_id: row.categoryId, category_updated_at: row.categoryUpdatedAt,
      source_id: row.sourceId, source_updated_at: row.sourceUpdatedAt,
      destination_id: row.destinationId, destination_updated_at: row.destinationUpdatedAt, planned_cents: row.plannedCents })),
  }));
}

type MonthlyPlanWrite = {
  householdId: string;
  categoryId: string;
  month: string;
  plannedCents: number;
  bucketType?: MonthlyBudgetBucket;
  expectedPlan?: Pick<BudgetCategoryPlanRow, 'id' | 'updated_at' | 'planned_cents'> | null;
};

export async function saveBudgetPlan(client: MinteaClient, input: MonthlyPlanWrite): Promise<BudgetCategoryPlanRow> {
  if (!Number.isSafeInteger(input.plannedCents) || input.plannedCents < 0) {
    throw new Error('Budgeted amount must be a non-negative whole number of cents.');
  }
  const table = client.from('budget_category_plans');
  const month = budgetMonth(input.month);
  const values = {
    planned_cents: input.plannedCents,
    ...(input.bucketType ? { bucket_type: input.bucketType } : {}),
    ...(input.expectedPlan?.planned_cents === input.plannedCents ? {} : { carry_forward_cents: 0 }),
  };
  const write = input.expectedPlan
    ? table.update(values).eq('id', input.expectedPlan.id)
      .eq('household_id', input.householdId).eq('category_id', input.categoryId)
      .eq('month', month).eq('updated_at', input.expectedPlan.updated_at)
    : table.upsert({
      ...values,
      household_id: input.householdId,
      category_id: input.categoryId,
      month,
    }, { onConflict: 'category_id,month', ignoreDuplicates: input.expectedPlan === null });
  const { data, error } = await write.select().maybeSingle();
  if (error) unwrap({ data, error });
  if (!data) throw new Error('This limit changed. Close the editor and open the latest plan.');
  return data;
}

export async function deleteBudgetPlan(client: MinteaClient, id: string, updatedAt?: string): Promise<void> {
  let write = client.from('budget_category_plans').delete().eq('id', id);
  if (updatedAt) write = write.eq('updated_at', updatedAt);
  const { data, error } = await write.select('id').maybeSingle();
  if (error) throw new Error(error.message);
  if (updatedAt && !data) throw new Error('This limit changed. Close the editor and open the latest plan.');
}

/** Copies only missing category plans, preserving any choices already made. */
export async function copyBudgetPlans(
  client: MinteaClient,
  input: { householdId: string; fromMonth: string; toMonth: string; categoryIds?: string[] },
): Promise<BudgetCategoryPlanRow[]> {
  const [source, destination] = await Promise.all([
    fetchBudgetPlans(client, input.fromMonth, input.householdId),
    fetchBudgetPlans(client, input.toMonth, input.householdId),
  ]);
  const present = new Set(destination.map((plan) => plan.category_id));
  const allowed = input.categoryIds ? new Set(input.categoryIds) : null;
  const rows = source.filter((plan) =>
    !present.has(plan.category_id) && (!allowed || allowed.has(plan.category_id)),
  ).map((plan) => ({
    categoryId: plan.category_id,
    plannedCents: plan.planned_cents - (plan.carry_forward_cents ?? 0),
    carryForwardCents: 0,
    bucketType: plan.bucket_type,
  }));
  return insertMissingBudgetPlans(client, { householdId: input.householdId, month: input.toMonth, rows });
}

/** Save a reviewed batch without overwriting limits added while it was open. */
export async function insertMissingBudgetPlans(
  client: MinteaClient,
  input: {
    householdId: string;
    month: string;
    rows: Array<{ categoryId: string; plannedCents: number; carryForwardCents: number; bucketType?: MonthlyBudgetBucket }>;
  },
): Promise<BudgetCategoryPlanRow[]> {
  if (!input.rows.length) return [];
  const month = budgetMonth(input.month);
  const inserts = input.rows.map((row) => {
    const baseCents = row.plannedCents - row.carryForwardCents;
    if (!Number.isSafeInteger(row.plannedCents) || row.plannedCents < 0 ||
        !Number.isSafeInteger(row.carryForwardCents) ||
        !Number.isSafeInteger(baseCents) || baseCents < 0) {
      throw new Error('Enter valid budget limits in whole cents.');
    }
    return {
      household_id: input.householdId,
      category_id: row.categoryId,
      month,
      planned_cents: row.plannedCents,
      carry_forward_cents: row.carryForwardCents,
      bucket_type: row.bucketType ?? 'flexible',
    };
  });

  return unwrap(await client
    .from('budget_category_plans')
    .upsert(inserts, { onConflict: 'category_id,month', ignoreDuplicates: true })
    .select());
}

export async function fetchBudgetMonthCap(
  client: MinteaClient,
  householdId: string,
  month: string,
): Promise<BudgetMonthCapRow | null> {
  const { data, error } = await client.from('budget_month_caps')
    .select('*')
    .eq('household_id', householdId)
    .eq('month', budgetMonth(month))
    .maybeSingle();
  if (error) unwrap({ data, error });
  return data;
}

export async function fetchWeeklyBudgetReviewRevision(client: MinteaClient, householdId: string, month: string) {
  const row = unwrap(await client.rpc('read_weekly_budget_review_revision', {
    p_household_id: householdId, p_month: budgetMonth(month),
  }).single());
  if (!row.revision) throw new Error('Posted totals are incomplete. The cap was not saved.');
  return { revision: row.revision, reportingDay: row.reporting_day, viewerId: row.viewer_id };
}

export async function saveReviewedWeeklyBudgetCap(client: MinteaClient, input: {
  householdId: string; month: string; capCents: number; revision: string;
  expectedCapCents: number | null; expectedCapRevision: string | null;
}): Promise<void> {
  const { error } = await client.rpc('apply_reviewed_weekly_budget_cap', {
    p_household_id: input.householdId, p_month: budgetMonth(input.month), p_cap_cents: input.capCents,
    p_review_revision: input.revision, p_expected_cap_cents: input.expectedCapCents,
    p_expected_cap_updated_at: input.expectedCapRevision,
  });
  if (error) throw Object.assign(new Error(error.message), { code: error.code });
}

export async function saveBudgetMonthCap(
  client: MinteaClient,
  input: { householdId: string; month: string; capCents: number; lastUpdated?: string },
): Promise<void> {
  if (!Number.isSafeInteger(input.capCents) || input.capCents < 0) {
    throw new Error('Enter a valid spending cap in whole cents.');
  }
  const month = budgetMonth(input.month);
  const table = client.from('budget_month_caps');
  const write = input.lastUpdated
    ? table.update({ cap_cents: input.capCents })
      .eq('household_id', input.householdId).eq('month', month).eq('updated_at', input.lastUpdated)
    : table.upsert({
      household_id: input.householdId,
      month,
      cap_cents: input.capCents,
    }, { onConflict: 'household_id,month', ignoreDuplicates: true });
  const { data, error } = await write.select('month');
  if (error) unwrap({ data, error });
  if (!data?.length) throw new Error('This month’s cap changed. Review the latest amount and try again.');
}

export async function deleteBudgetMonthCap(
  client: MinteaClient,
  input: { householdId: string; month: string; lastUpdated: string },
): Promise<void> {
  const { data, error } = await client.from('budget_month_caps')
    .delete()
    .eq('household_id', input.householdId)
    .eq('month', budgetMonth(input.month))
    .eq('updated_at', input.lastUpdated)
    .select('month');
  if (error) unwrap({ data, error });
  if (!data?.length) throw new Error('This month’s cap changed. Review the latest amount and try again.');
}


export function irregularBudgetTarget(row: BudgetIrregularTargetRow): IrregularBudgetSchedule {
  return {
    startMonth: row.start_month, dueMonth: row.due_month,
    dueDate: row.due_date, targetCents: row.target_cents, openingCents: row.opening_cents,
  };
}

export type IrregularBudgetFundingCheck = Omit<BudgetIrregularFundingRow, 'owner_user_id' | 'household_id' | 'request_id' | 'target_revision'>;

export function fetchIrregularBudgetFunding(
  client: MinteaClient,
  scope: { householdId: string; userId: string },
  signal?: Parameters<ReturnType<MinteaClient['rpc']>['abortSignal']>[0],
) {
  return readExportPages<IrregularBudgetFundingCheck>(async (cursor, size) => {
    let query = client.from('budget_irregular_funding_checks')
      .select('id,target_id,target_label,target_cents,target_due_on,position,previous_entry_id,recorded_on,balance_cents,kind,created_at')
      .eq('owner_user_id', scope.userId).eq('household_id', scope.householdId).order('id').limit(size);
    if (cursor) query = query.gt('id', cursor);
    if (signal) query = query.abortSignal(signal);
    return unwrap(await query);
  }, undefined, { signal });
}

export type IrregularBudgetFundingWrite = {
  householdId: string;
  targetId: string;
  targetRevision: string;
  previousEntryId: string | null;
  requestId: string;
  recordedOn: string;
  balanceCents: number;
  kind: BudgetIrregularFundingKind;
};

export async function recordIrregularBudgetFunding(client: MinteaClient, input: IrregularBudgetFundingWrite) {
  return unwrap(await client.rpc('record_budget_irregular_funding', {
    p_household_id: input.householdId, p_target_id: input.targetId, p_expected_target_updated_at: input.targetRevision,
    p_previous_entry_id: input.previousEntryId, p_request_id: input.requestId, p_recorded_on: input.recordedOn,
    p_balance_cents: input.balanceCents, p_kind: input.kind,
  }));
}

export async function setIrregularBudgetDueDate(client: MinteaClient, target: Pick<BudgetIrregularTargetRow, 'id' | 'household_id' | 'updated_at'>, date: string | null) {
  return unwrap(await client.rpc('set_budget_irregular_due_date', {
    p_household_id: target.household_id, p_target_id: target.id, p_expected_target_updated_at: target.updated_at, p_due_date: date,
  }));
}

export async function fetchIrregularBudgetTargets(
  client: MinteaClient,
  householdId: string,
): Promise<BudgetIrregularTargetRow[]> {
  return readExportPages(async (cursor, size) => {
    let query = client.from('budget_irregular_targets').select('*')
      .eq('household_id', householdId).order('id').limit(size);
    if (cursor) query = query.gt('id', cursor);
    return unwrap(await query);
  });
}

export async function saveIrregularBudgetTarget(
  client: MinteaClient,
  scope: { householdId: string; categoryId: string },
  target: IrregularBudgetSchedule,
  expected?: Pick<BudgetIrregularTargetRow, 'id' | 'updated_at'>,
): Promise<void> {
  describeIrregularBudget(target);
  const table = client.from('budget_irregular_targets');
  const values = {
    start_month: budgetMonth(target.startMonth),
    due_month: budgetMonth(target.dueMonth),
    target_cents: target.targetCents,
    opening_cents: target.openingCents,
  };
  const write = expected
    ? table.update(values).eq('id', expected.id).eq('household_id', scope.householdId)
      .eq('category_id', scope.categoryId).eq('updated_at', expected.updated_at)
    : table.insert({ ...values, household_id: scope.householdId, category_id: scope.categoryId });
  const { data, error } = await write.select('id').maybeSingle();
  if (error?.code === '23505') throw new Error('This category has another irregular target in those months. Choose a period that does not overlap.');
  if (error) throw new Error('Could not save this target. Check that the category is still in your budget.');
  if (!data) throw new Error('This target changed. Close the editor and open the latest target.');
}

export async function deleteIrregularBudgetTarget(
  client: MinteaClient,
  target: Pick<BudgetIrregularTargetRow, 'id' | 'household_id' | 'updated_at'>,
): Promise<void> {
  const { data, error } = await client.from('budget_irregular_targets').delete()
    .eq('id', target.id).eq('household_id', target.household_id)
    .eq('updated_at', target.updated_at).select('id').maybeSingle();
  if (error) throw new Error('Could not remove this target.');
  if (!data) throw new Error('This target changed. Close the editor and open the latest target.');
}

export async function createIrregularBudgetRepeat(
  client: MinteaClient,
  scope: { householdId: string; categoryId: string },
  review: { requestId: string; cadence: BudgetIrregularCadence; count: number; schedule: IrregularBudgetSchedule },
): Promise<void> {
  const { schedule, cadence, count, requestId } = review;
  planIrregularBudgetRepeat(schedule, cadence, count);
  unwrap(await client.rpc('create_budget_irregular_repeat', {
    p_household_id: scope.householdId,
    p_category_id: scope.categoryId,
    p_request_id: requestId,
    p_cadence: cadence,
    p_cycle_count: count,
    p_start: budgetMonth(schedule.startMonth),
    p_due: budgetMonth(schedule.dueMonth),
    p_target_cents: schedule.targetCents,
    p_opening_cents: schedule.openingCents,
  }));
}

export async function applyIrregularBudgetRepeatChange(
  client: MinteaClient,
  scope: { householdId: string; seriesId: string },
  cycles: readonly Pick<BudgetIrregularTargetRow, 'id' | 'updated_at'>[],
  targetCents?: number,
): Promise<void> {
  unwrap(await client.rpc('apply_budget_irregular_repeat_change', {
    p_household_id: scope.householdId,
    p_series_id: scope.seriesId,
    p_expected_cycles: cycles.map(({ id, updated_at }) => ({ id, updated_at })),
    p_target_cents: targetCents ?? null,
  }));
}
