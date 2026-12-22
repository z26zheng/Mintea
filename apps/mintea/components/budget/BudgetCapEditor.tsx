import { useId, useRef, useState } from 'react';
import { Platform, Text, TextInput, View } from 'react-native';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  deleteBudgetMonthCap,
  formatBudgetAmount,
  formatMonthLabel,
  parseBudgetAmount,
  queryKeys,
  saveBudgetMonthCap,
  type BudgetMonthCapRow,
  type MinteaClient,
} from '@mintea/core';

import { decimalKeyboardAmount } from '../../lib/formKeyboard';
import { Button, ErrorNotice, Field } from '../ui';
import { useRequireHouseholdCalendar } from '../../lib/householdCalendar';
import { BudgetDialog } from './BudgetDialog';

export function BudgetCapEditor({
  client, householdId, month, cap, close, applied,
}: {
  client: MinteaClient;
  householdId: string;
  month: string;
  cap: BudgetMonthCapRow | null;
  close: () => void;
  applied: (message: string) => void;
}) {
  const requireCalendar = useRequireHouseholdCalendar();
  const queryClient = useQueryClient();
  const [snapshot, setSnapshot] = useState(cap);
  const [draft, setDraft] = useState(cap ? formatBudgetAmount(cap.cap_cents) : '');
  const [showError, setShowError] = useState(false);
  const input = useRef<TextInput>(null);
  const inputId = useId();
  const capCents = parseBudgetAmount(decimalKeyboardAmount(draft, Platform.OS) ?? '');
  const refresh = () => queryClient.invalidateQueries({ queryKey: queryKeys.budgetMonthCap(householdId, month) });
  const save = useMutation({
    mutationFn: (cents: number) => {
      requireCalendar();
      return saveBudgetMonthCap(client, {
      householdId, month, capCents: cents, lastUpdated: snapshot?.updated_at,
    });
    },
    onSuccess: async () => {
      await refresh();
      applied('Overall cap saved.');
      close();
    },
    onError: refresh,
  });
  const remove = useMutation({
    mutationFn: (lastUpdated: string) => {
      requireCalendar();
      return deleteBudgetMonthCap(client, { householdId, month, lastUpdated });
    },
    onSuccess: async () => {
      await refresh();
      applied('Overall cap removed.');
      close();
    },
    onError: refresh,
  });
  const busy = save.isPending || remove.isPending;

  function submit() {
    if (busy) return;
    if (capCents === null) {
      setShowError(true);
      input.current?.focus();
      return;
    }
    remove.reset();
    save.mutate(capCents);
  }

  return (
    <BudgetDialog title={snapshot ? 'Edit overall spending cap' : 'Set an overall spending cap'} headingLevel={2} subtitle={formatMonthLabel(month)} focusTarget={input} focusTargetId={inputId} busy={busy} close={close}>
      <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">
        One shared USD cap for the month. It counts posted spending you can see, including uncategorized activity. Credits free up room. Transfers and excluded categories stay outside the cap.
      </Text>
      <Field
        label="Overall cap (USD)"
        accessibilityLabel="Overall cap in USD"
        value={draft}
        onChangeText={(value) => { setDraft(value); setShowError(false); }}
        error={showError && capCents === null ? 'Enter an amount with up to two decimal places.' : undefined}
        placeholder="0.00"
        editable={!busy}
        ref={input}
        nativeID={inputId}
        keyboardType="decimal-pad"
        {...(Platform.OS === 'web' ? { blurOnSubmit: false } : { submitBehavior: 'submit' as const })}
        onSubmitEditing={submit}
      />
      {save.error || remove.error ? (
        <View className="gap-2">
          <ErrorNotice message={(save.error ?? remove.error)!.message} />
          <Button label="Load latest cap" variant="ghost" className="self-start" onPress={() => {
            void refresh().then(() => {
              const current = queryClient.getQueryData<BudgetMonthCapRow | null>(queryKeys.budgetMonthCap(householdId, month));
              if (current !== undefined) {
                setSnapshot(current);
                setDraft(current ? formatBudgetAmount(current.cap_cents) : '');
                save.reset();
                remove.reset();
              }
            });
          }} />
        </View>
      ) : null}
      <View className="flex-row flex-wrap gap-2">
        <Button label="Save cap" loading={save.isPending} disabled={remove.isPending} onPress={submit} />
        {snapshot ? (
          <Button
            label="Remove cap" variant="ghost" loading={remove.isPending} disabled={save.isPending}
            onPress={() => { save.reset(); remove.mutate(snapshot.updated_at); }}
          />
        ) : null}
      </View>
    </BudgetDialog>
  );
}
