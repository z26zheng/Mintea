import { lazy, Suspense } from 'react';
import { Text } from 'react-native';
import type { GuideKind } from '../lib/guideTopics';

// Help and Privacy share this async entry so their guide content stays out of the common bundle.
const Guide = lazy(() => import('./Guide').then(({ Guide }) => ({ default: Guide })));

export function PublicGuide({ kind }: { kind: GuideKind }) {
  const label = kind === 'help' ? 'Loading Help…' : 'Loading Privacy policy…';
  return (
    <Suspense fallback={<Text role="status" className="py-16 text-center text-sm text-ink-600 dark:text-ink-300">{label}</Text>}>
      <Guide kind={kind} />
    </Suspense>
  );
}
