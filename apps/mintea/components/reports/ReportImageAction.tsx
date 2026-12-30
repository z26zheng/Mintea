import { useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Platform, Text, View } from 'react-native';
import { onlineManager, useQueryClient, type QueryKey } from '@tanstack/react-query';
import { formatMoney, type DateRange, type PeriodSummary } from '@mintea/core';
import { SvgXml, type Svg } from 'react-native-svg';

import { useAuth } from '../../lib/auth';
import { saveReportImage } from '../../lib/saveReportImage';
import { LedgerActionDialog } from '../LedgerActionDialog';
import { usePickerReturnFocus } from '../PickerModal';
import { Switch } from '../Switch';
import { Button, ErrorNotice, IconButton } from '../ui';
import {
  buildReportImage, describeReportImage, renderReportImage,
  reportImageHeight, reportImageStatus, reportImageWidth,
} from './reportImage';
import { focusReportControl } from './reportFocus';

const web = Platform.OS === 'web';
const formatAmount = (cents: number, currency: string) => formatMoney(cents, { currency });

export function ReportImageAction({ range, currency, filtered, summary, hasIncome, hasSpending, sources, compact }: {
  range: DateRange;
  currency: string;
  filtered: boolean;
  summary: PeriodSummary;
  hasIncome: boolean;
  hasSpending: boolean;
  compact: boolean;
  sources: readonly { queryKey: QueryKey; data: unknown }[];
}) {
  const { isCurrentSession } = useAuth();
  const client = useQueryClient();
  const subscribe = useCallback((render: () => void) => client.getQueryCache().subscribe(render), [client]);
  const readStatus = () => onlineManager.isOnline() && isCurrentSession()
    ? reportImageStatus(sources.map(({ queryKey, data }) => ({ state: client.getQueryState(queryKey), reviewed: data })))
    : 'unavailable';
  const status = useSyncExternalStore(subscribe, readStatus, () => 'unavailable');
  const isCurrent = () => readStatus() === 'current';
  const current = status === 'current';

  const [open, setOpen] = useState(false);
  const [includeAmounts, setIncludeAmounts] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const trigger = useRef<View>(null);
  const title = useRef<Text>(null);
  const preview = useRef<Svg>(null);
  const pending = useRef<AbortController | null>(null);
  const model = buildReportImage({ range, currency, filtered, summary, hasIncome, hasSpending }, current && includeAmounts, formatAmount);
  const visible = status !== 'unavailable' && open && model !== null;
  const restoreFocus = usePickerReturnFocus(visible, trigger);

  useLayoutEffect(() => {
    if (status === 'unavailable') setOpen(false);
    if (status !== 'current') return;
    // A hidden screen can keep its state while React detaches its effects.
    // Reset the disclosure and release the save lock even when the same
    // report is still current on return.
    return () => {
      pending.current?.abort();
      pending.current = null;
      setIncludeAmounts(false);
      setSaving(false);
      setError(null);
    };
  }, [status]);

  function close() {
    pending.current?.abort();
    pending.current = null;
    setOpen(false);
    if (!web) focusReportControl(trigger);
  }

  async function save(xml: string) {
    if (!xml || pending.current || !preview.current || !isCurrent()) return;
    const request = new AbortController();
    pending.current = request;
    setSaving(true);
    setError(null);
    try {
      await saveReportImage(xml, preview.current, () => !request.signal.aborted && isCurrent());
    } catch {
      if (!request.signal.aborted && isCurrent()) setError('Couldn’t prepare the image. Try again.');
    } finally {
      if (pending.current === request) {
        pending.current = null;
        if (!request.signal.aborted) setSaving(false);
      }
    }
  }

  if (!model) return null;
  const xml = visible && current ? renderReportImage(model) : '';
  const locked = !current || saving;
  const disclosure = !current ? 'Sharing is paused while Mintea checks your access.' : includeAmounts
    ? 'Anyone with this image can see all three totals.'
    : 'Shows dates, currency, activity and cash flow direction.';
  function showPreview() {
    if (!isCurrent()) return;
    setIncludeAmounts(false);
    setSaving(false);
    setError(null);
    setOpen(true);
  }

  return (
    <>
      {compact ? (
        <IconButton ref={trigger} name="image-outline" label="Share report image" disabled={!current}
          className={web ? undefined : 'min-h-12 min-w-12'} onPress={showPreview} />
      ) : <Button ref={trigger} label="Share image" variant="secondary" disabled={!current} onPress={showPreview} />}
      <LedgerActionDialog title="Share report image" titleRef={title} visible={visible} concealBackground
        onShow={() => focusReportControl(title)} onClose={close} onDismiss={restoreFocus}>
        {visible ? (
          <View className="gap-4 web:!gap-[16px]">
            {current ? (
              <View accessible accessibilityRole="image" accessibilityLabel={describeReportImage(model)}
                className="overflow-hidden rounded-xl" style={{ aspectRatio: reportImageWidth / reportImageHeight }}>
                <SvgXml xml={xml} override={{ ref: preview, width: '100%', height: '100%', accessible: false, 'aria-hidden': true }} />
              </View>
            ) : (
              <View className="items-center justify-center rounded-xl bg-ink-100 dark:bg-ink-800"
                style={{ aspectRatio: reportImageWidth / reportImageHeight }}>
                <Text accessibilityLiveRegion="polite" className="text-ink-700 dark:text-ink-200">Checking report access…</Text>
              </View>
            )}
            <View className="flex-row items-center gap-3 web:!gap-[12px]">
              <View className="min-w-0 flex-1 gap-1">
                <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">Include exact amounts</Text>
                <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">{disclosure}</Text>
              </View>
              <Switch accessibilityLabel="Include exact amounts" accessibilityHint={disclosure}
                value={current && includeAmounts} disabled={!web && locked} aria-disabled={locked}
                onValueChange={(value) => { if (!pending.current && isCurrent()) setIncludeAmounts(value); }} />
            </View>
            {error ? <ErrorNotice message={error} /> : null}
            <Button label={web ? 'Download PNG' : 'Share PNG'} className="web:!px-[10px]" compact={web} disabled={!current}
              loading={saving} onPress={() => { void save(xml); }} />
          </View>
        ) : null}
      </LedgerActionDialog>
    </>
  );
}
