import { useCallback, useRef, useState } from 'react';
import { Platform, Pressable, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useFocusEffect, useLocalSearchParams, useNavigation, useRouter } from 'expo-router';
import type { BillEvent } from '@mintea/core';

import { RequireAuth } from '../components/RequireAuth';
import { DuplicateCharges } from '../components/review/DuplicateCharges';
import { PurchaseComparisons } from '../components/review/PurchaseComparisons';
import { CategoryChanges, MajorMovements, UpcomingBills, WeeklyFlow } from '../components/review/WeeklyReviewCards';
import { useWeeklyReview } from '../components/review/useWeeklyReview';
import { Button, Card, ErrorNotice, IconBadge, IconButton, Skeleton } from '../components/ui';
import { useAuth } from '../lib/auth';
import { useDismiss } from '../lib/useDismiss';
import { useEvidenceFocus } from '../lib/useEvidenceFocus';

const body = 'text-sm leading-5 text-ink-600 dark:text-ink-300';

function WeeklyReview({ userId, initialCurrency }: { userId: string; initialCurrency: string | null }) {
  const { client } = useAuth();
  const router = useRouter();
  const navigation = useNavigation();
  const dismiss = useDismiss('/(tabs)/dashboard');

  useFocusEffect(useCallback(() => {
    if (Platform.OS !== 'web') return;
    let pressed = false;
    const canDismiss = (event: KeyboardEvent) => navigation.isFocused() &&
      !event.defaultPrevented && !event.isComposing && event.keyCode !== 229;
    const press = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.repeat) pressed = canDismiss(event);
    };
    const release = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      const startedHere = pressed;
      pressed = false;
      if (!startedHere || !canDismiss(event)) return;
      event.preventDefault();
      dismiss();
    };
    // Nested dialogs can consume Escape on keyup. Requiring the press in
    // this focus visit also keeps a held key from closing a newly shown route.
    window.addEventListener('keydown', press);
    window.addEventListener('keyup', release);
    return () => {
      pressed = false;
      window.removeEventListener('keydown', press);
      window.removeEventListener('keyup', release);
    };
  }, [dismiss, navigation]));

  const [selected, setSelected] = useState(initialCurrency);
  const [category, setCategory] = useState<{ scope: string; id: string } | null>(null);
  const [duplicates, setDuplicates] = useState<{ scope: string; limit: number } | null>(null);
  const close = useRef<View>(null);
  const evidence = useRef(new Map<string, View | Text>());
  const openedPurchase = useRef(false);
  const registerEvidence = useCallback((key: string, control: View | Text | null) => {
    if (control) evidence.current.set(key, control);
    else evidence.current.delete(key);
  }, []);
  const nativeTarget = useCallback((key: string) => evidence.current.get(key), []);
  const review = useWeeklyReview(client, userId, selected);
  const currency = review.currency.chosen;
  const model = review.activity.model;
  const activityReady = model?.kind === 'ready' && !review.activity.error && !review.activity.loading && !review.checking;
  const scope = `${userId}:${currency}:${review.dates.current.end}`;
  const evidenceReady = review.accessError || (review.accessReady && (!currency || review.activity.error ||
    (!review.activity.loading && review.activity.comparison !== 'loading' && !review.checking &&
      (!openedPurchase.current || review.purchaseHistoryReady))));
  const { idFor, remember } = useEvidenceFocus(scope, evidenceReady, close, nativeTarget);
  const openTransaction = (id: string, key?: string, fallbackKey?: string) => {
    openedPurchase.current = key?.startsWith('purchase:') ?? false;
    remember(key, fallbackKey);
    router.push({ pathname: '/transaction/[id]', params: { id } });
  };
  const openBills = (event?: BillEvent) => router.navigate({ pathname: '/(tabs)/bills', params: {
    fromOverview: 'calendar', billDay: event?.date,
    billPlanId: event?.bill.plan?.id, billNominalDate: event?.bill.plan ? event.nominalDate : undefined,
  } });
  const openReport = () => {
    if (!currency) return;
    const { start, end } = review.dates.current;
    router.navigate({ pathname: '/(tabs)/reports', params: { currency, reportStart: start, reportEnd: end } });
  };

  return (
    <SafeAreaView edges={['top', 'left', 'right', 'bottom']} className="flex-1 bg-ink-50 dark:bg-ink-950">
      <View className="w-full max-w-[1100px] flex-row items-center gap-2 self-center px-4 py-3 sm:gap-3 sm:px-7 lg:px-9">
        <IconButton ref={close} name="close" label="Close Weekly review" onPress={dismiss} />
        <Text accessibilityRole="header" aria-level={1} className="min-w-0 flex-1 text-[26px] font-semibold leading-8 tracking-tight text-ink-900 dark:text-ink-50 sm:text-[34px] sm:leading-10">Weekly review</Text>
        <IconButton name="refresh-outline" label="Refresh weekly review" disabled={review.refreshing}
          onPress={() => { void review.refresh(); }} />
      </View>
      <ScrollView className="flex-1" contentContainerClassName="pb-8">
        <View className="w-full max-w-[1100px] self-center gap-3 px-4 pt-1 sm:gap-4 sm:px-7 lg:px-9">
          {review.accessError ? <ErrorNotice message="Could not verify account access." onRetry={() => { void review.refresh(); }} />
            : !review.accessReady || (!currency && !review.bills.error && review.bills.loading) ? <Skeleton className="h-48" rounded="2xl" />
              : !currency && review.bills.error ? <ErrorNotice message="Could not check your bill schedules." onRetry={() => { void review.bills.retry(); }} />
              : !currency ? (
                <Card className="items-start gap-3 rounded-[22px] p-4 sm:p-5">
                  <IconBadge name="wallet-outline" size={42} />
                  <Text accessibilityRole="header" aria-level={2} className="text-lg font-semibold text-ink-900 dark:text-ink-50">No accounts or bills to review</Text>
                  <Text className={body}>Add an account to see posted activity, or track a bill to see upcoming payments.</Text>
                  <View className="flex-row flex-wrap gap-2">
                    <Button label="Open Accounts" variant="secondary" onPress={() => router.navigate('/(tabs)/accounts')} />
                    <Button label="Open Bills" variant="ghost" onPress={() => openBills()} />
                  </View>
                </Card>
              ) : (
                <>
                  {review.currency.options.length > 1 ? (
                    <View className="flex-row flex-wrap items-center gap-2">
                      <Text className={body}>Currency</Text>
                      {review.currency.options.map((code) => (
                        <Pressable key={code} accessibilityRole="button" accessibilityState={{ selected: code === currency }} aria-pressed={code === currency}
                          onPress={() => { setSelected(code); setCategory(null); setDuplicates(null); }} className={`min-h-11 justify-center rounded-xl px-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-600 dark:focus-visible:ring-mint-300 ${code === currency
                            ? 'bg-mint-100 dark:bg-mint-950' : 'bg-white hover:bg-ink-100 dark:bg-ink-900 dark:hover:bg-ink-800'}`}>
                          <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">{code}</Text>
                        </Pressable>
                      ))}
                    </View>
                  ) : null}
                  {review.currency.fallback && !review.bills.loading && !review.bills.error
                    ? <Text accessibilityLiveRegion="polite" className={body}>That currency is unavailable in this review. Showing {currency}.</Text> : null}
                  <View key={`${currency}:${review.dates.current.end}`} className="gap-4 sm:gap-5">
                    {review.activity.error ? <ErrorNotice message="Could not load posted activity for this review." onRetry={() => { void review.activity.retry(); }} />
                      : review.checking || review.activity.loading ? <Skeleton className="h-48" rounded="2xl" />
                        : model?.kind === 'access-changed' ? <ErrorNotice message="Account access changed while activity was loading." onRetry={() => { void review.refresh(); }} />
                          : model?.kind === 'partial' ? <ErrorNotice message="This date range has too much activity for a complete weekly comparison." />
                            : model?.kind === 'limit' ? <ErrorNotice message="These amounts exceed the supported review range." />
                              : model?.kind === 'ready' ? <WeeklyFlow model={model} currency={currency} currentRange={review.dates.current}
                                previousRange={review.dates.previous} comparison={review.activity.comparison}
                                retryComparison={() => { void review.activity.retryComparison(); }} openReport={openReport} /> : null}
                    {activityReady && (model.duplicates.length || review.purchases.length) ? (
                      <View className="gap-4 sm:gap-5 lg:flex-row lg:items-start">
                        {model.duplicates.length ? <View className="min-w-0 lg:flex-1">
                          <DuplicateCharges charges={model.duplicates} currency={currency}
                            limit={duplicates?.scope === scope ? duplicates.limit : 0}
                            setLimit={(limit) => setDuplicates(limit ? { scope, limit } : null)}
                            idFor={idFor} registerEvidence={registerEvidence} openTransaction={openTransaction} />
                        </View> : null}
                        {review.purchases.length ? <View className="min-w-0 lg:flex-1">
                          <PurchaseComparisons purchases={review.purchases} currency={currency}
                            idFor={idFor} registerEvidence={registerEvidence} openTransaction={openTransaction} />
                        </View> : null}
                      </View>
                    ) : null}
                    <View className="gap-4 sm:gap-5 lg:flex-row lg:items-start">
                      {activityReady && (model.categories.length || model.current.entries.length || model.compare) ? (
                        <View className="min-w-0 lg:flex-[1.25]"><CategoryChanges model={model} currency={currency}
                          expanded={category?.scope === scope ? category.id : null}
                          setExpanded={(id) => setCategory(id ? { scope, id } : null)}
                          idFor={idFor} registerEvidence={registerEvidence} openTransaction={openTransaction} /></View>
                      ) : null}
                      <View className="min-w-0 lg:flex-1">
                        {review.bills.error ? <Card className="gap-2 rounded-[22px] p-4"><ErrorNotice message="Could not check the next seven days of bills." onRetry={() => { void review.bills.retry(); }} /></Card>
                          : review.checking || review.bills.loading ? <Skeleton className="h-36" rounded="2xl" />
                            : review.bills.partial ? <Card className="gap-3 rounded-[22px] p-4"><Text className={body}>Bill history is incomplete. Review tracked dates in Bills.</Text><Button label="Open Bills" variant="secondary" onPress={() => openBills()} className="self-start" /></Card>
                              : review.bills.model ? <UpcomingBills model={review.bills.model} range={review.dates.upcoming} currency={currency} openBills={openBills} />
                                : <Card className="rounded-[22px] p-4"><Text className={body}>These bill amounts exceed the supported review range.</Text></Card>}
                      </View>
                    </View>
                    {activityReady && model.current.entries.length > 0 ? <MajorMovements model={model}
                      idFor={idFor} registerEvidence={registerEvidence} openTransaction={openTransaction} /> : null}
                    {activityReady ? (
                      <Text className={`px-1 ${body}`}>Includes today’s posted activity in your household time zone. Transfers, hidden activity, and pending entries are excluded.</Text>
                    ) : null}
                  </View>
                </>
              )}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

function ReviewRoute() {
  const { session } = useAuth();
  const { currency } = useLocalSearchParams<{ currency?: string | string[] }>();
  const initialCurrency = Array.isArray(currency) ? currency[0] ?? null : currency ?? null;
  return session ? <WeeklyReview key={`${session.user.id}:${initialCurrency ?? ''}`} userId={session.user.id} initialCurrency={initialCurrency} /> : null;
}

export default function Review() {
  return <RequireAuth><ReviewRoute /></RequireAuth>;
}
