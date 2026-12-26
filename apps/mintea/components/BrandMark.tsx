import { useId } from 'react';
import { Text, View } from 'react-native';
import Svg, {
  Defs,
  LinearGradient,
  Path,
  Rect,
  Stop,
} from 'react-native-svg';

import { leaf, monogram } from '../assets/mintea-mark.json';

export function MinteaMark({
  size = 44,
  accessibilityLabel = 'Mintea',
}: {
  size?: number;
  accessibilityLabel?: string;
}) {
  const gradient = `mark-${useId().replace(/[^a-zA-Z0-9]/g, '')}`;
  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      accessibilityRole="image"
      accessibilityLabel={accessibilityLabel}
    >
      <Defs>
        <LinearGradient id={gradient} x1="0" y1="0" x2="1" y2="1">
          <Stop offset="0" stopColor="#2CC596" />
          <Stop offset="0.55" stopColor="#138661" />
          <Stop offset="1" stopColor="#0C5A46" />
        </LinearGradient>
      </Defs>

      <Rect
        x="1"
        y="1"
        width="62"
        height="62"
        rx="18"
        fill={`url(#${gradient})`}
      />
      <Path
        d={monogram.path}
        fill="none"
        stroke={monogram.color}
        strokeWidth={monogram.width}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <Path
        d={leaf.path}
        fill="none"
        stroke={leaf.color}
        strokeWidth={leaf.width}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}

export function MinteaLockup({
  compact = false,
  subtitle,
}: {
  compact?: boolean;
  subtitle?: string;
}) {
  return (
    <View className="flex-row items-center gap-3">
      <MinteaMark size={compact ? 36 : 48} />
      <View>
        <Text
          className={`font-bold tracking-tight text-ink-900 dark:text-ink-50 ${
            compact ? 'text-xl' : 'text-2xl'
          }`}
        >
          Mintea
        </Text>
        {subtitle ? (
          <Text className="mt-0.5 text-xs text-ink-500 dark:text-ink-400">
            {subtitle}
          </Text>
        ) : null}
      </View>
    </View>
  );
}
