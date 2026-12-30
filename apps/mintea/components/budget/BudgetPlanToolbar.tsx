import { useState } from 'react';
import { Platform, Pressable, Text, View, useWindowDimensions } from 'react-native';

import { movePickerFocus } from '../../lib/choiceKeyboard';
import { segmentLabel, segmentSurface } from '../../lib/segmentStyles';
import { useTheme } from '../../lib/theme';
import { DecorativeIcon } from '../ui';

const panels = [
  ['categories', 'Categories'],
  ['targets', 'Irregular targets'],
  ['tags', 'Tag plans'],
] as const;
type Panel = typeof panels[number][0];
const ring = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-500';
const action = 'min-h-11 min-w-11 ios:min-h-[44px] ios:min-w-[44px] android:min-h-[48px] android:min-w-[48px] max-w-full flex-row items-center justify-center gap-1.5 rounded-xl px-2.5 hover:bg-ink-100 dark:hover:bg-ink-800';
const actionLabel = 'min-w-0 shrink text-sm font-medium text-ink-700 dark:text-ink-200 web:[overflow-wrap:anywhere]';

export function BudgetPlanToolbar({
  panel, onPanel, filter, onFilter, onOptions, tools, changing,
}: {
  panel: Panel;
  onPanel: (value: Panel) => void;
  filter: string;
  onFilter?: (() => void) | undefined;
  onOptions: () => void;
  tools?: { sectionId: string; onPress: () => void };
  changing: boolean;
}) {
  const { colors } = useTheme();
  const { width, fontScale } = useWindowDimensions();
  // The weekly pace card and sidebar can both change the available space.
  const [measured, setMeasured] = useState<number | null>(null);
  const available = (measured ?? width - 32) / Math.max(1, fontScale);
  const stacked = available < 610;
  const vertical = available < 266;
  const filtered = filter !== 'All';
  const showFilter = panel === 'categories' && onFilter;
  return (
    <View onLayout={({ nativeEvent }) => setMeasured(nativeEvent.layout.width)}
      className={stacked ? 'gap-1 px-2 pt-2 pb-1' : 'flex-row flex-wrap items-center justify-between gap-2 px-3 py-2'}>
      <View role="group" accessibilityLabel="Budget plan views"
        {...(Platform.OS === 'web' ? { onKeyDown: movePickerFocus } : {})}
        className={`max-w-full gap-0.5 rounded-xl bg-ink-100 p-0.5 dark:bg-ink-800 ${vertical ? '' : 'flex-row'}`}>
        {panels.map(([value, label]) => {
          const active = panel === value;
          const title = value === 'targets' && stacked && !vertical ? 'Targets' : label;
          return (
            <Pressable key={value} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ selected: active }}
              aria-pressed={active} onPress={() => onPanel(value)}
              className={`min-h-11 min-w-0 justify-center rounded-lg ${stacked ? vertical ? 'px-2' : 'flex-1 px-0.5' : 'px-3'} ${segmentSurface(active)}`}>
              <Text className={`text-center text-sm font-semibold web:[overflow-wrap:anywhere] ${segmentLabel(active)}`}>{title}</Text>
            </Pressable>
          );
        })}
      </View>
      <View className={`min-w-0 max-w-full flex-row flex-wrap items-center gap-1 ${stacked && (showFilter || tools) ? 'justify-between' : 'justify-end'}`}>
        {showFilter ? (
          <Pressable accessibilityRole="button" accessibilityLabel={`Filter categories, ${filtered ? filter : 'All categories'}`} onPress={onFilter}
            className={`${action} ${ring} ${filtered ? 'bg-mint-50 dark:bg-mint-950' : ''}`}>
            <DecorativeIcon name="options-outline" size={17} color={filtered ? colors.accent : colors.textMuted} />
            <Text className={filtered ? 'min-w-0 shrink text-sm font-semibold text-mint-800 dark:text-mint-200' : actionLabel}>
              {filtered ? filter : 'All categories'}
            </Text>
          </Pressable>
        ) : null}
        {tools ? <Pressable accessibilityRole="button" accessibilityLabel="Budget tools" aria-controls={tools.sectionId}
          onPress={tools.onPress} className={`${action} ${ring}`}>
          <Text className={actionLabel}>Budget tools</Text>
          <DecorativeIcon name="arrow-down-outline" size={15} color={colors.textMuted} />
        </Pressable> : null}
        <Pressable accessibilityRole="button" accessibilityLabel="More plan options"
          onPress={onOptions} disabled={changing} accessibilityState={{ disabled: changing }}
          className={`${action} ${ring} ${changing ? 'opacity-50' : ''}`}>
          <DecorativeIcon name="ellipsis-horizontal" size={17} color={colors.textMuted} />
          <Text className={actionLabel}>Options</Text>
        </Pressable>
      </View>
    </View>
  );
}
