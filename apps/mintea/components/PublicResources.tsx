import { Link, type Href } from 'expo-router';
import { Pressable, Text, View } from 'react-native';

import { useTheme } from '../lib/theme';
import { MinteaLockup } from './BrandMark';
import { DecorativeIcon } from './ui';

export const publicFocus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-600 dark:focus-visible:ring-mint-300';
export const publicMuted = 'text-ink-600 dark:text-ink-300';
export const publicAccent = 'text-mint-800 dark:text-mint-300';

export function PublicResourceHeader({ label, onClose }: { label: string; onClose: () => void }) {
  const { colors } = useTheme();
  return (
    <View className="border-b border-ink-200 dark:border-ink-800">
      <View className="w-full max-w-[1136px] flex-row flex-wrap items-center justify-between gap-2 self-center px-4 py-3 sm:px-8">
        <MinteaLockup compact />
        <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onClose}
          className={`min-h-11 min-w-11 items-center justify-center rounded-full bg-ink-100 hover:bg-ink-200 dark:bg-ink-800 dark:hover:bg-ink-700 ${publicFocus}`}>
          <DecorativeIcon name="close" color={colors.textMuted} size={21} />
        </Pressable>
      </View>
    </View>
  );
}

export function PublicResourceLink({ href, label, primary = false, onPress }: {
  href: Href; label: string; primary?: boolean; onPress?: () => void;
}) {
  const { colors, isDark } = useTheme();
  return (
    <Link href={href} asChild>
      <Pressable accessibilityRole="link" onPress={onPress}
        className={`min-h-11 max-w-full flex-row items-center gap-2 self-start px-3 py-2.5 ${publicFocus} ${primary
          ? 'rounded-xl bg-mint-800 hover:bg-mint-900 dark:bg-mint-300 dark:hover:bg-mint-200'
          : 'rounded-lg hover:bg-ink-100 dark:hover:bg-ink-800'}`}>
        <Text className={`min-w-0 shrink text-base font-semibold ${primary ? 'text-white dark:text-ink-950' : publicAccent}`}>{label}</Text>
        <DecorativeIcon name="arrow-forward" color={primary ? (isDark ? '#0D1411' : '#FFFFFF') : colors.accent} size={17} />
      </Pressable>
    </Link>
  );
}
