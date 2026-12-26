import { useState } from 'react';
import { Text, View } from 'react-native';

import {
  deskCanContact, deskCanPublishQuote, deskReasons, handoffSteps, quoteContactRequired,
  type ContactCheck, type DeskAction, type DeskCase, type DeskSnapshot, type UnavailableReason,
} from '../../lib/assistedBillDesk';
import { BudgetDialog } from '../budget/BudgetDialog';
import { Button, ErrorNotice } from '../ui';
import { DeskCheck, DeskChoice, DeskQuoteForm } from './DeskQuoteForm';

export type DeskTask = 'check-contact' | 'record-contact' | 'quote' | 'cancel' | 'unavailable' | 'release';
const titles: Record<DeskTask, string> = {
  'check-contact': 'Verify scope before contact',
  'record-contact': 'Record provider contact',
  quote: 'Enter provider offer',
  cancel: 'Review cancellation handoff',
  unavailable: 'Report a limitation',
  release: 'Release assignment',
};

const detail = 'text-sm leading-5 text-ink-600 dark:text-ink-300';
const strong = 'text-sm font-semibold text-ink-900 dark:text-ink-50';

export function DeskRequestDialog({ task, item, snapshot, now, busy, error, close, save, verify }: {
  task: DeskTask; item: DeskCase; snapshot: DeskSnapshot; now: number; busy: boolean; error: string;
  close: () => void; save: (command: DeskAction) => void; verify: () => Promise<ContactCheck | undefined>;
}) {
  const [attested, setAttested] = useState(false);
  const [checked, setChecked] = useState<ContactCheck>();
  const [reason, setReason] = useState<UnavailableReason | ''>('');
  const [quoteReview, setQuoteReview] = useState(false);
  const handoff = handoffSteps[item.provider.channel];
  const canContact = Boolean(checked && deskCanContact(checked, item, snapshot, now));
  const cancellation = item.kind === 'cancel';
  const expired = Boolean(checked) && !canContact;

  return (
    <BudgetDialog title={quoteReview ? 'Review verified offer' : titles[task]} subtitle={`${item.provider.name} · ${item.provider.market}`}
      close={close} busy={busy} focusKey={canContact ? 'verified' : quoteReview ? 'quote-reviewed' : task}>
      {task === 'check-contact' ? (
        canContact && checked ? (
          <View className="gap-2 rounded-xl bg-mint-50 p-3 dark:bg-mint-950">
            <Text accessibilityRole="header" aria-level={3} className={strong}>Current owner permission verified</Text>
            <Text className={detail}>This check expires at {new Date(checked.checked_until).toISOString().slice(11, 16)} UTC. Check again if contact is delayed.</Text>
            <Text className={detail}>Approved provider channel</Text>
            <Text selectable className={`${strong} web:[overflow-wrap:anywhere]`}>{checked.provider.url}</Text>
            <Text className={detail}>Mintea request reference, if the provider supports it</Text>
            <Text selectable className={`${strong} web:[overflow-wrap:anywhere]`}>{checked.reference}</Text>
            <Text className={detail}>{cancellation
              ? 'Ask how the owner can confirm cancellation directly. The owner reviews fees and the effective date with the provider.'
              : 'Ask for a nonbinding quote. The owner verifies any account details and decides whether to accept directly with the provider.'}</Text>
            <Button label="Return to service desk" variant="secondary" className="self-start" onPress={close} />
          </View>
        ) : (
          <>
            <Text className={detail}>{cancellation
              ? 'This request authorizes cancellation assistance for this provider. Ask for the approved owner handoff or verified next steps.'
              : 'This request authorizes a nonbinding quote for this provider. Use their approved billing channel.'}</Text>
            {expired ? <ErrorNotice message="The contact check expired. Verify the current request before contacting the provider." /> : null}
            <DeskCheck label="I will share only the approved Mintea reference if the provider asks, and direct account verification to the owner."
              checked={attested} disabled={busy} onChange={setAttested} />
            <Button label="Check permission now" loading={busy} disabled={!attested}
              onPress={() => { if (attested) void verify().then((result) => { setChecked(result); setAttested(false); }); }} />
          </>
        )
      ) : null}
      {task === 'record-contact' ? (
        <>
          <Text className={detail}>The owner will see that the concierge contacted the provider. Record this after actual contact.</Text>
          <DeskCheck label="I contacted the provider through the approved channel on this assignment." checked={attested} disabled={busy} onChange={setAttested} />
          <Button label="Record provider contact" disabled={!attested || item.contacted} loading={busy}
            onPress={() => { if (attested && !item.contacted) save({ action: 'provider_contacted' }); }} />
        </>
      ) : null}
      {task === 'cancel' ? (
        <>
          <Text className={strong}>{handoff.label}</Text>
          <Text className={detail}>The owner receives the approved provider channel and explains or confirms their account directly. The owner records the outcome after the provider confirms it.</Text>
          <DeskCheck label="I verified this is the provider-approved next step for the account holder."
            checked={attested} disabled={busy} onChange={setAttested} />
          <Button label="Publish cancellation steps" disabled={!attested} loading={busy}
            onPress={() => { if (attested) save({ action: 'cancellation_steps', result: { next_step: handoff.key } }); }} />
        </>
      ) : null}
      {task === 'quote' ? (
        deskCanPublishQuote(item)
          ? <DeskQuoteForm currency={item.currency} today={new Date(now).toISOString().slice(0, 10)} busy={busy}
            onReview={setQuoteReview} publish={(quote) => save({ action: 'quote', result: quote })} />
          : <Text className={detail}>{quoteContactRequired}</Text>
      ) : null}
      {task === 'unavailable' ? (
        <>
          <Text className={detail}>The owner can see the limitation and continue directly with the provider or close the request.</Text>
          <DeskChoice label="Reason" value={reason} disabled={busy} onChange={setReason}
            options={(Object.keys(deskReasons) as UnavailableReason[]).filter((key) => !cancellation || key !== 'no_eligible_offer')
              .map((key) => ({ value: key, label: deskReasons[key] }))} />
          <Button label="Publish limitation" disabled={!reason} loading={busy}
            onPress={() => { if (reason) save({ action: 'unavailable', result: { reason } }); }} />
        </>
      ) : null}
      {task === 'release' ? (
        <>
          <Text className={detail}>Return this request to the queue for another concierge. Stop provider work on this request.</Text>
          <Button label="Confirm release" loading={busy} onPress={() => save({ action: 'release' })} />
        </>
      ) : null}
      {error ? <ErrorNotice message={error} /> : null}
    </BudgetDialog>
  );
}
