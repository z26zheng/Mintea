import { useEffect, useRef, useState } from 'react';
import { Pressable, Text, View } from 'react-native';

import { beginRegistration, type SignupMarket } from '../../lib/registrationAvailability';
import { AuthButton, AuthNotice, AuthResourceLinks, AuthTextButton } from './AuthFrame';

export type SignupCheck = { ticket: string; expires: number };
const adultLabel = 'I’m at least 18 and a legal adult where I live.';
const choices = [
  ['US', 'United States (50 states and D.C.)'],
  ['CA-excluding-QC', 'Canada outside Québec'],
  ['other', 'Somewhere else or I’m unsure'],
] as const;

export function SignupEligibility({ narrow, onChecked, onSignIn, onExplore }: {
  narrow: boolean;
  onChecked: (check: SignupCheck) => void;
  onSignIn: () => void;
  onExplore?: (() => void) | undefined;
}) {
  const [market, setMarket] = useState<SignupMarket | 'other' | null>(null);
  const [adult, setAdult] = useState(false);
  const [pending, setPending] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => { active.current?.abort(); active.current = null; }, []);

  async function check() {
    if (active.current || !market || market === 'other' || !adult) return;
    const request = new AbortController();
    const expires = Date.now() + 14 * 60_000;
    active.current = request;
    setPending(true);
    setUnavailable(false);
    const ticket = await beginRegistration(market, adult, request);
    if (request.signal.aborted || active.current !== request) return;
    active.current = null;
    setPending(false);
    if (ticket && Date.now() < expires) onChecked({ ticket, expires });
    else setUnavailable(true);
  }

  return <>
    <View className="gap-1.5">
      <Text className="font-semibold text-ink-950 dark:text-ink-50">Where do you live?</Text>
      {choices.map(([value, label]) => {
        const checked = market === value;
        return (
          <Pressable key={value} accessibilityRole="radio" accessibilityLabel={label} aria-checked={checked}
            accessibilityState={{ checked, disabled: pending }} disabled={pending}
            onPress={() => { setMarket(value); setAdult(false); setUnavailable(false); }}
            className={`flex-row items-center gap-3 rounded-xl border px-3 py-2 min-h-[48px] focus-visible:ring-2 focus-visible:ring-mint-600 dark:focus-visible:ring-mint-300 ${checked
              ? 'border-mint-700 bg-mint-50 dark:border-mint-300 dark:bg-mint-950'
              : 'border-ink-200 dark:border-ink-700'}`}>
            <View className={`h-4 w-4 rounded-full border ${checked ? 'border-mint-700 bg-mint-700 dark:border-mint-300 dark:bg-mint-300' : 'border-ink-500'}`} />
            <Text className="shrink text-base leading-5 text-ink-950 dark:text-ink-50">{label}</Text>
          </Pressable>
        );
      })}
    </View>
    {market === 'other' ? (
      <AuthNotice>We can’t offer a new account in your area right now. You can try the sample household or sign in to an existing account.</AuthNotice>
    ) : <>
      <Pressable accessibilityRole="checkbox" accessibilityLabel={adultLabel} aria-checked={adult}
        accessibilityState={{ checked: adult, disabled: pending }} disabled={pending}
        onPress={() => { setAdult(!adult); setUnavailable(false); }}
        className="min-h-[48px] flex-row items-center gap-3 rounded-lg px-1 focus-visible:ring-2 focus-visible:ring-mint-600 dark:focus-visible:ring-mint-300">
        <View className={`w-5 h-5 items-center justify-center rounded-md border ${adult
          ? 'bg-mint-700 border-mint-700' : 'border-ink-500'}`}>
          {adult ? <Text className="text-sm font-bold leading-4 text-white">✓</Text> : null}
        </View>
        <Text className="shrink text-sm leading-5 text-ink-950 dark:text-ink-50">{adultLabel}</Text>
      </Pressable>
      <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">
        Mintea checks your region and adult status before asking for your email. If you join, we keep this declaration with your account. We use Supabase for sign-in and to store your private financial records. See Privacy policy for details and how to withdraw.
      </Text>
      <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">
        Service providers outside Canada may handle your information under local laws. To ask questions or get our written policies and practices for these providers, email our Privacy and Security Lead through Privacy policy → Privacy contact.
      </Text>
      {unavailable ? <AuthNotice error>We couldn’t confirm availability for your region. Try again later or sign in to an existing account.</AuthNotice> : null}
      <AuthButton label="Continue with email" onPress={check} disabled={!market || !adult} loading={pending} narrowWebForm={narrow} />
    </>}
    <View className="flex-row flex-wrap justify-center gap-x-2">
      <AuthTextButton label="Sign in" onPress={onSignIn} />
      {onExplore ? <AuthTextButton label="Explore a sample household" onPress={onExplore} /> : null}
    </View>
    <AuthResourceLinks />
  </>;
}
