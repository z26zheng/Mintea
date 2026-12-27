import { Text } from 'react-native';
import { formatTransactionAmount } from './transactionPresentation';

export function TransactionAmount({ cents, currency, size = 'base', accent = true, onGreen = false, alignRight = false }: {
  cents: number | bigint;
  currency: string;
  size?: 'sm' | 'base' | 'lg' | 'hero';
  accent?: boolean;
  onGreen?: boolean;
  alignRight?: boolean;
}) {
  const formatted = formatTransactionAmount(cents, currency);
  const sizes = { sm: 'text-sm', base: 'text-base', lg: 'text-xl', hero: 'text-[32px] leading-[38px] sm:text-[40px] sm:leading-[46px]' };
  const tone = onGreen ? 'text-white' : accent && cents > 0 ? 'text-mint-800 dark:text-mint-300' : 'text-ink-900 dark:text-ink-50';
  return <Text accessibilityLabel={formatted}
    className={`min-w-0 max-w-full font-semibold tabular-nums web:[overflow-wrap:anywhere] ${sizes[size]} ${tone} ${alignRight ? 'text-right' : ''}`}>
    {formatted}
  </Text>;
}
