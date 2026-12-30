import { useMemo, useRef, useState, type Ref } from 'react';
import { Platform, Pressable, Text, useWindowDimensions, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { onlineManager, useIsMutating, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getDeviceTimeZone, isValidTimeZone, profileQuery, queryKeys, setReportingTimezone, updateDisplayName, type ProfileRow,
} from '@mintea/core';

import { useAuth } from '../../lib/auth';
import { useTheme } from '../../lib/theme';
import { LeafContours } from '../overview/MonthlyCards';
import { Button, Card, Divider, ErrorNotice, Field, Skeleton } from '../ui';
import { SessionSettings } from './SessionSettings';
import { HouseholdPlanSettings } from './HouseholdPlanSettings';
import { SettingsDisclosure, SettingsHeading, SettingsLinks, type SettingsPanelProps } from './SettingsLinks';
import { profileLinks, settingsTopics } from './settingsCatalog';
import { sameSettingsProfile, type NameDraft, type TimeZoneDraft } from './settingsDrafts';

function Identity({ name, email, inline, headingRef }: { name: string; email: string; inline: boolean; headingRef: Ref<Text> }) {
  const initials = name ? name.split(/\s+/).slice(0, 2).map((word) => Array.from(word)[0]).join('').toUpperCase()
    : Array.from(email)[0]?.toUpperCase() || 'M';
  return (
    <View className={`min-w-0 max-w-full flex-row items-center gap-3 sm:gap-4 ${inline ? 'flex-1' : 'w-full'}`}>
      <View aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
        className="h-12 w-12 shrink-0 items-center justify-center rounded-2xl border border-mint-700 bg-mint-800 dark:border-mint-400/40 sm:h-14 sm:w-14">
        <Text maxFontSizeMultiplier={1.35} numberOfLines={1} className="text-xl font-semibold text-white dark:text-mint-100">{initials}</Text>
      </View>
      <View className="min-w-0 flex-1 gap-1">
        <Text ref={headingRef} accessibilityRole="header" aria-level={3} tabIndex={-1} numberOfLines={2}
          className="text-2xl font-semibold leading-tight tracking-tight text-ink-950 dark:text-white sm:text-[28px]">{name || 'Your profile'}</Text>
        <Text selectable className="text-sm text-ink-700 dark:text-mint-100 web:[overflow-wrap:anywhere]">{email}</Text>
      </View>
    </View>
  );
}

function DisplayNameForm({ profile, draft, onDraft, close, onSaved }: {
  profile: ProfileRow;
  draft?: NameDraft;
  onDraft: (draft?: NameDraft, expected?: NameDraft) => void;
  close: () => void;
  onSaved: (removed: boolean) => void;
}) {
  const { client } = useAuth();
  const queries = useQueryClient();
  const sameScope = !draft || sameSettingsProfile(draft.profile, profile);
  const reviewed = draft?.profile ?? profile;
  const previous = reviewed.display_name?.trim() ?? '';
  const value = sameScope ? draft?.value ?? previous : '';
  const changed = value.trim() !== previous;
  const stale = reviewed.updated_at !== profile.updated_at;
  const refresh = () => queries.invalidateQueries({ queryKey: queryKeys.profile });
  const snapshot = { id: profile.id, household_id: profile.household_id, updated_at: profile.updated_at, display_name: profile.display_name };
  const edit = useMutation({
    mutationKey: ['settings'],
    networkMode: 'always',
    retry: false,
    mutationFn: async (submission: NameDraft) => {
      if (!onlineManager.isOnline()) throw new Error('Connect to save your name.');
      return updateDisplayName(client, submission.profile, submission.value);
    },
    onSuccess: async (saved, submission) => {
      if (!saved) {
        void refresh();
        return;
      }
      await Promise.all([queryKeys.profile, queryKeys.family].map((queryKey) => queries.invalidateQueries({ queryKey })));
      onDraft(undefined, submission);
    },
    onError: () => { void refresh(); },
  });

  if (!sameScope) return (
    <>
      <ErrorNotice message="This name draft belongs to your previous household. Discard it to edit your current profile." />
      <Button label="Discard draft" variant="ghost" onPress={() => { onDraft(); close(); }} />
    </>
  );

  return (
    <>
      <Field label="Display name" value={value} onChangeText={(next) => onDraft(next === previous && !stale
        ? undefined : { value: next, profile: draft?.profile ?? snapshot })}
        autoFocus={Platform.OS === 'web'}
        maxLength={60} editable={!edit.isPending} autoCapitalize="words" autoComplete="name"
        description={previous ? 'Clear the field to remove your name. Family members can still see your sign-in email.'
          : 'Family members can see this name and your sign-in email.'} />
      {stale ? <>
        <ErrorNotice message={profile.display_name === reviewed.display_name
          ? 'Your profile changed while you were editing.'
          : `The saved name is now “${profile.display_name?.trim() || 'No display name'}”.`} />
        <Button label="Keep my draft" variant="secondary" disabled={edit.isPending} onPress={() => {
          edit.reset();
          onDraft(value.trim() === (profile.display_name?.trim() ?? '') ? undefined : { value, profile: snapshot });
        }} />
      </>
        : edit.isSuccess && !edit.data ? <ErrorNotice message="The saved profile changed. Refresh it to review your draft." onRetry={refresh} />
        : edit.isError ? <ErrorNotice message={edit.error.message} /> : null}
      <View className="flex-row flex-wrap justify-end gap-2">
        <Button label={draft ? 'Discard draft' : 'Cancel'} variant="ghost" disabled={edit.isPending} onPress={() => { onDraft(); close(); }} />
        <Button label={changed && !value.trim() ? 'Remove name' : 'Save name'} loading={edit.isPending} disabled={!changed || stale}
          onPress={() => edit.mutate(draft ?? { value, profile: snapshot }, {
            // A late save can settle after the reader opened the exit panel.
            // Only a still-mounted form can close the disclosure or move focus.
            onSuccess: (saved) => {
              if (!saved) return;
              onSaved(!value.trim());
              close();
            },
          })} />
      </View>
    </>
  );
}

function ReportingZoneForm({ profile, draft, onDraft, close, onSaved }: {
  profile: ProfileRow;
  draft?: TimeZoneDraft;
  onDraft: (draft?: TimeZoneDraft, expected?: TimeZoneDraft) => void;
  close: () => void;
  onSaved: () => void;
}) {
  const { client } = useAuth();
  const queries = useQueryClient();
  const device = getDeviceTimeZone();
  const zone = profile.timezone;
  const sameScope = !draft || sameSettingsProfile(draft.profile, profile);
  const input = sameScope ? draft?.value ?? '' : '';
  const stale = !!draft && draft.profile.timezone !== zone;
  const snapshot = { id: profile.id, household_id: profile.household_id, timezone: zone };
  const refresh = () => queries.invalidateQueries({ queryKey: queryKeys.profile });
  const setInput = (value: string) => onDraft(value ? { value, profile: draft?.profile ?? snapshot } : undefined);
  const zones = useMemo(() => {
    const runtime = Intl as typeof Intl & { supportedValuesOf?: (key: 'timeZone') => string[] };
    const supported = runtime.supportedValuesOf?.('timeZone') ?? [
      'America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles',
      'America/Toronto', 'Europe/London', 'Europe/Paris', 'Asia/Tokyo', 'Australia/Sydney',
    ];
    return [...new Set([zone, device, 'UTC', ...supported])];
  }, [device, zone]);
  const text = input.trim();
  const normalized = text.toLowerCase().replace(/[\s_/-]+/g, ' ');
  const selected = zones.find((entry) => entry.toLowerCase().replace(/[\s_/-]+/g, ' ') === normalized)
    ?? text.replaceAll(' ', '_');
  const valid = !!selected && !/^[+-]/.test(selected) && isValidTimeZone(selected);
  const matches = normalized ? zones.filter((entry) => entry.toLowerCase().replace(/[\s_/-]+/g, ' ').includes(normalized)).slice(0, 6)
    : [...new Set([zone, device, 'UTC'])];
  const update = useMutation({
    mutationKey: ['settings'],
    networkMode: 'always',
    retry: false,
    mutationFn: async ({ reviewed, value }: { reviewed: TimeZoneDraft; value: string }) => {
      if (!onlineManager.isOnline()) throw new Error('Connect to save your time zone.');
      return setReportingTimezone(client, reviewed.profile, value);
    },
    onSuccess: async (saved, { reviewed }) => {
      if (!saved) {
        void refresh();
        return;
      }
      await queries.invalidateQueries();
      onDraft(undefined, reviewed);
    },
    onError: () => { void refresh(); },
  });

  if (!sameScope) return (
    <>
      <ErrorNotice message="This time-zone draft belongs to your previous household. Discard it to edit your current household time zone." />
      <Button label="Discard draft" variant="ghost" onPress={() => { onDraft(); close(); }} />
    </>
  );

  return (
    <>
      <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">
        This changes the reporting day for everyone in your household. Past transaction dates stay the same.
      </Text>
      <Field label="City or time zone" value={input} onChangeText={setInput} placeholder="America/New_York"
        autoFocus={Platform.OS === 'web'} autoCorrect={false} autoCapitalize="none" maxLength={80} editable={!update.isPending}
        returnKeyType="search" submitBehavior="submit" blurOnSubmit={false}
        onSubmitEditing={() => { if (text && !valid && matches.length === 1) setInput(matches[0]!); }}
        error={text && !valid && !matches.length ? 'Choose a listed city or enter an IANA time zone.' : undefined} />
      <View className="flex-row flex-wrap gap-2">
        {matches.map((item) => (
          <Pressable key={item} accessibilityRole="button" accessibilityState={{ selected: selected === item }}
            aria-pressed={selected === item} disabled={update.isPending} onPress={() => setInput(item)}
            className="min-h-11 max-w-full justify-center rounded-xl bg-ink-100 px-3 focus-visible:ring-2 focus-visible:ring-mint-600 dark:bg-ink-800">
            <Text className="text-sm font-medium text-ink-700 dark:text-ink-200">
              {item.replaceAll('_', ' ')}{item === zone ? ' · Current' : item === device ? ' · Device' : ''}
            </Text>
          </Pressable>
        ))}
      </View>
      {stale ? <>
        <ErrorNotice message={`The saved time zone is now ${zone.replaceAll('_', ' ')}.`} />
        <Button label="Keep my draft" variant="secondary" disabled={update.isPending} onPress={() => {
          update.reset();
          onDraft(selected === zone ? undefined : { value: input, profile: snapshot });
        }} />
      </>
        : update.isSuccess && !update.data ? <ErrorNotice message="The saved household time zone changed. Refresh it to review your draft." onRetry={refresh} />
        : update.isError ? <ErrorNotice message={update.error.message} /> : null}
      <View className="flex-row flex-wrap justify-end gap-2">
        <Button label={draft ? 'Discard draft' : 'Cancel'} variant="ghost" disabled={update.isPending} onPress={() => { onDraft(); close(); }} />
        <Button label="Save time zone" loading={update.isPending} disabled={!valid || selected === zone || stale}
          onPress={() => update.mutate({ reviewed: draft ?? { value: input, profile: snapshot }, value: selected }, {
            onSuccess: (saved) => {
              if (!saved) return;
              onSaved();
              close();
            },
          })} />
      </View>
    </>
  );
}

const modes = [
  { key: 'system', label: 'System', icon: 'desktop-outline' },
  { key: 'light', label: 'Light', icon: 'sunny-outline' },
  { key: 'dark', label: 'Dark', icon: 'moon-outline' },
] as const;

function Appearance({ topic, onTopic, busy, targetRef }: SettingsPanelProps & { busy: boolean }) {
  const { colors, preference, setPreference, isReady } = useTheme();
  const setMode = useMutation({ mutationKey: ['settings'], networkMode: 'always', retry: false, mutationFn: setPreference, meta: { shareChanges: false } });
  return (
    <SettingsDisclosure targetRef={topic === 'appearance' ? targetRef : undefined} label={settingsTopics.appearance.label} icon={settingsTopics.appearance.icon}
      detail={`${modes.find(({ key }) => key === preference)?.label ?? 'System'} · On this device`}
      expanded={topic === 'appearance'} onToggle={() => onTopic(topic === 'appearance' ? null : 'appearance')}
      disabled={busy}>
      <View role="group" accessibilityLabel="App appearance" className="flex-row gap-1 rounded-xl bg-ink-100 p-1 dark:bg-ink-800">
        {modes.map(({ key, label, icon }) => {
          const active = key === preference;
          return (
            <Pressable key={key} accessibilityRole="button" accessibilityLabel={label + ' theme'} aria-pressed={active}
              accessibilityState={{ selected: active, busy: setMode.isPending }} aria-busy={setMode.isPending} disabled={!isReady || busy}
              onPress={() => {
                // Another tab may have saved a different choice before its storage event arrives here.
                if (!setMode.isPending && (Platform.OS === 'web' || !active)) setMode.mutate(key);
              }}
              className={`min-h-12 min-w-0 flex-1 items-center justify-center gap-1 rounded-lg px-1 py-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-600 dark:focus-visible:ring-mint-300 web:motion-safe:transition-colors web:motion-safe:duration-150 sm:flex-row sm:gap-2 ${active ? 'bg-white dark:bg-ink-700' : 'hover:bg-white/50 active:bg-white/75 dark:hover:bg-ink-700/50 dark:active:bg-ink-700'}`}>
              <Ionicons name={icon} color={active ? colors.accent : colors.textMuted} size={17} accessible={false} aria-hidden />
              <Text className="text-center text-sm font-medium text-ink-800 dark:text-ink-100">{label}</Text>
            </Pressable>
          );
        })}
      </View>
      {setMode.isError ? <ErrorNotice message="Couldn’t save your appearance. Please try again." /> : null}
    </SettingsDisclosure>
  );
}

export function ProfileSettings({ topic, onTopic, targetRef, revealSession, identityCardRef, hasDrafts, nameDraft, timeZoneDraft, onNameDraft, onTimeZoneDraft }: SettingsPanelProps & {
  identityCardRef?: Ref<View>;
  hasDrafts: boolean;
  nameDraft?: NameDraft;
  timeZoneDraft?: TimeZoneDraft;
  onNameDraft: (draft?: NameDraft, expected?: NameDraft) => void;
  onTimeZoneDraft: (draft?: TimeZoneDraft, expected?: TimeZoneDraft) => void;
}) {
  const { session, client } = useAuth();
  const profile = useQuery(profileQuery(client));
  const { width, height, fontScale } = useWindowDimensions();
  const identityHeading = useRef<Text>(null);
  const [identityWidth, setIdentityWidth] = useState(0);
  const [webTextScale, setWebTextScale] = useState(1);
  const textScale = Math.max(1, fontScale, webTextScale);
  const readableIdentity = (identityWidth || width - 64) / textScale;
  const identityLayout = readableIdentity >= 540 ? 'inline' : readableIdentity >= 250 ? 'below' : 'stacked';
  const busy = useIsMutating({ mutationKey: ['settings'] }) > 0;
  const [notice, setNotice] = useState('');
  const toggle = (choice: 'name' | 'timezone') => {
    onTopic(topic === choice ? null : choice);
  };
  const data = !profile.isError && !profile.isPlaceholderData && profile.data?.id === session?.user.id ? profile.data : undefined;
  const name = data?.display_name?.trim() ?? '';
  return (
    <View className="gap-4 sm:gap-5">
      <View ref={identityCardRef} testID="settings-identity-card"
        className="relative overflow-hidden rounded-[26px] border border-mint-200 bg-mint-50 px-4 py-4 dark:border-mint-800 dark:bg-mint-900 sm:px-6 sm:py-5">
        {Platform.OS === 'web' ? (
          <View testID="settings-identity-text-scale" pointerEvents="none" aria-hidden className="absolute h-px w-4 opacity-0"
            onLayout={({ nativeEvent }) => setWebTextScale(nativeEvent.layout.width / 16)} />
        ) : null}
        <View pointerEvents="none" aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
          className="absolute inset-0">
          <LeafContours />
        </View>
        <View testID="settings-identity-content" onLayout={({ nativeEvent }) => setIdentityWidth(nativeEvent.layout.width)}>
          <SessionSettings profileLayout={identityLayout} hasDrafts={hasDrafts} revealSession={revealSession}
            keepIdentity={identityLayout !== 'stacked' && height / textScale >= 680}
            targetRef={topic === 'identity' ? targetRef : undefined} identityHeading={identityHeading} onStart={() => onTopic(null)}>
            <Identity name={name} email={session?.user.email || 'Signed in'} inline={identityLayout === 'inline'} headingRef={identityHeading} />
          </SessionSettings>
        </View>
      </View>
      {profile.isError ? <ErrorNotice message="Your profile couldn’t load." onRetry={() => profile.refetch()} /> : null}
      <View className="gap-2">
        <SettingsHeading>Preferences</SettingsHeading>
        <Card className="overflow-hidden">
          {!data && profile.isPending ? <View className="p-4"><Skeleton className="h-12 w-full" /></View> : null}
          {data ? (
            <>
              <SettingsDisclosure targetRef={topic === 'name' ? targetRef : undefined} label={settingsTopics.name.label} icon={settingsTopics.name.icon}
                detail={nameDraft ? 'Unsaved draft' : name || 'Add a name'} expanded={topic === 'name'} onToggle={() => toggle('name')} disabled={busy}>
                {(close) => <DisplayNameForm profile={data} draft={nameDraft} onDraft={onNameDraft}
                  close={close} onSaved={(removed) => setNotice(removed ? 'Display name removed.' : 'Display name saved.')} />}
              </SettingsDisclosure>
              <Divider />
              <SettingsDisclosure targetRef={topic === 'timezone' ? targetRef : undefined} label={settingsTopics.timezone.label} icon={settingsTopics.timezone.icon}
                detail={timeZoneDraft ? 'Unsaved draft' : data.timezone.replaceAll('_', ' ')}
                expanded={topic === 'timezone'} onToggle={() => toggle('timezone')} disabled={busy}>
                {(close) => <ReportingZoneForm profile={data} draft={timeZoneDraft} onDraft={onTimeZoneDraft}
                  close={close} onSaved={() => setNotice('Household time zone updated.')} />}
              </SettingsDisclosure>
              <Divider />
            </>
          ) : null}
          <Appearance targetRef={targetRef} topic={topic} onTopic={onTopic} busy={busy} />
        </Card>
        {notice ? <Text accessibilityLiveRegion="polite" aria-live="polite" className="text-sm text-mint-700 dark:text-mint-300">{notice}</Text> : null}
      </View>
      <View className="gap-2">
        <SettingsHeading>Plan, sharing and alerts</SettingsHeading>
        <HouseholdPlanSettings topic={topic} targetRef={targetRef} onTopic={onTopic} busy={busy} />
        <SettingsLinks items={profileLinks} disabled={busy} />
      </View>
    </View>
  );
}
