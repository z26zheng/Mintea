import { useRef, useState, type RefObject } from 'react';
import { Text, View } from 'react-native';
import { onlineManager, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { randomUUID } from 'expo-crypto';
import {
  fetchInvestmentDisposals, formatFullDate, formatHoldingMicros, formatHoldingMoney, investmentDisposalAmounts,
  investmentDisposalsKey, isCashFlowDate, saveInvestmentDisposal,
  summarizeInvestmentDisposals, type AccountRow, type InvestmentDisposalFields, type InvestmentDisposalRow, type InvestmentHoldingRow,
  type MinteaClient,
} from '@mintea/core';

import { AccountPicker } from '../AccountPicker';
import { BudgetDialog } from '../budget/BudgetDialog';
import { DateInput } from '../DateInput';
import { DialogFocusReturn } from '../DialogFocusReturn';
import { Button, ErrorNotice, Field, Skeleton } from '../ui';
import { AnnualSaleStatement } from './AnnualSaleStatement';
import { holdingInputCents, holdingInputMicros } from './holdingInputs';
import { InvestmentSaleLotReview, SaleLotReceipt } from './InvestmentSaleLotReview';

const TEXT = 'text-sm leading-5 text-ink-600 dark:text-ink-300';
const TITLE = 'text-base font-semibold text-ink-900 dark:text-ink-50';
const PAGE = 12;

type SaleDraft = {
  id: string; revision: number; accountId: string; currency: string;
  date: string; name: string; ticker: string; quantity: string; gross: string; fees: string; basis: string;
};
type ReviewedSale = Parameters<typeof saveInvestmentDisposal>[1] & { accountName: string };

function exactDecimal(cents: number) {
  const amount = BigInt(cents);
  return `${amount / 100n}.${String(amount % 100n).padStart(2, '0')}`;
}

function saleDraft(account: AccountRow, today: string, row?: InvestmentDisposalRow): SaleDraft {
  return {
    id: row?.id ?? randomUUID(), revision: row?.revision ?? 0, accountId: account.id, currency: row?.currency ?? account.currency,
    date: row?.trade_date ?? today, name: row?.security_name ?? '', ticker: row?.ticker ?? '',
    quantity: row ? formatHoldingMicros(row.quantity_micros) : '', gross: row ? exactDecimal(row.gross_proceeds_cents) : '',
    fees: row ? exactDecimal(row.selling_fees_cents) : '', basis: row?.cost_basis_cents != null ? exactDecimal(row.cost_basis_cents) : '',
  };
}

function draftFields(draft: SaleDraft, today: string) {
  const quantity = holdingInputMicros(draft.quantity);
  const gross = holdingInputCents(draft.gross);
  const fees = draft.fees.trim() ? holdingInputCents(draft.fees) : 0;
  const basis = draft.basis.trim() ? holdingInputCents(draft.basis) : null;
  const ticker = draft.ticker.trim().toUpperCase() || null;
  const name = draft.name.trim();
  const errors = {
    date: !isCashFlowDate(draft.date) || draft.date > today ? 'Use today or an earlier trade date.' : undefined,
    name: !name ? 'Enter the security name on your statement.' : undefined,
    ticker: ticker && !/^[A-Z0-9][A-Z0-9.:/-]{0,15}$/.test(ticker) ? 'Use the ticker shown on the statement.' : undefined,
    quantity: !quantity ? 'Enter a positive quantity with up to six decimal places.' : undefined,
    gross: gross === null ? 'Enter the gross proceeds with up to two decimal places.' : undefined,
    fees: fees === null ? 'Enter fees with up to two decimal places.' : undefined,
    basis: draft.basis.trim() && basis === null ? 'Enter an amount or leave the basis blank.' : undefined,
  };
  const fields: InvestmentDisposalFields | null = Object.values(errors).some(Boolean) || !quantity || gross === null || fees === null
    ? null : {
      currency: draft.currency, trade_date: draft.date, security_name: name, ticker, quantity_micros: quantity,
      gross_proceeds_cents: gross, selling_fees_cents: fees, cost_basis_cents: basis,
    };
  return { errors, fields };
}

function SaleAmounts({ fields }: { fields: InvestmentDisposalFields }) {
  const { currency } = fields;
  const { netProceeds, gain } = investmentDisposalAmounts(fields);
  return (
    <View className="gap-1">
      <Text className={TEXT}>Gross proceeds {formatHoldingMoney(fields.gross_proceeds_cents, currency)}</Text>
      <Text className={TEXT}>Selling fees {formatHoldingMoney(fields.selling_fees_cents, currency)}</Text>
      <Text className={TEXT}>Net proceeds {formatHoldingMoney(netProceeds, currency)}</Text>
      <Text className={TEXT}>Cost basis {fields.cost_basis_cents === null ? 'unknown' : formatHoldingMoney(fields.cost_basis_cents, currency)}</Text>
      <Text className={TITLE}>{gain === null ? 'Gain or loss unavailable' : `Realized gain / loss ${formatHoldingMoney(gain, currency, true)}`}</Text>
    </View>
  );
}

export function RecordedInvestmentSales({
  client, userId, householdId, accounts, positions, positionsReady, selectedId, today, visible, close, refreshAccounts, opener,
}: {
  client: MinteaClient; userId: string; householdId: string; accounts: AccountRow[];
  positions: InvestmentHoldingRow[]; positionsReady: boolean;
  selectedId: string | null; today: string; visible: boolean; close: () => void; refreshAccounts: () => Promise<unknown>;
  opener?: RefObject<View | null>;
}) {
  const queryClient = useQueryClient();
  const key = investmentDisposalsKey(userId, householdId);
  const query = useQuery({
    queryKey: [...key, selectedId],
    queryFn: ({ signal }) => fetchInvestmentDisposals(client, householdId, selectedId, signal),
    enabled: visible, retry: false, gcTime: 0,
    refetchOnMount: 'always', refetchOnWindowFocus: 'always', refetchOnReconnect: 'always',
  });
  const [chosenCurrency, setCurrency] = useState<string>();
  const [year, setYear] = useState<string>();
  const [includeVoided, setIncludeVoided] = useState(false);
  const [limit, setLimit] = useState(PAGE);
  const [draft, setDraft] = useState<SaleDraft>();
  const [review, setReview] = useState<ReviewedSale>();
  const [detail, setDetail] = useState<string>();
  const [reconcileId, setReconcileId] = useState<string>();
  const [reconciling, setReconciling] = useState(false);
  const [picking, setPicking] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const [notice, setNotice] = useState('');
  const [annual, setAnnual] = useState(false);
  const sending = useRef(false);
  const sendingLots = useRef(false);

  const records = query.data ?? [];
  const currencies = [...new Set(records.map((row) => row.currency))].sort();
  const currency = chosenCurrency && currencies.includes(chosenCurrency) ? chosenCurrency : currencies[0];
  const currencyRows = records.filter((row) => row.currency === currency);
  const years = [...new Set(currencyRows.map(({ trade_date }) => trade_date.slice(0, 4)))].sort().reverse();
  const periodRecords = year && years.includes(year) ? currencyRows.filter(({ trade_date }) => trade_date.startsWith(year)) : currencyRows;
  const totals = currency ? summarizeInvestmentDisposals(periodRecords, currency) : null;
  const shown = periodRecords.filter(({ voided_at }) => includeVoided || voided_at === null)
    .sort((a, b) => b.trade_date.localeCompare(a.trade_date) || a.id.localeCompare(b.id));

  const firstAccount = accounts.find(({ id }) => id === selectedId) ?? (!selectedId ? accounts[0] : undefined);
  const availableAccount = accounts.find(({ id }) => id === draft?.accountId);
  const currentSale = review && records.find(({ id }) => id === review.id);
  const currentAccount = review && accounts.find(({ id }) => id === review.account.id);
  const changed = !!review && (currentAccount?.updated_at !== review.account.updated_at || (currentSale?.revision ?? 0) !== review.revision);
  const ready = visible && query.isSuccess && query.fetchStatus === 'idle';
  const reconciliationSale = records.find(({ id }) => id === reconcileId);
  const reconciliationAccount = accounts.find(({ id }) => id === reconciliationSale?.account_id);
  const mutation = useMutation({
    networkMode: 'always',
    retry: false,
    meta: { shareChanges: false },
    mutationFn: (entry: ReviewedSale) => {
      if (!onlineManager.isOnline() || !visible) throw new Error('Connect to save this reviewed sale.');
      return saveInvestmentDisposal(client, entry);
    },
    onSuccess: async (_, entry) => {
      setDraft(undefined);
      setReview(undefined);
      setDetail(entry.id);
      setCurrency(entry.fields.currency);
      setYear(undefined);
      if (entry.voided) setIncludeVoided(true);
      setNotice(entry.voided ? 'Sale voided.' : 'Recorded sale saved.');
      await queryClient.invalidateQueries({ queryKey: key });
    },
    onError: async () => { await Promise.all([query.refetch(), refreshAccounts()]); },
    onSettled: () => { sending.current = false; },
  });

  function start(account: AccountRow, row?: InvestmentDisposalRow) {
    setAttempted(false);
    setNotice('');
    mutation.reset();
    setDraft(saleDraft(account, today, row));
  }

  function stage() {
    if (!draft || !availableAccount || !ready) return;
    setAttempted(true);
    const fields = draftFields(draft, today).fields;
    if (!fields) return;
    mutation.reset();
    const accountName = records.find(({ id }) => id === draft.id)?.account_name ?? availableAccount.name;
    setReview({
      householdId, account: availableAccount, accountName, id: draft.id, revision: draft.revision,
      fields, voided: false,
    });
  }

  function confirm() {
    if (!review || changed || !ready || sending.current) return;
    sending.current = true;
    mutation.mutate(review);
  }

  const draftErrors = attempted && draft ? draftFields(draft, today).errors : null;
  const options = selectedId ? accounts.filter(({ id }) => id === selectedId) : accounts;
  if (!visible) return null;

  return (
    <>
      <DialogFocusReturn fallback={opener} />
      <BudgetDialog headingLevel={2} title={reconcileId ? 'Purchase lot reconciliation' : review ? 'Review recorded sale'
        : draft ? draft.revision ? 'Correct recorded sale' : 'Record a sale' : annual ? 'Annual sales statement' : 'Recorded sales'}
        busy={mutation.isPending || reconciling} close={() => { if (!sending.current && !sendingLots.current) close(); }}>
        {reconcileId ? reconciliationSale && reconciliationAccount && !reconciliationSale.voided_at ? (
          <InvestmentSaleLotReview key={reconcileId} client={client} userId={userId} householdId={householdId}
            account={reconciliationAccount} sale={reconciliationSale} positions={positions} positionsReady={positionsReady} ready={ready}
            onBack={() => setReconcileId(undefined)} onBusy={(busy) => { sendingLots.current = busy; setReconciling(busy); }}
            onSaved={(row) => {
              queryClient.setQueryData<InvestmentDisposalRow[]>([...key, selectedId], (previous) =>
                previous?.map((existing) => existing.id === row.id ? row : existing));
              setReconcileId(undefined);
              setDetail(row.id);
              setNotice(row.lot_reconciliation?.status === 'applied' ? 'Purchase lots reconciled.'
                : row.lot_reconciliation?.status === 'undone' ? 'Purchase lots restored.' : 'Reconciliation link released.');
              void queryClient.invalidateQueries({ queryKey: key });
            }} />
        ) : (
          <View className="gap-3">
            <ErrorNotice message="This sale or investment account is no longer available for reconciliation." />
            <Button label="Back to recorded sales" variant="ghost" onPress={() => setReconcileId(undefined)} />
          </View>
        ) : review ? (
          <View className="gap-3">
            <Text className={TITLE}>{review.fields.security_name} · {review.fields.currency}</Text>
            <Text className={TEXT}>{review.accountName} · {formatFullDate(review.fields.trade_date)} · {formatHoldingMicros(review.fields.quantity_micros)} units</Text>
            <SaleAmounts fields={review.fields} />
            <Text className={TEXT}>{review.voided ? 'A voided sale stays in history and is excluded from totals.'
              : 'After saving, open the sale details to reconcile the private purchase lots.'}</Text>
            {changed ? <ErrorNotice message="The account or sale changed. Return to the list and review the latest record." /> : null}
            {mutation.error ? <ErrorNotice message={mutation.error.message} /> : null}
            <View className="flex-row flex-wrap gap-2">
              <Button label={review.voided ? 'Void recorded sale' : 'Confirm recorded sale'} variant={review.voided ? 'danger' : 'primary'}
                onPress={confirm} disabled={!ready || changed} loading={mutation.isPending} />
              <Button label={changed || review.voided ? 'Back to sales' : 'Edit details'} variant="ghost" disabled={mutation.isPending}
                onPress={() => { if (changed) setDraft(undefined); mutation.reset(); setReview(undefined); }} />
            </View>
          </View>
        ) : draft ? (
          <View className="gap-3">
            <Button variant="secondary" label={availableAccount?.name ?? 'Investment account unavailable'}
              disabled={draft.revision > 0 || options.length < 2} onPress={() => setPicking(true)} className="self-start" />
            <DateInput label="Trade date" value={draft.date} onChange={(date) => setDraft({ ...draft, date })}
              today={today} max={today} error={draftErrors?.date} />
            <Field label="Security name" value={draft.name} onChangeText={(name) => setDraft({ ...draft, name })}
              maxLength={80} error={draftErrors?.name} />
            <Field label="Ticker (optional)" value={draft.ticker} onChangeText={(ticker) => setDraft({ ...draft, ticker })}
              maxLength={16} autoCapitalize="characters" error={draftErrors?.ticker ?? undefined} />
            <Field label="Quantity sold" value={draft.quantity} onChangeText={(quantity) => setDraft({ ...draft, quantity })}
              keyboardType="decimal-pad" maxLength={30} error={draftErrors?.quantity} />
            <View className="gap-3 sm:flex-row">
              <View className="min-w-0 sm:flex-1"><Field label={`Gross proceeds (${draft.currency})`} value={draft.gross}
                onChangeText={(gross) => setDraft({ ...draft, gross })} keyboardType="decimal-pad" maxLength={30} error={draftErrors?.gross} /></View>
              <View className="min-w-0 sm:flex-1"><Field label={`Selling fees (${draft.currency}, optional)`} value={draft.fees}
                onChangeText={(fees) => setDraft({ ...draft, fees })} keyboardType="decimal-pad" maxLength={30} error={draftErrors?.fees} /></View>
            </View>
            <Field label={`Cost basis of units sold (${draft.currency}, if known)`} value={draft.basis}
              onChangeText={(basis) => setDraft({ ...draft, basis })} keyboardType="decimal-pad" maxLength={30} error={draftErrors?.basis} />
            <Text className={TEXT}>Use the trade date and amounts on your statement. Enter gross proceeds before selling fees and the statement’s basis for the units sold.</Text>
            <View className="flex-row flex-wrap gap-2">
              <Button label="Review sale" disabled={!availableAccount || !ready} onPress={stage} />
              <Button label="Back to sales" variant="ghost" onPress={() => setDraft(undefined)} />
            </View>
          </View>
        ) : query.isPaused || query.isError ? (
          <ErrorNotice message={query.isPaused ? 'Connect to check your recorded sales.' : 'Couldn’t load recorded sales.'}
            onRetry={() => { void query.refetch(); }} />
        ) : query.isPending ? <Skeleton className="h-28" /> : annual ? (
          <AnnualSaleStatement client={client} ownerId={userId} householdId={householdId} accountId={selectedId}
            records={records} ready={ready && query.isFetchedAfterMount} preferredYear={year} today={today}
            back={() => setAnnual(false)} updateRecords={(rows) => queryClient.setQueryData([...key, selectedId], rows)} />
        ) : (
          <>
            <Text className={TEXT}>Record sales from your broker statement and reconcile them with your private purchase lots.</Text>
            {notice ? <Text accessibilityLiveRegion="polite" className={TEXT}>{notice}</Text> : null}
            <View className="flex-row flex-wrap gap-2">
              {firstAccount ? <Button label="Record a sale" disabled={!ready} onPress={() => start(firstAccount)} /> : null}
              {records.some(({ voided_at }) => voided_at === null) ? <Button label="Review annual statement" variant="secondary"
                disabled={!ready} onPress={() => setAnnual(true)} /> : null}
            </View>
            {currencies.length > 1 ? (
              <View className="flex-row flex-wrap gap-2">
                {currencies.map((code) => <Button key={code} label={code} variant={code === currency ? 'secondary' : 'ghost'}
                  onPress={() => { setCurrency(code); setYear(undefined); setLimit(PAGE); setDetail(undefined); }} />)}
              </View>
            ) : null}
            {years.length > 1 ? (
              <View className="flex-row flex-wrap gap-2">
                {[undefined, ...years].map((value) => <Button key={value ?? 'all'} label={value ?? 'All years'} variant={year === value ? 'secondary' : 'ghost'}
                  onPress={() => { setYear(value); setLimit(PAGE); setDetail(undefined); }} />)}
              </View>
            ) : null}
            {currency && totals && totals.knownCount + totals.unknownCount > 0 ? (
              <View className="gap-1 rounded-xl bg-mint-50 p-3 dark:bg-mint-950">
                <Text className={TITLE}>{currency} · {totals.knownCount + totals.unknownCount} recorded {totals.knownCount + totals.unknownCount === 1 ? 'sale' : 'sales'}</Text>
                <Text className={TEXT}>Net proceeds {formatHoldingMoney(totals.netProceeds, currency)}</Text>
                {totals.knownGain !== null ? <Text className={TEXT}>
                  Realized gain / loss for sales with known basis {formatHoldingMoney(totals.knownGain, currency, true)}
                </Text> : null}
                {totals.unknownCount ? <Text className={TEXT}>{totals.unknownCount} {totals.unknownCount === 1 ? 'sale has' : 'sales have'} unknown cost basis.</Text> : null}
              </View>
            ) : null}
            {records.some(({ voided_at }) => voided_at !== null) ? <Button className="self-start" label={includeVoided ? 'Hide voided sales' : 'Show voided sales'}
              variant="ghost" onPress={() => { setIncludeVoided(!includeVoided); setLimit(PAGE); }} /> : null}
            {!shown.length ? <Text className={TEXT}>No recorded sales in this view.</Text> : null}
            {shown.slice(0, limit).map((row) => {
              const account = accounts.find(({ id }) => id === row.account_id);
              return (
                <View key={row.id} className="gap-2 border-b border-ink-100 pb-3 dark:border-ink-800">
                  <Text className={TITLE}>{row.security_name}{row.ticker ? ` (${row.ticker})` : ''}</Text>
                  <Text className={TEXT}>{row.account_name} · {formatFullDate(row.trade_date)} · {formatHoldingMicros(row.quantity_micros)} units{row.voided_at ? ' · Voided' : ''}</Text>
                  {detail === row.id ? <>
                    <SaleAmounts fields={row} />
                    {row.lot_reconciliation ? <SaleLotReceipt receipt={row.lot_reconciliation} /> : null}
                  </> : null}
                  <View className="flex-row flex-wrap gap-2">
                    <Button label={detail === row.id ? 'Hide sale details' : 'View sale details'} variant="ghost"
                      onPress={() => setDetail(detail === row.id ? undefined : row.id)} />
                    {detail === row.id && account && !row.voided_at ? (
                      <>
                        {row.lot_reconciliation?.status === 'applied' ? (
                          <Button label="Manage lot reconciliation" variant="secondary" disabled={!ready} onPress={() => setReconcileId(row.id)} />
                        ) : <>
                          {row.lot_reconciliation?.status !== 'released' ? (
                            <Button label="Reconcile purchase lots" variant="secondary" disabled={!ready} onPress={() => setReconcileId(row.id)} />
                          ) : null}
                          <Button label="Correct sale" variant="ghost" disabled={!ready} onPress={() => start(account, row)} />
                          <Button label="Review void" variant="ghost" disabled={!ready} onPress={() => {
                            mutation.reset();
                            setReview({ id: row.id, revision: row.revision, householdId, account,
                              accountName: row.account_name, fields: row, voided: true });
                          }} />
                        </>}
                      </>
                    ) : null}
                  </View>
                </View>
              );
            })}
            {shown.length > limit ? <Button label="Show more sales" variant="ghost" onPress={() => setLimit(limit + PAGE)} /> : null}
          </>
        )}
      </BudgetDialog>
      {draft && !review ? <AccountPicker visible={picking} accounts={options} selectedId={draft.accountId}
        subtitle="Choose your investment account" onClose={() => setPicking(false)} onSelect={(account) => {
          setDraft({ ...draft, accountId: account.id, currency: account.currency });
          setPicking(false);
        }} /> : null}
    </>
  );
}
