import type { ComponentProps } from 'react';
import { Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useTheme } from '../lib/theme';

type Glyph = ComponentProps<typeof Ionicons>['name'];

const glyphs: [RegExp, Glyph, string, string, string][] = [
  [/^split$/, 'git-branch-outline', 'bg-[#F2EEFF] dark:bg-[#332E48]', '#614C9D', '#C8B6FF'],
  [/market|grocer|food/, 'basket-outline', 'bg-[#F2EEFF] dark:bg-[#332E48]', '#614C9D', '#C8B6FF'],
  [/restaurant|dining|lunch|dinner|bakery/, 'restaurant-outline', 'bg-[#FCF0DF] dark:bg-[#392D22]', '#9F5510', '#FAD49B'],
  [/coffee|tea |café/, 'cafe-outline', 'bg-[#F6ECE4] dark:bg-[#352A21]', '#885435', '#F6C9B1'],
  [/transit|rideshare|transport|gasoline|parking|^auto |car /, 'car-outline', 'bg-[#E6F2FC] dark:bg-[#193044]', '#256294', '#98D4FF'],
  [/subscription|streaming|entertain|cinema|movies|music|games/, 'play-outline', 'bg-[#FCEAF2] dark:bg-[#41243A]', '#A33765', '#F9AFD6'],
  [/\b(?:rent|mortgage|home|housing)\b/, 'home-outline', 'bg-[#EAF2F9] dark:bg-[#253643]', '#335C83', '#B7D3F0'],
  [/salary|paycheck|payroll|income/, 'arrow-down-outline', 'bg-mint-100 dark:bg-mint-950', '#006342', '#76E6AF'],
  [/shopping|clothing|retail/, 'bag-handle-outline', 'bg-[#F9EBE2] dark:bg-[#34291F]', '#9C5027', '#F6C6AA'],
  [/electric|utility|utilities|gas & water|trash|internet/, 'flash-outline', 'bg-[#FFF4D0] dark:bg-[#38321F]', '#845505', '#FAE297'],
  [/phone|mobile/, 'phone-portrait-outline', 'bg-[#E6F1FF] dark:bg-[#1B3549]', '#265F9F', '#A4D0FF'],
  [/health|medical|pharmacy|dentist|fitness/, 'heart-outline', 'bg-[#FCEAF2] dark:bg-[#41243A]', '#A33765', '#F9AFD6'],
  [/flight|vacation|travel|hotel/, 'airplane-outline', 'bg-[#E6F2FC] dark:bg-[#193044]', '#256294', '#98D4FF'],
  [/gift|charity/, 'gift-outline', 'bg-[#F6ECE4] dark:bg-[#352A21]', '#885435', '#F6C9B1'],
  [/pets/, 'paw-outline', 'bg-[#F9EBE2] dark:bg-[#34291F]', '#9C5027', '#F6C6AA'],
  [/transfer|credit card payment/, 'swap-horizontal-outline', 'bg-ink-100 dark:bg-ink-800', '#495851', '#ABB9B2'],
];

export function ActivityGlyph({ name, category, compact = false }: { name: string; category: string; compact?: boolean }) {
  const { isDark, colors } = useTheme();
  const label = category.trim().toLocaleLowerCase('en-US');
  const glyph = glyphs.find(([pattern]) => pattern.test(label));
  return (
    <View aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
      className={`${compact ? 'h-9 w-9' : 'h-10 w-10'} shrink-0 items-center justify-center rounded-full ${glyph?.[2] ?? 'bg-ink-100 dark:bg-ink-800'}`}>
      {glyph ? <Ionicons name={glyph[1]} size={compact ? 18 : 20} color={isDark ? glyph[4] : glyph[3]} accessible={false} />
        : <Text style={{ color: colors.textMuted }} className="text-base font-semibold">{Array.from(name.trim())[0]?.toUpperCase() ?? '•'}</Text>}
    </View>
  );
}

const transferGlyphs = { in: 'arrow-down-outline', out: 'arrow-up-outline', pair: 'swap-horizontal-outline' } as const;

export function OverviewActivityGlyph({ category, incoming = false, hasAccount = false, transfer }: {
  category: string; incoming?: boolean; hasAccount?: boolean; transfer?: keyof typeof transferGlyphs;
}) {
  const { colors, isDark } = useTheme();
  const label = category.trim().toLocaleLowerCase('en-US');
  const glyph = transfer ? undefined : glyphs.find(([pattern]) => pattern.test(label));
  const icon = transfer ? transferGlyphs[transfer] : glyph?.[1] ?? (incoming ? 'arrow-down-outline'
    : hasAccount ? 'wallet-outline' : 'receipt-outline');
  const accent = incoming && !transfer;
  const surface = accent ? 'bg-mint-100/70 dark:bg-mint-950' : glyph?.[2] ?? 'bg-ink-100/80 dark:bg-ink-800';
  const color = accent ? colors.accent : glyph ? glyph[isDark ? 4 : 3] : colors.textMuted;
  return (
    <View aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
      className={`h-[32px] w-[32px] shrink-0 items-center justify-center rounded-[10px] ${surface}`}>
      <Ionicons name={icon} size={17} color={color} accessible={false} />
    </View>
  );
}
