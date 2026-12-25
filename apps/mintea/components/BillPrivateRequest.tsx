import { useEffect, useRef, useState } from 'react';
import { Platform, Pressable, Text, View } from 'react-native';
import { assistedBillEvidenceGuide, assistedBillRequest, assistedBillRequestFile, type AssistedBillKind } from '@mintea/core';

import { copyBillRequest } from '../lib/copyBillRequest';
import { saveTextFile } from '../lib/saveFile';
import { Button, ErrorNotice } from './ui';

const detail = 'text-sm leading-5 text-ink-600 dark:text-ink-300';

export function BillPrivateRequest({ kind, fullWidth = false }: { kind: AssistedBillKind; fullWidth?: boolean }) {
  const [open, setOpen] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const active = useRef(false);
  const writing = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);

  async function exportRequest(action: 'copy' | 'save') {
    if (writing.current) return;
    writing.current = true;
    setSaving(true);
    setError('');
    setFeedback('');
    try {
      if (action === 'copy') {
        await copyBillRequest(assistedBillRequest(kind));
        if (active.current) setFeedback('Request copied.');
      } else {
        const filename = kind === 'cancel' ? 'mintea-cancellation-request.txt' : 'mintea-lower-price-request.txt';
        const started = await saveTextFile(filename, assistedBillRequestFile(kind), 'text/plain', () => active.current);
        if (active.current && started) setFeedback(Platform.OS === 'web' ? 'Download started.' : 'Choose a private destination in your device’s share sheet.');
      }
    } catch {
      if (active.current) setError(action === 'copy' ? 'Clipboard unavailable. Select the request text to copy it.' : 'Could not prepare the file. You can still copy the request.');
    } finally {
      writing.current = false;
      if (active.current) setSaving(false);
    }
  }

  return (
    <View className={`gap-2 ${fullWidth ? 'w-full' : 'items-start'}`}>
      <Pressable accessibilityRole="button" aria-expanded={open} accessibilityState={{ expanded: open, disabled: saving }}
        disabled={saving} onPress={() => { setOpen(!open); setFeedback(''); setError(''); }}
        className="min-h-11 justify-center rounded-xl border border-ink-200 px-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500 dark:border-ink-800">
        <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">
          {open ? 'Hide request template' : kind === 'cancel' ? 'Cancellation request template' : 'Lower-price request template'}
        </Text>
      </Pressable>
      {open ? (
        <View className="w-full gap-3 rounded-xl border border-ink-200 p-3 dark:border-ink-800">
          <Text selectable className={detail}>{assistedBillRequest(kind)}</Text>
          <Text className={detail}>{assistedBillEvidenceGuide(kind)}</Text>
          <Text className={detail}>Use the provider’s official support channel. Your clipboard and downloaded or shared files may be accessible on this device.</Text>
          <View className="flex-row flex-wrap gap-2">
            <Button label="Copy request" variant="secondary" disabled={saving} onPress={() => void exportRequest('copy')} />
            <Button label="Save request file" variant="secondary" disabled={saving} onPress={() => void exportRequest('save')} />
          </View>
          {feedback ? <Text accessibilityLiveRegion="polite" aria-live="polite" className={detail}>{feedback}</Text> : null}
          {error ? <ErrorNotice message={error} /> : null}
        </View>
      ) : null}
    </View>
  );
}
