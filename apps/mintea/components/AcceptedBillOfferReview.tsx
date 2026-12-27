import { useEffect, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { formatExactMoney, formatFullDate, type AssistedBillQuote, type BillPlanRow } from '@mintea/core';

import { AssistedBillOffer } from './AssistedBillHistory';
import { BudgetDialog } from './budget/BudgetDialog';
import { BILL_CADENCE_LABELS } from './RecurringBills';
import { Button, DecorativeIcon, ErrorNotice, Loading } from './ui';
import { useTheme } from '../lib/theme';

const detail = 'text-sm leading-5 text-ink-600 dark:text-ink-300';

export function AcceptedBillOfferReview({ quote, currency, provider, acceptedOn, plan, nextDue, today, visible, checking, changed,
  canCompare, onClose, onRefresh, onEdit, onCompare }: {
  quote: AssistedBillQuote; currency: string; provider: string; acceptedOn: string;
  plan?: BillPlanRow | undefined; nextDue?: string | undefined; today: string; visible: boolean;
  checking: boolean; changed: boolean; canCompare: boolean;
  onClose: () => void; onRefresh: () => void; onEdit: () => void; onCompare: () => void;
}) {
  const { colors } = useTheme();
  const [acknowledged, setAcknowledged] = useState<string>();
  const matchesCurrency = plan?.currency === currency;
  const ready = visible && Boolean(plan) && !checking && !changed && matchesCurrency;
  const confirmed = ready && acknowledged === plan?.updated_at;
  useEffect(() => { if (!ready) setAcknowledged(undefined); }, [ready]);

  return (
    <BudgetDialog title="Review accepted offer" close={onClose} visible={visible}>
      {checking ? <Loading label="Checking the current tracked schedule…" /> : null}
      {!checking && !plan ? <ErrorNotice message={changed
        ? 'This tracked schedule changed. Go back to the request and review the current schedule again.'
        : 'Could not verify the tracked schedule.'} onRetry={changed ? undefined : onRefresh} /> : null}
      {plan ? (
        <>
          <View className="gap-1 rounded-2xl border border-ink-200 p-4 dark:border-ink-800">
            <Text accessibilityRole="header" aria-level={3} className="font-semibold text-ink-900 dark:text-ink-50">Current Mintea schedule</Text>
            <Text className={detail}>{plan.name} · {plan.currency} · {formatExactMoney(plan.amount_cents, plan.currency)} · {BILL_CADENCE_LABELS[plan.cadence]}</Text>
            {nextDue ? <Text className={detail}>Next scheduled charge {formatFullDate(nextDue)}</Text> : null}
          </View>
          <Text className={detail}>Accepted with {provider} on {formatFullDate(acceptedOn)}. Confirm the first billing date separately with the provider.</Text>
          <AssistedBillOffer quote={quote} currency={currency} baseline={null} today={today} accepted />
          {!matchesCurrency ? <ErrorNotice message={`The quote is in ${currency} and the current schedule uses ${plan.currency}. Check the provider’s terms and review the bill in Manage.`} /> : null}
          <Text className={detail}>Recording acceptance leaves your Mintea schedule as shown above. Use the provider’s first bill to verify the charge and frequency before editing.</Text>
          {quote.intro_months > 0 || quote.setup_cents > 0 || quote.renewal === 'ends' ? <Text className={detail}>
            A schedule repeats one amount at the chosen frequency. Track confirmed one-time fees separately. Review the schedule again when a promotion or fixed term ends.
          </Text> : null}
          {quote.renewal === 'ends' || quote.service !== 'same' ? <Text className={detail}>
            Review the full terms with the provider. The first-year comparison is for ongoing offers for the same service.
          </Text> : null}
          {canCompare && ready ? <Button label="Compare first-year costs" variant="secondary" onPress={onCompare} /> : null}
          {ready ? (
            <>
              <Pressable accessibilityRole="checkbox" aria-checked={confirmed} accessibilityState={{ checked: confirmed }}
                className="min-h-11 flex-row items-center gap-2 rounded-xl border border-ink-200 p-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500 dark:border-ink-800"
                onPress={() => setAcknowledged(confirmed ? undefined : plan.updated_at)}>
                <DecorativeIcon name={confirmed ? 'checkbox' : 'square-outline'} size={20} color={colors.accent} />
                <Text className="min-w-0 flex-1 text-sm text-ink-900 dark:text-ink-100">I checked the amount, currency, frequency and first billing date with the provider.</Text>
              </Pressable>
              <Button label="Edit Mintea schedule" disabled={!confirmed} onPress={() => { if (confirmed) onEdit(); }} />
            </>
          ) : null}
        </>
      ) : null}
      <Button label="Back to bill request" variant="ghost" onPress={onClose} />
    </BudgetDialog>
  );
}
