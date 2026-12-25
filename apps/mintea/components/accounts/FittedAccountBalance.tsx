import { useState } from 'react';
import { Platform, Text, View, useWindowDimensions } from 'react-native';
import { formatMoney } from '@mintea/core';

import { Money } from '../ui';

export function FittedAccountBalance({ cents, currency, size = 'hero', className = '' }: {
  cents: number | null;
  currency: string;
  size?: 'hero' | 'detail';
  className?: string;
}) {
  const { width, height, fontScale } = useWindowDimensions();
  const [contentWidth, setContentWidth] = useState(0);
  const [webScale, setWebScale] = useState(1);
  const web = Platform.OS === 'web';
  if (cents === null || !Number.isSafeInteger(cents)) return <Money cents={null} currency={currency} className={className} />;

  const amount = formatMoney(cents, { currency });
  const scale = Math.max(1, fontScale, webScale);
  const available = (contentWidth || Math.max(0, width - 64)) / scale;
  // A wide but short screen can fit the whole value horizontally while its
  // bottom edge is covered by the tab bar. Keep the text in scalable units.
  const short = width > height && height / scale < 240;
  const estimatedGlyphWidths = amount.length * 0.64;
  // Keep a readable size at high zoom. Longer values can use multiple lines
  // without breaking the sign, digits of a group, or fractional part.
  const type = size === 'detail' ? (width >= 640 && available >= 20 * estimatedGlyphWidths ? 'text-xl' : 'text-base')
    : !short && available >= 36 * estimatedGlyphWidths ? 'text-4xl'
      : !short && available >= 30 * estimatedGlyphWidths ? 'text-3xl'
        : available >= 24 * estimatedGlyphWidths ? 'text-2xl' : 'text-xl';
  const visibleAmount = web ? amount.split(',').flatMap((part, index) => index ? [',', <wbr key={index} />, part] : [part])
    : amount.replaceAll(',', ',\u200B');

  return (
    <View onLayout={({ nativeEvent }) => setContentWidth(nativeEvent.layout.width)} className={`min-w-0 w-full ${className}`}>
      {web ? <View aria-hidden pointerEvents="none" className="absolute h-px w-4 opacity-0"
        onLayout={({ nativeEvent }) => setWebScale(nativeEvent.layout.width / 16)} /> : null}
      <Text accessibilityLabel={amount}
        className={`max-w-full font-semibold tabular-nums text-ink-900 dark:text-ink-50 web:![overflow-wrap:normal] ${type} ${size === 'hero' ? 'tracking-[-1.3px]' : ''}`}>
        {visibleAmount}
      </Text>
    </View>
  );
}
