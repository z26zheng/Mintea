import { Text, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';

import { monogram } from '../assets/mintea-mark.json';
import { useTheme } from '../lib/theme';

export function MinteaMark({
  size = 44,
  accessibilityLabel = 'Mintea',
}: {
  size?: number;
  accessibilityLabel?: string;
}) {
  const { isDark } = useTheme();
  const color = isDark ? '#BDE39B' : '#377C45';
  return (
    <Svg
      width={size}
      height={size}
      viewBox="9 5 48 44"
      accessibilityRole="image"
      accessibilityLabel={accessibilityLabel}
    >
      <Path
        d={monogram.path}
        fill="none"
        stroke={color}
        strokeWidth={monogram.width}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <Path d="M39.8 15.8c1-6.7 5-9.1 14.7-9.1-1.2 7.7-5.8 10.4-14.7 9.1Z" fill={color} />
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
    <View className="flex-row items-center gap-1.5">
      <View aria-hidden><MinteaMark size={compact ? 30 : 40} /></View>
      <View>
        <Text
          className={`font-display web:font-extrabold tracking-[-0.9px] text-ink-900 dark:text-ink-50 ${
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
