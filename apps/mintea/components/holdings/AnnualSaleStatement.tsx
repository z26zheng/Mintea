import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { onlineManager } from '@tanstack/react-query';
import {
  buildInvestmentSaleStatement, fetchInvestmentDisposals, formatFullDate, formatHoldingMicros, formatHoldingMoney,
  investmentSaleStatementCsv, investmentSaleStatementYears, type InvestmentDisposalRow, type InvestmentSaleStatement, type MinteaClient,
} from '@mintea/core';

import { useAuth } from '../../lib/auth';
import { Button, Card, ErrorNotice, Field } from '../ui';
import { saveInvestmentStatement } from './saveInvestmentStatement';

const TEXT = 'text-sm leading-5 text-ink-600 dark:text-ink-300 web:[overflow-wrap:anywhere]';
const TITLE = 'text-base font-semibold text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]';
const PAGE = 8;

function AccountStatement({ group, label }: { group: InvestmentSaleStatement['groups'][number]; label: string }) {
  const [open, setOpen] = useState(false);
  const [limit, setLimit] = useState(PAGE);
  const { currency, sales, netProceeds, knownGain, knownCount, unknownCount, unknownBasisProceeds } = group;
  const amount = (cents: bigint) => formatHoldingMoney(cents, currency);
  return (
    <Card className="gap-2 p-3 sm:p-4">
      <Text accessibilityRole="header" aria-level={3} className={TITLE}>{label}</Text>
      <Text className={TEXT}>{sales.length.toLocaleString()} {sales.length === 1 ? 'sale' : 'sales'} · Net proceeds {amount(netProceeds)}</Text>
      {knownGain === null ? <Text className={TEXT}>Realized gain or loss unavailable</Text> : (
        <Text className={TITLE}>Realized gain or loss {formatHoldingMoney(knownGain, currency, true)} · {knownCount.toLocaleString()} with recorded basis</Text>
      )}
      {unknownCount ? <Text className={TEXT}>Unknown basis · {unknownCount.toLocaleString()} {unknownCount === 1 ? 'sale' : 'sales'} · {amount(unknownBasisProceeds)} net proceeds</Text> : null}
      <Pressable accessibilityRole="button" accessibilityLabel={`${open ? 'Hide' : 'Review'} sales for ${label}`}
        accessibilityState={{ expanded: open }} aria-expanded={open} onPress={() => setOpen(!open)}
        className="min-h-11 justify-center self-start rounded-lg px-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500 hover:bg-ink-50 dark:hover:bg-ink-800">
        <Text className="text-sm font-semibold text-mint-800 dark:text-mint-300">{open ? 'Hide sales' : 'Review sales'}</Text>
      </Pressable>
      {open ? sales.slice(0, limit).map((sale) => (
        <View key={sale.id} className="gap-1 border-t border-ink-200 py-2 dark:border-ink-800">
          <Text className={TITLE}>{sale.security_name}{sale.ticker ? ` (${sale.ticker})` : ''}</Text>
          <Text className={TEXT}>{formatFullDate(sale.trade_date)} · {formatHoldingMicros(sale.quantity_micros)} units</Text>
          <Text className={TEXT}>Net proceeds {amount(sale.netProceeds)} · {sale.cost_basis_cents === null ? 'Unknown statement basis'
            : `Statement basis ${amount(BigInt(sale.cost_basis_cents))}`}</Text>
          {sale.gain === null ? null : <Text className={TEXT}>Realized gain or loss {formatHoldingMoney(sale.gain, currency, true)}</Text>}
          {sale.appliedLotBasis === null ? null : <Text className={TEXT}>Applied lot basis {amount(sale.appliedLotBasis)} for reference</Text>}
          {sale.lot_reconciliation?.status === 'released' || sale.lot_reconciliation?.status === 'undone' ? (
            <Text className={TEXT}>Purchase lot reconciliation {sale.lot_reconciliation.status}</Text>
          ) : null}
        </View>
      )) : null}
      {open && sales.length > limit ? <Button label="Show more sales" variant="ghost" onPress={() => setLimit(limit + PAGE)} /> : null}
    </Card>
  );
}

