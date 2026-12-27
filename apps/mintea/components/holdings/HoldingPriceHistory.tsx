import { useEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, KeyboardAvoidingView, Platform, Pressable, ScrollView, Text, View } from 'react-native';
import { useMutation, useQuery, type QueryKey } from '@tanstack/react-query';
import Svg, { Circle, Line } from 'react-native-svg';
import {
  daysSinceHoldingPrice, fetchInvestmentHoldingPrices, formatFullDate, formatHoldingMicros,
  formatHoldingMoney, formatShortDate, formatSignedChange, holdingValueCents, isValidIsoDate,
  saveInvestmentHoldingPrice, STALE_HOLDING_PRICE_DAYS, summarizeHoldingPriceHistory,
  type InvestmentHoldingPriceRow, type InvestmentHoldingRow, type MinteaClient,
} from '@mintea/core';

import { SceneModal } from '../SceneModal';
import { useTheme } from '../../lib/theme';
import { DateInput } from '../DateInput';
import { Button, ErrorNotice, Field, IconButton, Skeleton } from '../ui';
import { holdingInputMicros } from './holdingInputs';

const muted = 'text-sm leading-5 text-ink-600 dark:text-ink-400';
const label = 'text-xs font-medium text-ink-600 dark:text-ink-400';
type Draft = { date: string; price: string; quantity: string; existing?: InvestmentHoldingPriceRow };
type History = ReturnType<typeof summarizeHoldingPriceHistory>;
const PAGE = 8;

function RecordedPrices({ history }: { history: History }) {
  const { colors } = useTheme();
  const [mode, setMode] = useState<'price' | 'value'>('price');
  const { plotted, first, latest, changeMicros, changeRatio, observations } = history;
  if (!first || !latest || changeMicros === null) return null;

  const values = plotted.filter(({ valueCents }) => valueCents !== null);
  const showValue = mode === 'value' && values.length > 1;
  const points = (showValue ? values : plotted).map((row) => ({ ...row, amount: showValue ? row.valueCents! : row.unit_price_micros }));
  const firstPoint = points[0]!;
  const latestPoint = points.at(-1)!;
  const minimum = Math.min(...points.map(({ amount }) => amount));
  const maximum = Math.max(...points.map(({ amount }) => amount));
  const beginning = Date.parse(firstPoint.price_as_of);
  const duration = Date.parse(latestPoint.price_as_of) - beginning;
  const bound = (amount: number) => maximum === minimum ? 42 : 73 - ((amount - minimum) / (maximum - minimum)) * 60;
  const delta = `${changeMicros > 0 ? '+' : changeMicros < 0 ? '−' : ''}${formatHoldingMicros(Math.abs(changeMicros))}`;
  return (
    <View className="gap-1.5 rounded-[18px] bg-mint-50 px-3.5 py-3 dark:bg-mint-950/70 sm:px-4">
      {values.length > 1 ? (
        <View className="mb-1 flex-row gap-1 self-start rounded-xl border border-mint-200 p-1 dark:border-mint-800">
          {([['price', 'Unit price'], ['value', 'Recorded value']] as const).map(([value, title]) => (
            <Pressable key={value} accessibilityRole="button" accessibilityState={{ selected: mode === value }} aria-pressed={mode === value}
              onPress={() => setMode(value)} className={`min-h-11 justify-center rounded-lg px-2.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500 ${mode === value ? 'bg-white dark:bg-mint-900' : ''}`}>
              <Text className="text-xs font-semibold text-mint-950 dark:text-mint-100">{title}</Text>
            </Pressable>
          ))}
        </View>
      ) : null}
      <Text className="text-xs font-medium text-mint-900 dark:text-mint-200">
        {showValue ? `Position value · ${points.length} dates with quantities`
          : `Recorded unit price · ${plotted.length === observations.length ? `${plotted.length} dates` : `latest ${plotted.length} dates`}`}
      </Text>
      <Text className="text-base font-semibold tabular-nums text-mint-950 dark:text-mint-50">
        {showValue ? formatHoldingMoney(latestPoint.amount, latest.currency) : `${latest.currency} ${delta}`}
        {!showValue && changeRatio !== null && (changeRatio === 0 || Math.abs(changeRatio) >= 0.00005) ? ` · ${formatSignedChange(changeRatio, 'percent')}` : ''}
      </Text>
      <Svg width="100%" height={88} viewBox="0 0 360 88" preserveAspectRatio="none" aria-hidden>
        {[13, 43, 73].map((y) => <Line key={y} x1={9} x2={351} y1={y} y2={y} stroke={colors.grid} strokeDasharray="3 4" />)}
        {points.map((point) => (
          <Circle key={point.id}
            cx={10 + ((Date.parse(point.price_as_of) - beginning) / duration) * 340}
            cy={bound(point.amount)} r={point.id === latestPoint.id ? 4.8 : 3.7} fill={colors.accent} />
        ))}
      </Svg>
      <View className="flex-row flex-wrap items-center justify-between gap-x-4">
        <Text className={label}>{formatShortDate(firstPoint.price_as_of)} {firstPoint.price_as_of.slice(0, 4)}</Text>
        <Text className={label}>{formatShortDate(latestPoint.price_as_of)} {latestPoint.price_as_of.slice(0, 4)}</Text>
      </View>
    </View>
  );
}

