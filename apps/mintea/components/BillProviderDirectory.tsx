import { useState } from 'react';
import { Keyboard, Linking, Platform, Pressable, Text, View } from 'react-native';
import {
  BILL_PROVIDER_GUIDE_GROUPS,
  billProviderGuide,
  searchBillProviderGuides,
  type AssistedBillKind,
  type BillProviderGuideGroup,
} from '@mintea/core';

import { moveInlineRadio } from '../lib/choiceKeyboard';
import { useTheme } from '../lib/theme';
import { useInlineFocus } from '../lib/useInlineFocus';
import { Button, DecorativeIcon, ErrorNotice, Field } from './ui';

const detail = 'text-sm leading-5 text-ink-600 dark:text-ink-300';
const strong = 'text-sm font-semibold text-ink-900 dark:text-ink-100 web:[overflow-wrap:anywhere]';
const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500';
const targetHeight = 'min-h-11 ios:min-h-[44px] android:min-h-[48px]';
const pageSize = 6;

export function PublicBillGuideLink({ providerId, kind }: { providerId: string; kind: AssistedBillKind }) {
  const { colors } = useTheme();
  const [error, setError] = useState(false);
  const guide = billProviderGuide(providerId, kind);
  if (!guide) return null;
  const openGuide = () => {
    setError(false);
    void Linking.openURL(guide.url).catch(() => setError(true));
  };
  return (
    <View className="min-w-0 max-w-full items-start gap-1">
      <Pressable accessibilityRole="link" accessibilityLabel={`Official help · ${guide.title}`}
        className={`min-w-0 max-w-full flex-row items-center gap-[6px] rounded-lg px-[8px] py-[8px] ${targetHeight} ${focus}`}
        {...(Platform.OS === 'web' ? { href: guide.url, hrefAttrs: { target: '_blank', rel: 'noopener noreferrer' } } : { onPress: openGuide })}>
        <Text className="min-w-0 shrink text-sm font-semibold text-mint-800 dark:text-mint-300 web:[overflow-wrap:anywhere]">{guide.title}</Text>
        <DecorativeIcon name="open-outline" size={16} color={colors.accent} />
      </Pressable>
      {error ? <ErrorNotice message="Could not open the guide. Find it in the biller’s official help center." /> : null}
    </View>
  );
}