export function AnnualSaleStatement({ client, ownerId, householdId, accountId, records, ready, preferredYear, today, back, updateRecords }: {
  client: MinteaClient;
  ownerId: string;
  householdId: string;
  accountId: string | null;
  records: InvestmentDisposalRow[];
  ready: boolean;
  preferredYear?: string;
  today: string;
  back: () => void;
  updateRecords: (rows: InvestmentDisposalRow[]) => void;
}) {
  const { isCurrentSession } = useAuth();
  const years = useMemo(() => investmentSaleStatementYears(records), [records]);
  const [year, setYear] = useState(preferredYear ?? years[0] ?? today.slice(0, 4));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef<AbortController>(null);
  const review = useMemo(() => {
    if (!/^(?!0000)\d{4}$/.test(year)) return null;
    try {
      return { statement: buildInvestmentSaleStatement(records, { ownerId, accountId, year }) };
    } catch (caught) {
      return { error: caught instanceof Error ? caught.message : 'Couldn’t review this statement.' };
    }
  }, [records, ownerId, accountId, year]);

  useLayoutEffect(() => {
    setSaving(false);
    return () => {
      pending.current?.abort();
      pending.current = null;
    };
  }, [client, householdId, review, ready]);

  async function exportCsv() {
    if (!review?.statement?.saleCount || !ready || pending.current) return;
    if (!onlineManager.isOnline()) { setError('Connect to verify your recorded sales before exporting.'); return; }
    const controller = new AbortController();
    const isCurrent = () => !controller.signal.aborted && onlineManager.isOnline() && isCurrentSession();
    pending.current = controller;
    setSaving(true);
    setError('');
    try {
      const csv = investmentSaleStatementCsv(review.statement);
      const latest = await fetchInvestmentDisposals(client, householdId, accountId, controller.signal);
      if (!isCurrent()) return;
      const verified = buildInvestmentSaleStatement(latest, { ownerId, accountId, year });
      if (investmentSaleStatementCsv(verified) !== csv) {
        setError('The recorded sales changed. Review the updated statement before exporting.');
        updateRecords(latest);
        return;
      }
      await saveInvestmentStatement(`mintea-recorded-sales-${year}.csv`, csv, isCurrent);
    } catch (caught) {
      if (!controller.signal.aborted) setError(caught instanceof Error ? caught.message : 'The statement CSV couldn’t be saved.');
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setSaving(false);
      }
    }
  }

  const { statement } = review ?? {};
  const duplicateLabels = new Map<string, number>();
  for (const group of statement?.groups ?? []) {
    const label = `${group.accountName} · ${group.currency}`;
    duplicateLabels.set(label, (duplicateLabels.get(label) ?? 0) + 1);
  }
  const changeYear = (value: string) => { setYear(value.replace(/\D/g, '').slice(0, 4)); setError(''); };
  return (
    <View className="gap-3">
      <Text className={TEXT}>Personal record of sales by trade year. Amounts stay in their original currencies.</Text>
      <Field label="Calendar year" value={year} onChangeText={changeYear} keyboardType="number-pad" maxLength={4} editable={!saving} />
      {years.length > 1 ? <View className="flex-row flex-wrap gap-2">
        {years.slice(0, 4).map((value) => <Button key={value} label={value} variant={year === value ? 'secondary' : 'ghost'}
          disabled={saving} onPress={() => changeYear(value)} />)}
      </View> : null}
      {error || review?.error ? <ErrorNotice message={error || review?.error || ''} /> : null}
      {statement ? statement.saleCount ? (
        <>
          <Text className={TEXT}>{statement.saleCount.toLocaleString()} {statement.saleCount === 1 ? 'sale' : 'sales'} in {statement.year} · Voided sales excluded</Text>
          {statement.groups.map((group) => {
            const label = `${group.accountName} · ${group.currency}`;
            return <AccountStatement key={`${statement.year}:${group.id}`} group={group}
              label={(duplicateLabels.get(label) ?? 0) > 1 ? `${label} · Account ${group.accountId.slice(-6)}` : label} />;
          })}
        </>
      ) : <Text className={TEXT}>No active recorded sales for {statement.year} in this scope.</Text>
        : !review ? <Text className={TEXT}>Enter a four-digit calendar year.</Text> : null}
      <View className="flex-row flex-wrap gap-2">
        {statement?.saleCount ? <Button label="Export statement CSV" disabled={!ready} loading={saving} onPress={() => { void exportCsv(); }} /> : null}
        <Button label="Back to recorded sales" variant="ghost" onPress={back} />
      </View>
    </View>
  );
}
