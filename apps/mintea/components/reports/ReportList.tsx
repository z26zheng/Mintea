import { useState, type ReactNode } from 'react';
import { Text, View } from 'react-native';
import { Button, Field } from '../ui';

const PAGE_SIZE = 8;

/** Keep the actions below a long list reachable on phones. */
export function ReportList<T extends { id: string; name: string }>({ items, children, noun = 'report', controlsClassName = '' }: {
  items: T[];
  children: (item: T) => ReactNode;
  noun?: 'report' | 'group';
  controlsClassName?: string;
}) {
  const [search, setSearch] = useState('');
  const [limit, setLimit] = useState(PAGE_SIZE);
  const searchable = items.length > PAGE_SIZE;
  const query = searchable ? search.trim().toLocaleLowerCase() : '';
  const matches = query ? items.filter((item) => item.name.toLocaleLowerCase().includes(query)) : items;
  return (
    <>
      {searchable ? (
        <View className={`gap-2 ${controlsClassName}`}>
          <Field label={`Find a ${noun}`} value={search} placeholder={noun === 'report' ? 'Report name' : 'Group name'} autoCorrect={false}
            onChangeText={(text) => { setSearch(text); setLimit(PAGE_SIZE); }} />
          <Text accessibilityLiveRegion="polite" className="text-xs text-ink-600 dark:text-ink-300">
            {!matches.length ? `No matching ${noun}s` : `Showing ${Math.min(limit, matches.length)} of ${matches.length}`}
          </Text>
        </View>
      ) : null}
      {matches.slice(0, limit).map(children)}
      {limit < matches.length ? (
        <Button label={`Show more ${noun}s`} variant="ghost" onPress={() => setLimit((count) => count + PAGE_SIZE)} />
      ) : limit > PAGE_SIZE && matches.length > PAGE_SIZE ? (
        <Button label={`Show fewer ${noun}s`} variant="ghost" onPress={() => setLimit(PAGE_SIZE)} />
      ) : null}
    </>
  );
}
