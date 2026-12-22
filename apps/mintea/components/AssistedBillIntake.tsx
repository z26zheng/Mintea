import { randomUUID } from 'expo-crypto';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { assistedBillOptions, submitAssistedBill, type AssistedBillProvider, type AssistedBillTarget } from '@mintea/core';

import { useAuth } from '../lib/auth';
import { useTheme } from '../lib/theme';
import { BillPrivateRequest } from './BillPrivateRequest';
import { BillProviderDirectory } from './BillProviderDirectory';
import { BudgetDialog } from './budget/BudgetDialog';
import { Button, DecorativeIcon, ErrorNotice, Field, Loading } from './ui';

const detail = 'text-sm leading-5 text-ink-600 dark:text-ink-300';
const heading = 'text-base font-semibold text-ink-900 dark:text-ink-50';
const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500';

export function AssistedBillIntake({ target, name, currency, current, close, history, visible = true, backLabel }: {
  target: AssistedBillTarget;
  name: string;
  currency: string;
  current: boolean;
  visible?: boolean;
  backLabel?: string | undefined;
  close: () => void;
  history: (id?: string) => void;
}) {
  const { client, session, queryViewer } = useAuth();
  const { colors } = useTheme();
  const options = useQuery({
    queryKey: ['assisted-bill-options', queryViewer, target.billId, target.revision, target.kind],
    queryFn: ({ signal }) => assistedBillOptions(client, target, signal),
    enabled: visible && Boolean(session && queryViewer),
    refetchOnWindowFocus: 'always',
    gcTime: 0,
    retry: false,
  });
  const [selected, setSelected] = useState<AssistedBillProvider | null>(null);
  const [returnProvider, setReturnProvider] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [consent, setConsent] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const active = useRef(false);
  const pending = useRef(false);
  const providerTrigger = useRef<View>(null);
  const intent = useRef<{ provider: AssistedBillProvider; key: string } | null>(null);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);

  const cancellation = target.kind === 'cancel';
  const list = options.data?.providers ?? [];
  const openRequestId = options.data?.openRequestId;
  const reviewingConsent = selected && !openRequestId;
  const providerStillCurrent = selected !== null && list.some((provider) =>
    provider.id === selected.id && provider.url === selected.url && provider.name === selected.name &&
    provider.channel === selected.channel && provider.market === selected.market);
  const matching = list.filter((provider) => `${provider.name} ${provider.market}`.toLowerCase().includes(search.trim().toLowerCase()));

  async function submit() {
    if (!selected || openRequestId || !providerStillCurrent || !consent || !current || options.isFetching || options.isError || pending.current) return;
    if (intent.current?.provider !== selected) intent.current = { provider: selected, key: randomUUID() };
    pending.current = true;
    setSubmitting(true);
    setError('');
    try {
      const id = await submitAssistedBill(client, target, selected, intent.current.key);
      if (active.current) history(id);
    } catch (failure) {
      if (active.current) {
        setError(failure instanceof Error ? failure.message : 'Could not confirm your request.');
        void options.refetch();
      }
    } finally {
      pending.current = false;
      if (active.current) setSubmitting(false);
    }
  }

  function choose(provider: AssistedBillProvider | null) {
    setReturnProvider(provider?.id ?? selected?.id ?? null);
    setSelected(provider);
    setConsent(false);
    setError('');
  }

  return (
    <BudgetDialog title={reviewingConsent ? 'Authorize concierge help' : cancellation ? 'Get cancellation help' : 'Get a lower price'}
      subtitle={name} close={close} busy={submitting} visible={visible} focusKey={reviewingConsent ? 'authorization' : 'options'}
      focusTarget={!reviewingConsent && returnProvider ? providerTrigger : undefined}>
      {!reviewingConsent ? <View className="gap-2 rounded-2xl bg-mint-50 p-4 dark:bg-mint-950">
        <Text accessibilityRole="header" aria-level={3} className={heading}>Concierge help</Text>
        <Text className={detail}>{cancellation
          ? 'Ask a concierge for verified cancellation steps. You confirm cancellation directly with the provider.'
          : 'Ask a concierge for a quote with the full price, fees and terms. You decide whether to accept it directly with the provider.'}</Text>
      </View> : null}
      {reviewingConsent ? (
        <>
          <View className="gap-2">
            <Text accessibilityRole="header" aria-level={3} className={heading}>{selected.name} · {selected.market}</Text>
            <Text className={detail}>Concierge staff see this provider, your request type and currency ({currency}), a Mintea reference, and the request status. Your schedule name, transactions, account details, and Mintea contact information stay private.</Text>
            <Text className={detail}>This permission ends after 14 days. Withdraw it at any time in Bill requests. Staff may contact the provider through its official channel. You verify your account and confirm any changes directly with the provider.</Text>
          </View>
          {!current || !providerStillCurrent || options.isError ? <ErrorNotice message="This provider or schedule changed. Review the latest options before continuing." /> : null}
          <Pressable accessibilityRole="checkbox" aria-checked={consent} accessibilityState={{ checked: consent, disabled: submitting }}
            disabled={submitting} className={`min-h-11 flex-row items-center gap-2 rounded-xl border border-ink-200 p-3 dark:border-ink-800 ${focus}`}
            onPress={() => setConsent(!consent)}>
            <DecorativeIcon name={consent ? 'checkbox' : 'square-outline'} size={20} color={colors.accent} />
            <Text className="min-w-0 flex-1 text-sm text-ink-900 dark:text-ink-100">
              I manage this account and authorize Mintea concierge to {cancellation ? 'help me cancel' : 'ask for a lower price'} with {selected.name} for this bill.
            </Text>
          </Pressable>
          {error ? <ErrorNotice message={error} /> : null}
          <View className="flex-row flex-wrap gap-2">
            <Button label="Back to providers" variant="secondary" disabled={submitting} onPress={() => choose(null)} />
            <Button label="Send private request" loading={submitting} disabled={!current || !consent || !providerStillCurrent || Boolean(options.isError || options.isFetching)}
              onPress={() => void submit()} />
          </View>
        </>
      ) : (
        <>
          {options.isPending ? <Loading label="Checking concierge availability…" /> : null}
          {options.isError ? <ErrorNotice message="Could not check concierge availability." onRetry={() => void options.refetch()} /> : null}
          {openRequestId ? (
            <View className="items-start gap-2">
              <Text accessibilityLiveRegion="polite" aria-live="polite" className={detail}>This bill already has a private concierge request. Check its status or close it before starting another.</Text>
              <Button label="View existing request" variant="secondary" onPress={() => history(openRequestId)} />
            </View>
          ) : current && options.isSuccess && !list.length ? (
            <Text accessibilityLiveRegion="polite" aria-live="polite" className={detail}>Concierge help is unavailable for this schedule right now. You can contact the provider today.</Text>
          ) : null}
          {!current ? <ErrorNotice message="This schedule changed. Reopen it to check concierge availability." /> : null}
          {current && !openRequestId && !options.isError && list.length ? (
            <View className="gap-2">
              <Text accessibilityRole="header" aria-level={3} className={heading}>Choose who bills you</Text>
              <Text className={detail}>Use the company and region shown on your provider statement.</Text>
              {list.length > 5 ? <Field label="Find a provider" value={search} onChangeText={setSearch} autoCorrect={false} /> : null}
              {matching.map((provider) => (
                <Button key={provider.id} {...(provider.id === returnProvider ? { ref: providerTrigger } : {})}
                  label={`${provider.name} · ${provider.market}`} variant="secondary" disabled={options.isFetching}
                  onPress={() => choose(provider)} />
              ))}
              {search && !matching.length ? <Text className={detail}>No matching providers. Use the self-service request below.</Text> : null}
            </View>
          ) : null}
          <View className="items-start gap-2 border-t border-ink-100 pt-3 dark:border-ink-800">
            <Text accessibilityRole="header" aria-level={3} className={heading}>Contact the provider yourself</Text>
            <Text className={detail}>{cancellation
              ? 'Open the subscription in the provider or app store account that bills you. Check the notice deadline, any final charges, and the effective date.'
              : 'Open your provider’s official app or website. Find billing or retention support and ask for a written quote for the same service.'}</Text>
            <BillProviderDirectory kind={target.kind} />
            <BillPrivateRequest kind={target.kind} />
          </View>
          <Button label="View my bill requests" variant="ghost" className="self-start" onPress={() => history()} />
        </>
      )}
      {backLabel ? <Button label={backLabel} variant="secondary" className="self-start" disabled={submitting} onPress={close} /> : null}
    </BudgetDialog>
  );
}
