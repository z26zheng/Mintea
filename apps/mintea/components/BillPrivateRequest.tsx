import { useLayoutEffect, useRef, useState } from 'react';
import { AppState, Platform, Pressable, Text, View } from 'react-native';
import { useNavigation } from 'expo-router';
import { assistedBillEvidenceGuide, assistedBillRequest, assistedBillRequestFile, type AssistedBillKind } from '@mintea/core';

import { useAuth } from '../lib/auth';
import { copyBillRequest } from '../lib/copyBillRequest';
import { watchBrowserFileHandoff } from '../lib/fileHandoff';
import { saveTextFile } from '../lib/saveFile';
import { isSupabaseConfigured } from '../lib/supabase';
import { BillFollowUpCalendar } from './BillFollowUpCalendar';
import { Button, ErrorNotice } from './ui';

const detail = 'text-sm leading-5 text-ink-600 dark:text-ink-300';

type RequestProps = { kind: AssistedBillKind; fullWidth?: boolean };

export function BillPrivateRequest(props: RequestProps) {
  return isSupabaseConfigured ? <SessionBillPrivateRequest {...props} /> : <BillPrivateRequestTemplate {...props} />;
}

function SessionBillPrivateRequest(props: RequestProps) {
  const { session, sessionScope, isCurrentSession } = useAuth();
  return <BillPrivateRequestTemplate {...props} viewer={session?.user.id} sessionScope={sessionScope}
    isCurrentSession={session ? isCurrentSession : undefined} />;
}

function BillPrivateRequestTemplate({ kind, fullWidth = false, viewer, sessionScope, isCurrentSession }:
  RequestProps & { viewer?: string | undefined; sessionScope?: object; isCurrentSession?: () => boolean }) {
  const navigation = useNavigation();
  const [open, setOpen] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const active = useRef(false);
  const writing = useRef(false);
  const scope = useRef(sessionScope);
  const pendingFile = useRef<AbortController>(null);
  useLayoutEffect(() => {
    active.current = true;
    scope.current = sessionScope;
    const stop = navigation.addListener('blur', () => pendingFile.current?.abort());
    const appState = Platform.OS === 'web' ? null : AppState.addEventListener('change', (state) => {
      if (state !== 'active') pendingFile.current?.abort();
    });
    return () => {
      active.current = false;
      pendingFile.current?.abort();
      stop();
      appState?.remove();
    };
  }, [navigation, sessionScope]);

  async function exportRequest(action: 'copy' | 'save') {
    const file = action === 'save' ? new AbortController() : null;
    const canContinue = () => active.current && (!file || (!file.signal.aborted && navigation.isFocused() &&
      scope.current === sessionScope && (isCurrentSession?.() ?? true) &&
      (Platform.OS !== 'web' || (typeof document !== 'undefined' && document.visibilityState === 'visible'))));
    if (writing.current || !canContinue()) return;
    writing.current = true;
    pendingFile.current = file;
    setSaving(true);
    setError('');
    setFeedback('');
    const stopWatchingBrowser = file && Platform.OS === 'web' ? watchBrowserFileHandoff(file) : undefined;
    try {
      if (!file) {
        await copyBillRequest(assistedBillRequest(kind));
        if (active.current) setFeedback('Request copied.');
      } else {
        const filename = kind === 'cancel' ? 'mintea-cancellation-request.txt' : 'mintea-lower-price-request.txt';
        const started = await saveTextFile(filename, assistedBillRequestFile(kind), 'text/plain', canContinue, undefined, {
          signal: file.signal, timeoutMs: 15_000, onHandoff() {
            stopWatchingBrowser?.();
            if (pendingFile.current === file) pendingFile.current = null;
          },
        });
        if (canContinue() && started) setFeedback(Platform.OS === 'web' ? 'Download started.' : 'Choose a private destination in your device’s share sheet.');
      }
    } catch {
      if (canContinue()) setError(action === 'copy' ? 'Clipboard unavailable. Select the request text to copy it.' : 'Could not prepare the file. You can still copy the request.');
    } finally {
      stopWatchingBrowser?.();
      pendingFile.current = null;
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
          {kind === 'cancel'
            ? open ? 'Hide cancellation template' : 'Cancellation request template'
            : open ? 'Hide lower-price template' : 'Lower-price request template'}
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
      <BillFollowUpCalendar key={kind} viewer={viewer ?? null} sessionScope={sessionScope} isCurrentSession={isCurrentSession} />
    </View>
  );
}
