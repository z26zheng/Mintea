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
  reportImageHeight, reportImageSourceIsCurrent, reportImageWidth,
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
  const isCurrent = () => onlineManager.isOnline() && isCurrentSession() &&
    sources.every(({ queryKey, data }) => reportImageSourceIsCurrent(client.getQueryState(queryKey), data));
  const current = useSyncExternalStore(subscribe, isCurrent, () => false);

  const [open, setOpen] = useState(false);
  const [includeAmounts, setIncludeAmounts] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const trigger = useRef<View>(null);
  const title = useRef<Text>(null);
  const preview = useRef<Svg>(null);
  const pending = useRef<AbortController | null>(null);
  const model = buildReportImage({ range, currency, filtered, summary, hasIncome, hasSpending }, includeAmounts, formatAmount);
  const visible = current && open && model !== null;
  const restoreFocus = usePickerReturnFocus(visible, trigger);

  useLayoutEffect(() => () => pending.current?.abort(), []);
  useLayoutEffect(() => {
    if (!current) {
      pending.current?.abort();
      pending.current = null;
      setOpen(false);
    }
  }, [current]);

  function close() {
    pending.current?.abort();
    pending.current = null;
    setOpen(false);
    if (!web) focusReportControl(trigger);
  }

  async function save(xml: string) {
    if (pending.current || !preview.current || !isCurrent()) return;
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
  const xml = visible ? renderReportImage(model) : '';
  const disclosure = includeAmounts
    ? 'Anyone with the image can see these amounts.'
    : 'The image shows dates, currency, cash flow direction and whether you had income or spending.';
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
      <LedgerActionDialog title="Share report image" titleRef={title} visible={visible}
        onShow={() => focusReportControl(title)} onClose={close} onDismiss={restoreFocus}>
        {visible ? (
          <View className="gap-4">
            <View accessible accessibilityRole="image" accessibilityLabel={describeReportImage(model)}
              className="overflow-hidden rounded-xl" style={{ aspectRatio: reportImageWidth / reportImageHeight }}>
              <SvgXml xml={xml} override={{ ref: preview, width: '100%', height: '100%', accessible: false }} />
            </View>
            <View className="flex-row items-center gap-3">
              <View className="min-w-0 flex-1 gap-1">
                <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">Include exact amounts</Text>
                <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">{disclosure}</Text>
              </View>
              <Switch accessibilityLabel="Include exact amounts" accessibilityHint={disclosure}
                value={includeAmounts} disabled={saving} onValueChange={setIncludeAmounts} />
            </View>
            {error ? <ErrorNotice message={error} /> : null}
            <Button label={web ? 'Download PNG' : 'Share PNG'} loading={saving} onPress={() => { void save(xml); }} />
          </View>
        ) : null}
      </LedgerActionDialog>
    </>
  );
}
