import { Text, View } from 'react-native';
import { SegmentedControl } from './ui';
import { useFamilyView } from '../lib/familyView';

export function FamilyViewSwitcher() {
  const { view, setView } = useFamilyView();
  return (
    <View className="border-b border-ink-200 bg-white px-4 py-2 dark:border-ink-800 dark:bg-ink-900">
      <View className="w-full max-w-6xl flex-row items-center gap-3 self-center">
        <Text className="text-xs font-semibold uppercase tracking-wider text-ink-500 dark:text-ink-400">
          View
        </Text>
        <SegmentedControl
          options={[
            { value: 'family' as const, label: 'Family' },
            { value: 'my' as const, label: 'My' },
          ]}
          value={view}
          onChange={setView}
          className="w-48"
        />
        <Text className="hidden flex-1 text-xs text-ink-500 dark:text-ink-400 sm:flex">
          {view === 'family'
            ? 'Family-visible accounts and activity only.'
            : 'Family accounts plus your private accounts.'}
        </Text>
      </View>
    </View>
  );
}
