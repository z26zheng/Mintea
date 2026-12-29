import { useEffect, useId, useLayoutEffect, useRef, useState, type ComponentProps, type RefObject } from 'react';
import { AccessibilityInfo, Platform, Pressable, ScrollView, Text, View } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import Ionicons from '@expo/vector-icons/Ionicons';

import { DialogFocusReturn } from '../DialogFocusReturn';
import { PickerBackdrop, PickerModal } from '../PickerModal';
import { useTheme } from '../../lib/theme';
import { useInlineFocus } from '../../lib/useInlineFocus';
import { useMotionAllowed } from '../../lib/useMotionAllowed';
import {
  DEFAULT_OVERVIEW, moveOverviewCard, overviewStorageKey, parseOverviewLayout, toggleOverviewCard,
  visibleOverviewCards, type OverviewCard, type OverviewLayout,
} from '../../lib/overviewLayout';
import { Button, IconButton } from '../ui';

const CARDS: Record<OverviewCard, { icon: ComponentProps<typeof Ionicons>['name']; title: string }> = {
  trend: { icon: 'trending-up-outline', title: 'Balance chart' },
  budget: { icon: 'pie-chart-outline', title: 'Budget' },
  cash: { icon: 'swap-horizontal-outline', title: 'Cash flow' },
  activity: { icon: 'receipt-outline', title: 'Recent activity' },
  bills: { icon: 'calendar-outline', title: 'Upcoming bills' },
  goal: { icon: 'flag-outline', title: 'Savings goal' },
  spending: { icon: 'stats-chart-outline', title: 'Top spending' },
  balances: { icon: 'wallet-outline', title: 'Account balances' },
};

export function useOverviewLayout(userId: string, section: RefObject<unknown>) {
  const key = overviewStorageKey(userId);
  const trigger = useRef<View>(null);
  const [saved, setSaved] = useState<{ key: string; layout: OverviewLayout } | null>(null);
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    if (saved?.key === key) return;
    let current = true;
    void AsyncStorage.getItem(key).then((raw) => {
      if (current) setSaved({ key, layout: parseOverviewLayout(raw) });
    }).catch(() => {
      if (current) setSaved({ key, layout: DEFAULT_OVERVIEW });
    });
    return () => { current = false; };
  }, [key, saved?.key]);
  const ready = saved?.key === key;
  const layout = ready ? saved.layout : DEFAULT_OVERVIEW;

  const close = () => setEditing(false);
  return {
    trigger,
    layout,
    ready,
    edit: () => setEditing(true),
    editor: editing && ready ? (
      <>
        <DialogFocusReturn fallback={trigger} section={section} />
        <LayoutEditor key={key} layout={layout} close={close}
          save={async (next) => {
            await AsyncStorage.setItem(key, JSON.stringify(next));
            setSaved({ key, layout: next });
            close();
          }} />
      </>
    ) : null,
  };
}

