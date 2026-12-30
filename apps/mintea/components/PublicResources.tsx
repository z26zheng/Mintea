import { Link, type Href } from 'expo-router';
import { useState } from 'react';
import { Linking, Platform, Pressable, Text, View } from 'react-native';

import { getPublicSupportContact, publicContactCopy, publicContactSafety, publicContactVerification, publicProviderNotice, type PublicResourceKind } from '../lib/publicResources';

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
      <View className="w-full max-w-[1136px] flex-row flex-wrap items-center justify-between gap-[8px] self-center px-[16px] py-[12px] sm:px-8">
        <MinteaLockup compact />
        <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onClose}
          className={`min-h-[44px] min-w-[44px] ios:min-h-[44px] android:min-h-[48px] ios:min-w-[44px] android:min-w-[48px] items-center justify-center rounded-full bg-ink-100 hover:bg-ink-200 dark:bg-ink-800 dark:hover:bg-ink-700 ${publicFocus}`}>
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
        className={`min-h-11 ios:min-h-[44px] android:min-h-[48px] max-w-full flex-row items-center gap-2 self-start px-3 py-2.5 ${publicFocus} ${primary
          ? 'rounded-full bg-mint-800 hover:bg-mint-900 dark:bg-mint-300 dark:hover:bg-mint-200'
          : 'rounded-lg hover:bg-ink-100 dark:hover:bg-ink-800'}`}>
        <Text className={`min-w-0 shrink text-base font-semibold web:[overflow-wrap:anywhere] ${primary ? 'text-white dark:text-ink-950' : publicAccent}`}>{label}</Text>
        <DecorativeIcon name="arrow-forward" color={primary ? (isDark ? colors.background : colors.surface) : colors.accent} size={17} />
      </Pressable>
    </Link>
  );
}

export function PublicSupportContact({ kind }: { kind: PublicResourceKind }) {
  const [mailUnavailable, setMailUnavailable] = useState(false);
  const contact = getPublicSupportContact();
  if (!contact) return null;
  const { heading, description } = publicContactCopy[kind];

  return (
    <View className="gap-2">
      <Text accessibilityRole="header" aria-level={2} className="text-xl font-semibold tracking-tight text-ink-950 dark:text-ink-50">
        {heading}
      </Text>
      <Text selectable className={`text-base leading-6 ${publicMuted}`}>Published by {contact.publisher}</Text>
      <Text className={`text-base leading-6 ${publicMuted}`}>{description}</Text>
      <Text selectable className={`text-sm leading-5 ${publicMuted}`}>{publicProviderNotice}</Text>
      {Platform.OS === 'web' ? (
        <PublicResourceLink href={contact.href} label={contact.email} />
      ) : (
        <>
          <Text selectable className={`text-base leading-6 ${publicAccent}`}>{contact.email}</Text>
          <Pressable accessibilityRole="link"
            onPress={() => {
              setMailUnavailable(false);
              void Linking.openURL(contact.href).catch(() => setMailUnavailable(true));
            }}
            className="min-h-11 ios:min-h-[44px] android:min-h-[48px] justify-center self-start rounded-lg px-1">
            <Text className={`text-base font-semibold ${publicAccent}`}>Open email app</Text>
          </Pressable>
          {mailUnavailable ? <Text accessibilityRole="alert" className={`text-base leading-6 ${publicMuted}`}>
            Copy the address into your email app.
          </Text> : null}
        </>
      )}
      <Text className={`text-sm leading-5 ${publicMuted}`}>{publicContactSafety}</Text>
      {kind !== 'terms' ? <Text className={`text-sm leading-5 ${publicMuted}`}>{publicContactVerification}</Text> : null}
    </View>
  );
}