function editQuote(row: InvestmentHoldingPriceRow): Draft {
  return {
    existing: row, date: row.price_as_of, price: formatHoldingMicros(row.unit_price_micros),
    quantity: row.quantity_micros === null ? '' : formatHoldingMicros(row.quantity_micros),
  };
}

export function HoldingPriceHistory({ client, holding, cacheKey, today, visible, canEdit, close, refresh }: {
  client: MinteaClient;
  holding: InvestmentHoldingRow;
  cacheKey: QueryKey;
  today: string;
  visible: boolean;
  canEdit: boolean;
  close: () => void;
  refresh: () => Promise<unknown>;
}) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [shown, setShown] = useState(PAGE);
  const [attempted, setAttempted] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const heading = useRef<Text>(null);
  const active = useRef(false);
  const closeRef = useRef(close);
  closeRef.current = () => { if (!active.current) close(); };

  useEffect(() => {
    if (!visible || Platform.OS !== 'web') return;
    const dismiss = (event: KeyboardEvent) => { if (event.key === 'Escape') closeRef.current(); };
    globalThis.addEventListener('keydown', dismiss);
    return () => globalThis.removeEventListener('keydown', dismiss);
  }, [visible]);

  const query = useQuery({
    queryKey: cacheKey,
    queryFn: () => fetchInvestmentHoldingPrices(client, holding.id),
    enabled: visible,
    refetchOnMount: 'always',
    refetchOnWindowFocus: 'always',
  });
  const history = useMemo(() => summarizeHoldingPriceHistory(query.data ?? [], { id: holding.id, currency: holding.currency }),
    [query.data, holding.id, holding.currency]);
  const unavailable = query.isError || (query.isFetchedAfterMount && !history.latest);
  const waiting = !query.isPaused && !query.isFetchedAfterMount;

  const save = useMutation({
    mutationFn: (input: Parameters<typeof saveInvestmentHoldingPrice>[1]) => saveInvestmentHoldingPrice(client, input),
    onSuccess: async () => {
      await refresh();
      setDraft(null);
      setAttempted(false);
      setNotice('Price recorded.');
    },
    onSettled: () => { active.current = false; },
  });

  const date = draft?.date.trim() ?? '';
  const price = draft ? holdingInputMicros(draft.price) : null;
  const quantity = draft?.quantity.trim() ? holdingInputMicros(draft.quantity) : null;
  const dateOk = isValidIsoDate(date) && date >= '0001-01-01' && date <= today;
  const quantityOk = !draft?.quantity.trim() || (quantity !== null && quantity > 0);
  const existingDate = draft && !draft.existing ? history.observations.find(({ price_as_of }) => price_as_of === date) : undefined;
  let rangeError: string | undefined;
  let estimated: number | null = null;
  if (price !== null && quantityOk) {
    try {
      if (quantity !== null) estimated = holdingValueCents(quantity, price);
      if (dateOk && date >= holding.price_as_of) holdingValueCents(holding.quantity_micros, price);
    } catch (error) {
      rangeError = error instanceof Error ? error.message : 'The value exceeds the supported amount.';
    }
  }

  function openDraft(next: Draft) {
    save.reset();
    setAttempted(false);
    setNotice(null);
    setDraft(next);
  }

  function submit() {
    setAttempted(true);
    if (!canEdit || !draft || active.current || !dateOk || price === null || !quantityOk || rangeError || existingDate) return;
    active.current = true;
    setNotice(null);
    save.mutate({
      holdingId: holding.id, asOf: date, priceMicros: price, quantityMicros: quantity,
      ...(draft.existing ? { expectedUpdatedAt: draft.existing.updated_at } : {}),
    });
  }

  if (!visible) return null;

  return (
    <SceneModal visible transparent animationType="none" onRequestClose={() => closeRef.current()} onShow={() => {
      if (!heading.current) return;
      if (Platform.OS === 'web') heading.current.focus();
      else AccessibilityInfo.sendAccessibilityEvent(heading.current, 'focus');
    }}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        className="flex-1 justify-end bg-black/40 p-2 sm:justify-center sm:p-4">
        <ScrollView accessibilityViewIsModal keyboardShouldPersistTaps="handled"
          className="max-h-[91%] w-full max-w-xl self-center rounded-[22px] bg-white dark:bg-ink-900"
          contentContainerClassName="gap-4 p-4 sm:p-6">
          <View className="flex-row items-start justify-between gap-3">
            <View className="min-w-0 flex-1">
              <Text ref={heading} accessibilityRole="header" aria-level={2} tabIndex={-1} className="text-xl font-semibold tracking-tight text-ink-900 dark:text-ink-50">Price history</Text>
              <Text className={muted}>{holding.name} · {holding.currency}</Text>
            </View>
            <IconButton name="close" label="Close price history" disabled={save.isPending} onPress={() => closeRef.current()} />
          </View>
          {notice ? <Text accessibilityLiveRegion="polite" className="text-sm font-medium text-mint-800 dark:text-mint-200">{notice}</Text> : null}
          {waiting ? <Skeleton className="h-32" rounded="2xl" /> : query.isPaused || unavailable ? (
            <ErrorNotice message={query.isPaused ? 'Reconnect to load recorded prices.' : 'Price history is unavailable for this holding.'}
              onRetry={() => { void query.refetch(); }} />
          ) : (
            <>
              {history.latest ? (
                <View className="flex-row flex-wrap items-start justify-between gap-2">
                  <View className="min-w-[155px] grow">
                    <Text className={label}>Latest recorded unit price</Text>
                    <Text className="text-2xl font-semibold tabular-nums text-ink-900 dark:text-ink-50">
                      {holding.currency} {formatHoldingMicros(history.latest.unit_price_micros)}
                    </Text>
                    <Text className={muted}>As of {formatFullDate(history.latest.price_as_of)}</Text>
                    {daysSinceHoldingPrice(history.latest.price_as_of, today) > STALE_HOLDING_PRICE_DAYS ? (
                      <Text className="text-xs text-amber-800 dark:text-amber-300">Price is older than {STALE_HOLDING_PRICE_DAYS} days.</Text>
                    ) : null}
                  </View>
                  {canEdit && !draft ? (
                    <Button label="Add price" onPress={() => openDraft({ date: today, price: '', quantity: '' })} />
                  ) : null}
                </View>
              ) : null}

              {draft && canEdit ? (
                <View className="gap-3 rounded-[18px] border border-ink-200 p-3.5 dark:border-ink-700 sm:p-4">
                  <Text accessibilityRole="header" aria-level={3} className="text-base font-semibold text-ink-900 dark:text-ink-50">
                    {draft.existing ? `Correct price for ${formatFullDate(draft.existing.price_as_of)}` : 'Record a dated price'}
                  </Text>
                  {!draft.existing ? (
                    <DateInput label="Price date" value={draft.date} onChange={(date) => setDraft({ ...draft, date })}
                      today={today} max={today} editable={!save.isPending}
                      error={attempted && !dateOk ? 'Enter today or an earlier date as YYYY-MM-DD.' : undefined} />
                  ) : null}
                  {existingDate ? (
                    <View className="items-start gap-2">
                      <Text className={muted}>There’s a recorded price for that date.</Text>
                      <Button label="Review existing price" variant="secondary" onPress={() => openDraft(editQuote(existingDate))} />
                    </View>
                  ) : null}
                  <View className="flex-row flex-wrap gap-3">
                    <Field label={`Unit price (${holding.currency})`} className="min-w-[124px] grow basis-0" value={draft.price}
                      onChangeText={(price) => setDraft({ ...draft, price })} keyboardType="decimal-pad" maxLength={23}
                      placeholder="0.00" editable={!save.isPending}
                      error={attempted && price === null ? 'Enter zero or more with up to six decimal places.' : undefined} />
                    <Field label="Quantity on that date" className="min-w-[135px] grow basis-0" value={draft.quantity}
                      onChangeText={(quantity) => setDraft({ ...draft, quantity })} keyboardType="decimal-pad" maxLength={23}
                      placeholder="Optional" editable={!save.isPending}
                      error={attempted && !quantityOk ? 'Enter a positive quantity with up to six decimal places.' : undefined} />
                  </View>
                  <Text className={muted}>{estimated === null
                    ? 'Enter the quantity only if you know how many units you held on that date.'
                    : `Recorded value ${formatHoldingMoney(estimated, holding.currency)}`}</Text>
                  {rangeError ? <ErrorNotice message={rangeError} /> : null}
                  {save.error ? <ErrorNotice message={save.error.message} onRetry={() => { void query.refetch(); }} /> : null}
                  <View className="flex-row flex-wrap gap-2">
                    <Button label={draft.existing ? 'Save correction' : 'Record price'} loading={save.isPending}
                      disabled={!!rangeError || !!existingDate} onPress={submit} />
                    <Button label="Cancel" variant="ghost" disabled={save.isPending} onPress={() => { setDraft(null); save.reset(); }} />
                  </View>
                </View>
              ) : (
                <>
                  <RecordedPrices history={history} />
                  {history.observations.length === 1 ? <Text className={muted}>Unit price change appears after a second dated price is recorded.</Text> : null}
                  <View className="gap-1">
                    <Text accessibilityRole="header" aria-level={3} className="text-sm font-semibold text-ink-900 dark:text-ink-50">Dated observations</Text>
                    <Text className={muted}>A recorded value uses the quantity entered for that date.</Text>
                    {history.observations.slice(0, shown).map((row) => (
                      <View key={row.id} className="min-h-14 flex-row items-center gap-2 border-t border-ink-100 py-2 dark:border-ink-800">
                        <View className="min-w-0 flex-1">
                          <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">{formatFullDate(row.price_as_of)}</Text>
                          <Text className={muted}>{row.currency} {formatHoldingMicros(row.unit_price_micros)} per unit</Text>
                          {row.quantity_micros !== null && row.valueCents !== null ? (
                            <Text className={muted}>{formatHoldingMicros(row.quantity_micros)} units · {formatHoldingMoney(row.valueCents, row.currency)} value</Text>
                          ) : <Text className={muted}>Quantity missing</Text>}
                        </View>
                        {canEdit ? <IconButton name="pencil-outline" label={`Correct price for ${formatFullDate(row.price_as_of)}`}
                          onPress={() => openDraft(editQuote(row))} /> : null}
                      </View>
                    ))}
                    {history.observations.length > shown ? <Button label="Show older prices" variant="ghost" className="self-start"
                      onPress={() => setShown((count) => count + PAGE)} /> : null}
                  </View>
                </>
              )}
            </>
          )}
        </ScrollView>
      </KeyboardAvoidingView>
    </SceneModal>
  );
}
