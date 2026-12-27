import { Pressable, Text, View } from 'react-native';
import type { CsvAmountFormat, CsvNumberChoice } from '@mintea/core';

export function CsvNumberFormat({ sample, selected, disabled, onChange }: {
  sample: CsvNumberChoice;
  selected?: CsvAmountFormat;
  disabled: boolean;
  onChange: (next: CsvAmountFormat) => void;
}) {
  const options = [
    { key: 'decimal-point', label: 'Decimal point', example: '1,234.56', value: sample.point },
    { key: 'decimal-comma', label: 'Decimal comma', example: '1.234,56', value: sample.comma },
  ] as const;
  return (
    <View className="gap-2">
      <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">How should Mintea read {sample.raw}?</Text>
      <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">
        This is the {sample.field} on line {sample.line}. Choose one format for the whole file.
      </Text>
      <View accessibilityRole="radiogroup" accessibilityLabel="CSV number format" className="flex-row flex-wrap gap-2">
        {options.map(({ key, label, example, value }) => {
          const checked = selected === key;
          return (
            <Pressable key={key} accessibilityRole="radio" accessibilityState={{ checked, disabled }}
              aria-checked={checked} disabled={disabled} onPress={() => onChange(key)}
              className={'min-h-12 min-w-[160px] flex-1 gap-1 rounded-xl border p-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500 ' +
                (checked ? 'border-mint-600 bg-mint-50 dark:border-mint-400 dark:bg-mint-950' : 'border-ink-200 hover:bg-ink-50 dark:border-ink-700 dark:hover:bg-ink-800')}>
              <View className="flex-row flex-wrap items-center justify-between gap-1">
                <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">{label}</Text>
                <View accessible={false} aria-hidden className={'h-4 w-4 rounded-full ' + (checked
                  ? 'border-[5px] border-mint-700 dark:border-mint-400' : 'border border-ink-400')} />
              </View>
              <Text className="text-xs text-ink-600 dark:text-ink-300">Example {example}</Text>
              <Text className="text-sm font-semibold tabular-nums text-ink-900 dark:text-ink-50">Reads as {value}</Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}