export function BillProviderDirectory({ kind, fullWidth = false }: { kind: AssistedBillKind; fullWidth?: boolean }) {
  const { colors } = useTheme();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [group, setGroup] = useState<BillProviderGuideGroup>();
  const [selected, setSelected] = useState<string>();
  const [limit, setLimit] = useState(pageSize);
  const resultFocus = useInlineFocus();

  const all = open ? searchBillProviderGuides(kind) : [];
  const groups = BILL_PROVIDER_GUIDE_GROUPS.filter(({ id }) => all.some((item) => item.group === id));
  const allMatches = open ? searchBillProviderGuides(kind, search) : [];
  const matches = group ? allMatches.filter((entry) => entry.group === group) : allMatches;
  const visible = matches.slice(0, limit);
  const outsideCategory = group && !matches.length ? allMatches[0] : undefined;
  const nextGuide = matches[limit];
  const cancellation = kind === 'cancel';

  function selectGroup(next?: BillProviderGuideGroup) {
    resultFocus.cancel();
    setGroup(next);
    setSelected(undefined);
    setLimit(pageSize);
  }

  function focusResult(id: string) {
    resultFocus.request(id);
    if (Platform.OS !== 'web') Keyboard.dismiss();
  }

  return (
    <View className={`gap-2 ${fullWidth ? 'w-full' : 'items-start'}`}>
      <Pressable accessibilityRole="button" aria-expanded={open} accessibilityState={{ expanded: open }}
        className={`max-w-full flex-row items-center gap-2 rounded-xl border border-ink-200 px-3 py-2 dark:border-ink-800 ${targetHeight} ${focus}`}
        onPress={() => { resultFocus.cancel(); setOpen(!open); }}>
        <Text className={`min-w-0 ${fullWidth ? 'flex-1' : 'shrink'} ${strong}`}>{open ? 'Hide provider guides' : cancellation ? 'Find official cancellation guides' : 'Find official billing support'}</Text>
        <DecorativeIcon name={open ? 'chevron-up' : 'chevron-down'} size={16} color={colors.accent} />
      </Pressable>
      {open ? (
        <View className="w-full gap-3 rounded-xl border border-ink-200 p-3 dark:border-ink-800">
          <Text className={detail}>Choose the company or app store named on your receipt. These public guides cover US services.</Text>
          {!cancellation ? <Text className={detail}>Use official billing support to ask about your current price and available plans.</Text> : null}
          <Field label="Search billers" inputMode="search" value={search} autoCorrect={false} autoCapitalize="none" maxLength={100}
            onChangeText={(text) => {
              resultFocus.cancel();
              setSearch(text);
              setSelected(undefined);
              setLimit(pageSize);
            }} />
          <View accessibilityRole="radiogroup" accessibilityLabel="Provider category" className="flex-row flex-wrap gap-2"
            {...(Platform.OS === 'web' ? { onKeyDown: moveInlineRadio } : {})}>
            {[{ id: undefined, label: 'All categories' }, ...groups].map(({ id, label }) => (
              <Pressable key={id ?? 'all'} accessibilityRole="radio" aria-checked={id === group} accessibilityState={{ checked: id === group }}
                tabIndex={Platform.OS === 'web' ? (id === group ? 0 : -1) : undefined}
                className={`max-w-full justify-center rounded-lg border px-3 py-2 ${targetHeight} ${focus} ${id === group
                  ? 'border-mint-500 bg-mint-50 dark:bg-mint-950' : 'border-ink-200 dark:border-ink-800'}`}
                onPress={() => selectGroup(id)}>
                <Text className={strong}>{label}</Text>
              </Pressable>
            ))}
          </View>
          {matches.length && (search.trim() || limit > pageSize) ? (
            <Text accessibilityLiveRegion="polite" aria-live="polite" className={detail}>
              {matches.length} {matches.length === 1 ? 'biller' : 'billers'} found.
              {nextGuide ? ` Showing the first ${visible.length}.` : null}
            </Text>
          ) : null}
          {groups.map(({ id, label }) => {
            const entries = visible.filter((entry) => entry.group === id);
            if (!entries.length) return null;
            return (
              <View key={id} className="gap-1.5">
                <Text accessibilityRole="header" aria-level={3} className={strong}>{label}</Text>
                {entries.map((entry) => (
                  <View key={entry.id} className="gap-1 rounded-xl border border-ink-200 dark:border-ink-800">
                    <Pressable ref={resultFocus.target(entry.id)} accessibilityRole="button" aria-expanded={selected === entry.id}
                      accessibilityState={{ expanded: selected === entry.id }}
                      className={`flex-row items-center gap-2 rounded-xl px-3 ${targetHeight} ${focus}`}
                      onPress={() => setSelected(selected === entry.id ? undefined : entry.id)}>
                      <Text className={`min-w-0 flex-1 ${strong}`}>{entry.name}</Text>
                      <DecorativeIcon name={selected === entry.id ? 'chevron-up' : 'chevron-down'} size={16} color={colors.textMuted} />
                    </Pressable>
                    {selected === entry.id ? (
                      <View className="gap-1 px-3 pb-2">
                        <Text className={detail}>{entry.guide.detail}</Text>
                        <PublicBillGuideLink key={entry.id} providerId={entry.id} kind={kind} />
                      </View>
                    ) : null}
                  </View>
                ))}
              </View>
            );
          })}
          {!matches.length ? (
            <View className="items-start gap-2">
              <Text accessibilityLiveRegion="polite" aria-live="polite" className={detail}>{outsideCategory
                ? 'No guides in this category. There are matching guides in other categories.'
                : cancellation
                  ? 'No verified guide found. Use the provider’s official help center or the app store that billed you.'
                  : 'No verified guide found. Look for billing or retention support in the provider’s official app or website.'}</Text>
              {outsideCategory ? <Button label="Search all categories" variant="secondary" onPress={() => {
                selectGroup();
                focusResult(outsideCategory.id);
              }} /> : null}
            </View>
          ) : null}
          {nextGuide ? <Button label="Show more guides" variant="secondary" className="self-start" onPress={() => {
            focusResult(nextGuide.id);
            setLimit(limit + pageSize);
          }} /> : null}
        </View>
      ) : null}
    </View>
  );
}
