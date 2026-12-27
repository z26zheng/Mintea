import { useRef, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { searchAddresses, type AddressMatch } from '@mintea/core';

import { useClient } from '../lib/auth';
import { useTheme } from '../lib/theme';
import { Button, Field } from './ui';

export function AddressSearch({ onSelect, onClose }: {
  onSelect: (match: AddressMatch) => void;
  onClose: () => void;
}) {
  const client = useClient();
  const { colors } = useTheme();
  const run = useRef(0);
  const [input, setInput] = useState('');
  const [matches, setMatches] = useState<AddressMatch[] | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function search() {
    const query = input.trim();
    if (query.length < 4 || pending) return;
    const revision = ++run.current;
    setPending(true);
    setMatches(null);
    setError(null);
    try {
      const results = await searchAddresses(client, query);
      if (revision === run.current) setMatches(results);
    } catch {
      if (revision === run.current) setError('Address lookup is unavailable. You can continue with manual entry.');
    } finally {
      if (revision === run.current) setPending(false);
    }
  }

  return (
    <View className="gap-3 rounded-xl border border-ink-200 bg-ink-50 p-3 dark:border-ink-800 dark:bg-ink-950">
      <Text className="text-sm leading-5 text-ink-700 dark:text-ink-300">
        An address search can send the text to Photon by Komoot or the U.S. Census Geocoder. If Photon finds no match, the same search can go to Census.
      </Text>
      <Field autoFocus label="Address search" value={input} maxLength={200} placeholder="Street, city, state"
        autoCorrect={false} onChangeText={(value) => {
          run.current += 1;
          setInput(value);
          setPending(false);
          setMatches(null);
          setError(null);
        }} />
      <Button label="Send search to address providers" variant="secondary" onPress={() => void search()}
        disabled={input.trim().length < 4} loading={pending} />
      {error ? <Text accessibilityRole="alert" accessibilityLiveRegion="polite" className="text-sm text-red-700 dark:text-red-300">{error}</Text> : null}
      {matches?.length === 0 ? (
        <Text accessibilityLiveRegion="polite" className="text-sm text-ink-600 dark:text-ink-400">No matches found. Try including the city or enter the address manually.</Text>
      ) : null}
      {matches?.map((match) => (
        <Pressable key={match.formatted} accessibilityRole="button" onPress={() => onSelect(match)}
          className="min-h-11 flex-row items-center gap-2 rounded-xl bg-white px-3 py-2 focus-visible:ring-2 focus-visible:ring-mint-500 dark:bg-ink-900">
          <Ionicons aria-hidden accessible={false} name="location-outline" size={18} color={colors.accent} />
          <Text className="min-w-0 flex-1 text-sm font-medium text-ink-900 dark:text-ink-50">{match.formatted}</Text>
        </Pressable>
      ))}
      <Button label="Close address lookup" variant="ghost" onPress={onClose} />
    </View>
  );
}
