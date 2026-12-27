import { useState } from 'react';
import { Linking, Platform, Pressable, Text, View } from 'react-native';
import {
  BILL_PROVIDER_GUIDE_GROUPS,
  billProviderGuide,
  searchBillProviderGuides,
  type AssistedBillKind,
  type BillProviderGuideGroup,
} from '@mintea/core';

import { moveInlineRadio } from '../lib/choiceKeyboard';
import { useTheme } from '../lib/theme';
import { Button, DecorativeIcon, ErrorNotice, Field } from './ui';

const detail = 'text-sm leading-5 text-ink-600 dark:text-ink-300';
const strong = 'text-sm font-semibold text-ink-900 dark:text-ink-100 web:[overflow-wrap:anywhere]';
const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500';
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
        className={`min-h-11 android:min-h-[48px] min-w-0 max-w-full flex-row items-center gap-[6px] rounded-lg px-[8px] py-[8px] ${focus}`}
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

  const all = open ? searchBillProviderGuides(kind) : [];
  const groups = BILL_PROVIDER_GUIDE_GROUPS.filter(({ id }) => all.some((item) => item.group === id));
  const matches = open ? searchBillProviderGuides(kind, search, group) : [];
  const visible = matches.slice(0, limit);
  const cancellation = kind === 'cancel';

  function selectGroup(next?: BillProviderGuideGroup) {
    setGroup(next);
    setSelected(undefined);
    setLimit(pageSize);
  }

  return (
    <View className={`gap-2 ${fullWidth ? 'w-full' : 'items-start'}`}>
      <Pressable accessibilityRole="button" aria-expanded={open} accessibilityState={{ expanded: open }}
        className={`min-h-11 max-w-full flex-row items-center gap-2 rounded-xl border border-ink-200 px-3 py-2 dark:border-ink-800 ${focus}`}
        onPress={() => setOpen(!open)}>
        <Text className={`min-w-0 ${fullWidth ? 'flex-1' : 'shrink'} ${strong}`}>{open ? 'Hide provider guides' : cancellation ? 'Find official cancellation guides' : 'Find official billing support'}</Text>
        <DecorativeIcon name={open ? 'chevron-up' : 'chevron-down'} size={16} color={colors.accent} />
      </Pressable>
      {open ? (
        <View className="w-full gap-3 rounded-xl border border-ink-200 p-3 dark:border-ink-800">
          <Text className={detail}>Choose the company or app store named on your receipt. These public guides cover US services.</Text>
          {!cancellation ? <Text className={detail}>Use official billing support to ask about your current price and available plans.</Text> : null}
          <Field label="Search billers" inputMode="search" value={search} autoCorrect={false} autoCapitalize="none" maxLength={100}
            onChangeText={(text) => { setSearch(text); setSelected(undefined); setLimit(pageSize); }} />
          <View accessibilityRole="radiogroup" accessibilityLabel="Provider category" className="flex-row flex-wrap gap-2"
            {...(Platform.OS === 'web' ? { onKeyDown: moveInlineRadio } : {})}>
            {[{ id: undefined, label: 'All categories' }, ...groups].map(({ id, label }) => (
              <Pressable key={id ?? 'all'} accessibilityRole="radio" aria-checked={id === group} accessibilityState={{ checked: id === group }}
                tabIndex={Platform.OS === 'web' ? (id === group ? 0 : -1) : undefined}
                className={`min-h-11 max-w-full justify-center rounded-lg border px-3 py-2 ${focus} ${id === group
                  ? 'border-mint-500 bg-mint-50 dark:bg-mint-950' : 'border-ink-200 dark:border-ink-800'}`}
                onPress={() => selectGroup(id)}>
                <Text className={strong}>{label}</Text>
              </Pressable>
            ))}
          </View>
          {search.trim() ? (
            <Text accessibilityLiveRegion="polite" aria-live="polite" className={detail}>
              {matches.length} {matches.length === 1 ? 'biller' : 'billers'} found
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
                    <Pressable accessibilityRole="button" aria-expanded={selected === entry.id} accessibilityState={{ expanded: selected === entry.id }}
                      className={`min-h-11 flex-row items-center gap-2 rounded-xl px-3 ${focus}`}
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
          {!matches.length ? <Text className={detail}>No verified guide found. Use the help center named on your bill or in the billing app store.</Text> : null}
          {matches.length > limit ? <Button label="Show more guides" variant="secondary" className="self-start" onPress={() => setLimit(limit + pageSize)} /> : null}
        </View>
      ) : null}
    </View>
  );
}
