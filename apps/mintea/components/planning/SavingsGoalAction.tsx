import type { Ref } from 'react';
import { Pressable, Text, type View } from 'react-native';

export function SavingsGoalAction({ goalName, label, onPress, disabled = false, prominent = false, expanded, controls, ref }: {
  goalName: string;
  label: string;
  onPress: () => void;
  disabled?: boolean;
  prominent?: boolean;
  expanded?: boolean;
  controls?: string;
  ref?: Ref<View>;
}) {
  return (
    <Pressable ref={ref} accessibilityRole="button" accessibilityLabel={`${label} for ${goalName}`}
      accessibilityState={{ disabled, expanded }} aria-expanded={expanded} aria-controls={controls}
      disabled={disabled} onPress={onPress}
      className={`min-h-11 min-w-11 max-w-full items-center justify-center rounded-xl px-3 py-1.5
        focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-600 dark:focus-visible:ring-mint-300
        ${prominent ? 'bg-mint-100 hover:bg-mint-200 dark:bg-mint-900 dark:hover:bg-mint-800'
          : 'hover:bg-ink-100 dark:hover:bg-ink-800'} ${disabled ? 'opacity-50' : ''}`}>
      <Text className="min-w-0 text-center text-sm font-semibold leading-5 text-mint-800 dark:text-mint-200 web:[overflow-wrap:anywhere]">{label}</Text>
    </Pressable>
  );
}