function LayoutEditor({ layout, close, save }: {
  layout: OverviewLayout; close: () => void; save: (next: OverviewLayout) => Promise<void>;
}) {
  const { colors } = useTheme();
  const heading = useRef<Text>(null);
  const headingId = useId();
  const web = Platform.OS === 'web';
  const [draft, setDraft] = useState(layout);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [announcement, setAnnouncement] = useState('');
  const control = useInlineFocus();
  const motion = useMotionAllowed(web, true);
  const elements = useRef(new Map<OverviewCard, HTMLElement>());
  const before = useRef(new Map<OverviewCard, number>());
  // Measure the two rows that actually traded places. A second move can
  // start from the first animation's current position, including at zoom.
  useLayoutEffect(() => {
    const animations: Animation[] = [];
    if (motion) {
      for (const [id, oldTop] of before.current) {
        const element = elements.current.get(id);
        if (!element?.animate) continue;
        const distance = oldTop - element.getBoundingClientRect().top;
        if (distance) animations.push(element.animate(
          [{ transform: `translateY(${distance}px)` }, { transform: 'translateY(0)' }],
          { duration: 170, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' },
        ));
      }
    }
    before.current.clear();
    return () => { for (const animation of animations) animation.cancel(); };
  }, [draft, motion]);
  const visible = visibleOverviewCards(draft);
  const rows = [...visible, ...draft.order.filter((id) => draft.hidden.includes(id))];
  function move(id: OverviewCard, direction: -1 | 1) {
    const next = moveOverviewCard(draft, id, direction);
    if (busy || next === draft) return;
    const index = visibleOverviewCards(next).indexOf(id);
    if (motion) {
      for (const card of [id, visible[index]!]) {
        const element = elements.current.get(card);
        if (element) before.current.set(card, element.getBoundingClientRect().top);
      }
    }
    // Keep moving in the same direction until the edge disables that button.
    control.request(`${id}-${visible[index + direction] ? direction : -direction}`);
    setDraft(next);
    setAnnouncement(`${CARDS[id].title} moved to position ${index + 1} of ${visible.length}.`);
  }
  function toggle(id: OverviewCard) {
    const next = toggleOverviewCard(draft, id);
    if (busy || next === draft) return;
    control.request(id);
    setDraft(next);
    setAnnouncement(`${CARDS[id].title} ${next.hidden.includes(id) ? 'hidden' : 'shown'}.`);
  }
  return (
    <PickerModal visible transparent animationType="none" surface="bg-black/40"
      {...(web ? { 'aria-labelledby': headingId } : {})}
      onShow={() => {
        requestAnimationFrame(() => {
          if (!heading.current) return;
          if (web) heading.current.focus();
          else AccessibilityInfo.sendAccessibilityEvent(heading.current, 'focus');
        });
      }}
      onRequestClose={() => { if (!busy) close(); }}>
      <View className={`min-h-0 flex-1 items-center justify-end sm:justify-center ${web ? 'bg-black/40' : ''}`}>
        <PickerBackdrop onPress={() => { if (!busy) close(); }} />
        <View accessibilityViewIsModal className="min-h-0 max-h-[94%] w-full max-w-[490px] overflow-hidden rounded-t-[28px] bg-white dark:bg-ink-900 sm:rounded-[28px]">
          <View className="flex-row items-center gap-3 px-5 pb-1 pt-5 sm:px-6">
            <View className="min-w-0 flex-1">
              <Text ref={heading} nativeID={headingId} tabIndex={web ? -1 : undefined} accessibilityRole="header" aria-level={2}
                className="text-2xl font-semibold tracking-[-0.8px] text-ink-900 dark:text-white">Edit overview</Text>
            </View>
            <IconButton label="Close overview editor" name="close" onPress={close} disabled={busy} />
          </View>
          <ScrollView className="min-h-0 shrink" contentContainerClassName="px-3 sm:px-4">
            <Text className="px-2 pb-4 text-sm leading-5 text-ink-600 dark:text-ink-300">
              Layout changes apply to this account on this device.
              {draft.hidden.length ? ' Find hidden cards at the end of the list.' : ''}
            </Text>
            {rows.map((id, index) => {
              const hidden = draft.hidden.includes(id);
              const last = !hidden && visible.length === 1;
              const { icon, title } = CARDS[id];
              return (
                <View key={id} ref={web ? (node) => {
                  if (node) elements.current.set(id, node as unknown as HTMLElement);
                  else elements.current.delete(id);
                } : undefined}>
                  {index === visible.length ? (
                    <Text accessibilityRole="header" aria-level={3} className="px-2 pb-2 pt-4 text-sm font-semibold text-ink-700 dark:text-ink-200">Hidden cards</Text>
                  ) : null}
                  <View className="min-h-[60px] flex-row items-center border-t border-ink-100 pl-2 dark:border-ink-800">
                    <Ionicons aria-hidden accessible={false} name={icon} color={hidden ? colors.textMuted : colors.accent} size={18} />
                    <Text className={`ml-2 min-w-0 flex-1 text-sm font-medium ${hidden ? 'text-ink-500 dark:text-ink-400' : 'text-ink-900 dark:text-ink-50'}`}>{title}</Text>
                    {!hidden ? ([-1, 1] as const).map((direction) => {
                      const disabled = busy || !visible[index + direction];
                      return (
                        <Pressable key={direction} ref={control.target<View>(`${id}-${direction}`)}
                          accessibilityRole="button" accessibilityLabel={`Move ${title} ${direction < 0 ? 'up' : 'down'}`}
                          accessibilityState={{ disabled }} disabled={disabled} onPress={() => move(id, direction)}
                          className={`h-11 w-11 items-center justify-center rounded-full focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-500 ${disabled ? 'opacity-25' : 'hover:bg-ink-100 dark:hover:bg-ink-800'}`}>
                          <Ionicons aria-hidden accessible={false} name={direction === -1 ? 'arrow-up' : 'arrow-down'} size={18} color={colors.textMuted} />
                        </Pressable>
                      );
                    }) : null}
                    <Pressable ref={control.target<View>(id)} accessibilityRole="button" accessibilityLabel={`${hidden ? 'Show' : 'Hide'} ${title}`}
                      disabled={busy || last} accessibilityState={{ disabled: busy || last }} onPress={() => toggle(id)}
                      className={`min-h-11 min-w-11 items-center justify-center rounded-xl px-2 hover:bg-ink-100 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-500 dark:hover:bg-ink-800 ${last ? 'opacity-30' : ''}`}>
                      <Text className={`text-sm font-semibold ${hidden ? 'text-mint-700 dark:text-mint-300' : 'text-ink-700 dark:text-ink-200'}`}>
                        {hidden ? 'Show' : 'Hide'}
                      </Text>
                    </Pressable>
                  </View>
                </View>
              );
            })}
          </ScrollView>
          <View className="gap-2 border-t border-ink-100 px-4 py-4 dark:border-ink-800 sm:px-5">
            <Text accessibilityLiveRegion="polite" aria-live="polite" className="absolute h-px w-px overflow-hidden opacity-0">{announcement}</Text>
            {error ? <Text accessibilityRole="alert" className="text-sm text-negative dark:text-red-300">Couldn’t save. Allow device storage and try again.</Text> : null}
            <View className="flex-row flex-wrap items-center justify-between gap-2">
              <Button variant="ghost" label="Reset" disabled={busy} onPress={() => { setDraft(DEFAULT_OVERVIEW); setAnnouncement('Default order restored.'); }} />
              <Button label="Save layout" loading={busy} onPress={async () => {
                if (busy) return;
                setBusy(true);
                setError(false);
                try { await save(draft); } catch { setBusy(false); setError(true); }
              }} />
            </View>
          </View>
        </View>
      </View>
    </PickerModal>
  );
}
