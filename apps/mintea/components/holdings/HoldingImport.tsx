import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { AccessibilityInfo, KeyboardAvoidingView, Platform, Pressable, ScrollView, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { randomUUID } from 'expo-crypto';
import { formatHoldingMicros, formatHoldingMoney, holdingValueCents, parseDelimitedCsvFile, type AccountRow, type CsvAmountFormat, type MinteaClient } from '@mintea/core';
import { reviewInvestmentHoldingImport } from '@mintea/core/db/holdings';
import {
  detectHoldingImportColumns, HOLDING_IMPORT_FIELDS, HOLDING_IMPORT_TEMPLATE, MAX_HOLDING_IMPORT_COLUMNS,
  MAX_HOLDING_IMPORT_ROWS, prepareHoldingImport, type HoldingImportField, type HoldingImportMapping,
  type HoldingImportReview, type HoldingImportRow, type HoldingImportStatus,
} from '@mintea/core/domain/holdings';

import { CsvNumberFormat } from '../CsvNumberFormat';
import { SceneModal } from '../SceneModal';
import { movePickerRadioFocus } from '../../lib/choiceKeyboard';
import { pickCsvFile } from '../../lib/pickCsvFile';
import { saveTextFile } from '../../lib/saveFile';
import { useTheme } from '../../lib/theme';
import { useInlineFocus } from '../../lib/useInlineFocus';
import { DialogFocusReturn } from '../DialogFocusReturn';
import { Button, Card, ErrorNotice, ModalHeader } from '../ui';

type Source = ReturnType<typeof parseDelimitedCsvFile> & { name: string };
type Reviewed = { accountId: string; currency: string; result: HoldingImportReview; requestId: string };
type Action = 'file' | 'template' | 'preview' | 'confirm';
type Chooser = 'account' | HoldingImportField;
const body = 'text-sm leading-5 text-ink-600 dark:text-ink-300';
const label = 'text-sm font-semibold text-ink-900 dark:text-ink-50';
const heading = 'text-lg font-semibold tracking-tight text-ink-900 dark:text-ink-50';
const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-500';
const statusLabels: Record<HoldingImportStatus, string> = {
  ready: 'Ready to add', existing: 'Already entered', account_match: 'Possible match in this account',
  file_match: 'Conflicting holdings in the file', repeated: 'Repeated row in the file',
};

function Mapping({ source, mapping, open, disabled, openerRef, onToggle, onChange }: {
  source: Source;
  mapping: HoldingImportMapping;
  open: HoldingImportField | null;
  disabled: boolean;
  openerRef: (field: HoldingImportField) => (node: View | null) => void;
  onToggle: (field: HoldingImportField) => void;
  onChange: (next: HoldingImportMapping) => void;
}) {
  const { colors } = useTheme();
  const web = Platform.OS === 'web';
  const [focused, setFocused] = useState<number | null>();
  const header = source.grid[0] ?? [];
  const sample = source.grid[1] ?? [];
  const column = (index: number) => header[index]?.trim() ? `${index + 1}. ${header[index]!.trim()}` : `Column ${index + 1}`;
  const usedColumns = new Set(Object.entries(mapping).filter(([key]) => key !== open).map(([, index]) => index));
  const available: (number | null)[] = header.map((_, index) => index).filter((index) => !usedColumns.has(index));
  available.push(null);
  const selected = open === null ? null : mapping[open] ?? null;
  const initialTabStop = available.includes(selected) ? selected : available[0];
  const tabStop = focused !== undefined && available.includes(focused) ? focused : initialTabStop;

  function choose(key: HoldingImportField, index?: number) {
    const next = { ...mapping };
    if (index === undefined) delete next[key];
    else next[key] = index;
    onChange(next);
  }
  return (
    <View className="gap-2">
      {HOLDING_IMPORT_FIELDS.map((field) => (
        <View key={field.key} className="rounded-xl border border-ink-200 dark:border-ink-700">
          <Pressable ref={openerRef(field.key)} accessibilityRole="button" accessibilityState={{ expanded: open === field.key, disabled }}
            aria-expanded={open === field.key} disabled={disabled}
            onPress={() => {
              setFocused(undefined);
              onToggle(field.key);
            }}
            className={`min-h-12 flex-row flex-wrap items-center justify-between gap-2 rounded-xl px-3 py-2 ${focus} hover:bg-ink-50 dark:hover:bg-ink-800`}>
            <Text className={label}>{field.label}{field.required ? '' : ' (optional)'}</Text>
            <View className="min-w-[110px] flex-row items-center justify-end gap-2">
              <Text className={`min-w-0 shrink text-right ${body}`}>
                {mapping[field.key] === undefined ? field.required ? 'Choose column' : field.key === 'currency' ? 'Use account currency' : 'Unmapped' : column(mapping[field.key]!)}
              </Text>
              <Ionicons accessible={false} aria-hidden name={open === field.key ? 'chevron-up' : 'chevron-down'} size={15} color={colors.textMuted} />
            </View>
          </Pressable>
          {open === field.key ? (
            <View accessibilityRole="radiogroup" accessibilityLabel={`${field.label} column`} className="gap-1 border-t border-ink-200 p-2 dark:border-ink-700"
              {...(web ? { onKeyDown: movePickerRadioFocus } : {})}>
              {header.map((_, index) => {
                const used = usedColumns.has(index);
                return (
                  <Pressable key={index} accessibilityRole="radio" accessibilityState={{ checked: mapping[field.key] === index, disabled: used || disabled }}
                    aria-checked={mapping[field.key] === index}
                    {...(web ? { tabIndex: !disabled && index === tabStop ? 0 : -1, onFocus: () => setFocused(index) } : {})}
                    disabled={used || disabled} onPress={() => choose(field.key, index)}
                    className={`min-h-11 justify-center gap-0.5 rounded-lg px-3 py-2 ${focus} ${used ? 'opacity-50' : 'hover:bg-ink-50 dark:hover:bg-ink-800'}`}>
                    <Text className={label}>{column(index)}</Text>
                    {sample[index]?.trim() ? <Text numberOfLines={1} className={body}>{sample[index]}</Text> : null}
                  </Pressable>
                );
              })}
              <Pressable accessibilityRole="radio" accessibilityState={{ checked: mapping[field.key] === undefined, disabled }}
                aria-checked={mapping[field.key] === undefined}
                {...(web ? { tabIndex: !disabled && tabStop === null ? 0 : -1, onFocus: () => setFocused(null) } : {})}
                disabled={disabled} onPress={() => choose(field.key)}
                className={`min-h-11 justify-center rounded-lg px-3 ${focus} hover:bg-ink-50 dark:hover:bg-ink-800`}>
                <Text className={body}>Leave unmapped</Text>
              </Pressable>
            </View>
          ) : null}
        </View>
      ))}
    </View>
  );
}

function PreviewRow({ row, status }: { row: HoldingImportRow; status: HoldingImportStatus }) {
  return (
    <View className="gap-1 border-t border-ink-100 py-3 dark:border-ink-800">
      <View className="flex-row flex-wrap items-start justify-between gap-x-4 gap-y-1">
        <Text className={`min-w-[130px] flex-1 ${label}`}>{row.name}{row.ticker ? ` (${row.ticker})` : ''}</Text>
        <Text className={`rounded-lg px-2 py-1 text-xs font-medium ${status === 'ready'
          ? 'bg-mint-50 text-mint-800 dark:bg-mint-950 dark:text-mint-200' : 'bg-ink-100 text-ink-700 dark:bg-ink-800 dark:text-ink-200'}`}>
          {statusLabels[status]}
        </Text>
      </View>
      <Text className={body}>Line {row.line} · {row.asset_class} · {formatHoldingMicros(row.quantity_micros)} units</Text>
      <Text className={body}>{row.currency} {formatHoldingMicros(row.unit_price_micros)} per unit as of {row.price_as_of}</Text>
      <Text className={body}>Estimated value {formatHoldingMoney(holdingValueCents(row.quantity_micros, row.unit_price_micros), row.currency)} · {row.cost_basis_cents === null
        ? 'No cost basis entered' : `Total cost basis ${formatHoldingMoney(row.cost_basis_cents, row.currency)}`}</Text>
    </View>
  );
}

export function HoldingImport({ client, accounts, initialAccount, today, visible, close, opener, section, onImported }: {
  client: MinteaClient;
  accounts: readonly AccountRow[];
  initialAccount: string;
  today: string;
  visible: boolean;
  close: () => void;
  opener: RefObject<View | null>;
  section: RefObject<Text | null>;
  onImported: (count: number, currency: string) => void;
}) {
  const [accountId, setAccountId] = useState<string | null>(initialAccount);
  const [focusedAccount, setFocusedAccount] = useState<string>();
  const [chooser, setChooser] = useState<Chooser | null>(null);
  const [discardAsked, setDiscardAsked] = useState(false);
  const [source, setSource] = useState<Source | null>(null);
  const [mapping, setMapping] = useState<HoldingImportMapping>({});
  const [numberFormat, setNumberFormat] = useState<CsvAmountFormat>();
  const [review, setReview] = useState<Reviewed | null>(null);
  const [completed, setCompleted] = useState<number | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<Action | null>(null);
  const [limit, setLimit] = useState(12);
  const action = useRef<Action | null>(null);
  const scroll = useRef<ScrollView>(null);
  const stageHeading = useRef<Text>(null);
  const navigation = useInlineFocus<Chooser | 'keep'>();
  const current = accounts.find(({ id }) => id === accountId);
  const accountTabStop = accounts.some(({ id }) => id === focusedAccount) ? focusedAccount : current?.id ?? accounts[0]?.id;
  const currency = current?.currency;
  const prepared = useMemo(() => source && currency ? prepareHoldingImport(source, mapping, currency, today, numberFormat) : null,
    [currency, mapping, source, today, numberFormat]);
  const mappingValid = !!prepared && !prepared.problem && !prepared.issues.length && prepared.rows.length > 0;
  const confirmed = review && current?.id === review.accountId && currency === review.currency && mappingValid &&
    review.result.rows.length === prepared?.rows.length && review.result.rows.every((row, index) => row.line === prepared.rows[index]?.line)
    ? review : null;
  const readyCount = confirmed?.result.rows.filter(({ status }) => status === 'ready').length ?? 0;
  const stage = completed !== null ? 'done' : confirmed ? 'review' : source && current ? 'mapping' : 'account';

  useEffect(() => {
    if (!visible || discardAsked || (source && stage === 'account')) return;
    const frame = requestAnimationFrame(() => {
      const title = stageHeading.current;
      if (!title) return;
      if (Platform.OS === 'web') title.focus();
      else AccessibilityInfo.sendAccessibilityEvent(title, 'focus');
    });
    return () => cancelAnimationFrame(frame);
  }, [discardAsked, source, stage, visible]);

  function clearReview() {
    setReview(null);
    setError(null);
    setNotice(null);
  }

  function dismissChooser() {
    if (!chooser) return;
    navigation.request(chooser);
    setChooser(null);
  }

  function toggleChooser(next: Chooser) {
    if (action.current) return;
    if (chooser === next) dismissChooser();
    else {
      if (next === 'account') setFocusedAccount(undefined);
      setChooser(next);
    }
  }

  function requestClose() {
    if (!visible || action.current) return;
    if (discardAsked) setDiscardAsked(false);
    else if (chooser) dismissChooser();
    else if (source && completed === null) {
      navigation.request('keep');
      setDiscardAsked(true);
    } else close();
  }

  async function run(kind: Action, operation: () => Promise<unknown>) {
    if (!visible || action.current || discardAsked) return;
    action.current = kind;
    setBusy(kind);
    setError(null);
    try { await operation(); }
    catch (caught) { setError(caught instanceof Error ? caught.message : 'Could not complete the import. Try again.'); }
    finally { action.current = null; setBusy(null); }
  }

  async function readFile() {
    const opener = navigation.captureOrigin();
    const file = await pickCsvFile();
    if (!file) return;
    const parsed = parseDelimitedCsvFile(file.text);
    if (parsed.grid.length < 2 || !parsed.grid[0]?.length) throw new Error('Choose a CSV with a header and at least one holding.');
    if (parsed.grid.length > MAX_HOLDING_IMPORT_ROWS + 1 || parsed.grid[0].length > MAX_HOLDING_IMPORT_COLUMNS) {
      throw new Error(`Choose a CSV with up to ${MAX_HOLDING_IMPORT_ROWS} holdings and ${MAX_HOLDING_IMPORT_COLUMNS} columns.`);
    }
    if (source && accounts.length > 1) {
      setAccountId(null);
      navigation.request('account', opener);
    }
    setSource({ ...parsed, name: file.name });
    setNumberFormat(undefined);
    setMapping(detectHoldingImportColumns(parsed.grid[0]));
    setChooser(null);
    clearReview();
  }

  async function submit(approval?: Reviewed) {
    if (!current || !currency || !prepared || !mappingValid) return;
    setChooser(null);
    const result = await reviewInvestmentHoldingImport(client, {
      accountId: current.id, currency, rows: prepared.rows,
      ...(approval ? { approval: { revision: approval.result.revision, requestId: approval.requestId } } : {}),
    });
    if (result.insertedCount > 0) {
      setCompleted(result.insertedCount);
      onImported(result.insertedCount, currency);
    } else {
      setReview({ accountId: current.id, currency, result, requestId: randomUUID() });
      setLimit(12);
      setNotice(result.changed ? 'This account or its holdings changed. Review the updated rows before confirming.' : null);
    }
    scroll.current?.scrollTo({ y: 0, animated: false });
  }

  if (!visible) return null;
  return (
    <SceneModal visible transparent animationType="none" onRequestClose={requestClose}>
      <DialogFocusReturn fallback={opener} section={section} />
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} className="flex-1 justify-end bg-black/45 p-2 sm:justify-center sm:p-5">
        <View accessibilityViewIsModal className="max-h-[94%] w-full max-w-3xl self-center overflow-hidden rounded-[22px] bg-ink-50 dark:bg-ink-950">
          <ModalHeader title={discardAsked ? 'Discard holdings import?' : 'Import holdings'} headingLevel={2}
            onClose={requestClose} closeDisabled={Boolean(busy)} />
          <ScrollView ref={scroll} className="shrink" contentContainerClassName="gap-4 p-4 sm:p-6" keyboardShouldPersistTaps="handled">
            {discardAsked ? (
              <Card className="gap-3 p-4 sm:p-5">
                <Text className={body}>Your selected CSV and column mappings for this import will be lost.</Text>
                <View className="flex-row flex-wrap gap-2">
                  <Button ref={navigation.target('keep')} label="Keep editing" variant="secondary" onPress={requestClose} />
                  <Button label="Discard import" variant="danger" onPress={() => { if (visible && !action.current) close(); }} />
                </View>
              </Card>
            ) : completed !== null ? (
              <Card className="gap-3 p-4 sm:p-5">
                <Text ref={stageHeading} tabIndex={-1} accessibilityRole="header" aria-level={3} accessibilityLiveRegion="polite" className={heading}>{completed} {completed === 1 ? 'holding' : 'holdings'} added</Text>
                <Text className={body}>Account balances and net worth are unchanged.</Text>
                <Button label="Done" className="self-start" disabled={Boolean(busy)} onPress={requestClose} />
              </Card>
            ) : confirmed ? (
              <>
                <View className="gap-1">
                  <Text ref={stageHeading} tabIndex={-1} accessibilityRole="header" aria-level={3} className={heading}>Review holdings</Text>
                  <Text className={body}>{current?.name} · {currency} · {source?.name}</Text>
                  <Text className={body}>Add {readyCount} · Skip {confirmed.result.rows.length - readyCount}</Text>
                  <Text className={body}>Only ready rows are added. Imports leave existing holdings, account balances and net worth unchanged.</Text>
                </View>
                {notice ? <Text accessibilityLiveRegion="polite" className={body}>{notice}</Text> : null}
                {error ? <ErrorNotice message={error} /> : null}
                <Card className="px-3 sm:px-4">
                  {prepared?.rows.slice(0, limit).map((row, index) => (
                    <PreviewRow key={row.line} row={row} status={confirmed.result.rows[index]!.status} />
                  ))}
                  {prepared && prepared.rows.length > limit ? <Button label="Show more rows" variant="ghost" className="self-start" onPress={() => setLimit((count) => count + 12)} /> : null}
                </Card>
                <View className="flex-row flex-wrap gap-2">
                  <Button label={readyCount ? `Add ${readyCount} ${readyCount === 1 ? 'holding' : 'holdings'}` : 'No new holdings'}
                    loading={busy === 'confirm'} disabled={Boolean(busy) || !readyCount || !mappingValid} onPress={() => void run('confirm', () => submit(confirmed))} />
                  <Button label="Back to columns" variant="secondary" disabled={Boolean(busy)} onPress={clearReview} />
                </View>
              </>
            ) : (
              <>
                <Card className="gap-3 p-4 sm:p-5">
                  <Text ref={source ? undefined : stageHeading} tabIndex={source ? undefined : -1} accessibilityRole="header" aria-level={3} className={heading}>Choose a destination</Text>
                  <Text className={body}>Import up to {MAX_HOLDING_IMPORT_ROWS} positions into one investment account you own. All prices and costs must use the account currency.</Text>
                  {!accounts.length ? <Text className={body}>No eligible investment account is available.</Text> : null}
                  <Button ref={busy ? undefined : navigation.target('account')} label={current ? `${current.name} · ${current.currency}` : 'Choose an investment account'}
                    variant="secondary" disabled={Boolean(busy)} className="self-start" onPress={() => toggleChooser('account')} />
                  {chooser === 'account' ? <View accessibilityRole="radiogroup" accessibilityLabel="Destination investment account" className="gap-1"
                    {...(Platform.OS === 'web' ? { onKeyDown: movePickerRadioFocus } : {})}>
                    {accounts.map((account) => (
                      <Pressable key={account.id} accessibilityRole="radio" aria-checked={account.id === current?.id}
                        {...(Platform.OS === 'web' ? { tabIndex: !busy && account.id === accountTabStop ? 0 : -1,
                          onFocus: () => setFocusedAccount(account.id) } : {})}
                        accessibilityState={{ checked: account.id === current?.id, disabled: Boolean(busy) }} disabled={Boolean(busy)}
                        onPress={() => {
                          setAccountId(account.id);
                          if (current) dismissChooser();
                          else setChooser(null);
                          clearReview();
                        }}
                        className={`min-h-11 justify-center rounded-lg border border-ink-200 px-3 py-2 dark:border-ink-700 ${focus}`}>
                        <Text className={label}>{account.name} · {account.currency}</Text>
                      </Pressable>
                    ))}
                  </View> : null}
                  <View className="flex-row flex-wrap gap-2">
                    <Button label={source ? 'Choose another CSV' : 'Choose CSV'} disabled={!current || Boolean(busy)} loading={busy === 'file'}
                      onPress={() => void run('file', readFile)} />
                    <Button label="Get CSV template" variant="ghost" disabled={Boolean(busy)} loading={busy === 'template'}
                      onPress={() => void run('template', () => saveTextFile('mintea-holdings-template.csv', HOLDING_IMPORT_TEMPLATE))} />
                  </View>
                  <Text className={body}>Use YYYY-MM-DD dates and decimal prices and quantities. Enter stock, fund, bond, cash, crypto or other as the asset class. Ticker, total cost basis and currency columns are optional.</Text>
                </Card>
                {error ? <ErrorNotice message={error} /> : null}
                {source ? (
                  <Card className="gap-3 p-4 sm:p-5">
                    <Text ref={stageHeading} tabIndex={-1} accessibilityRole="header" aria-level={3} className={heading}>Match CSV columns</Text>
                    <Text className={body}>{source.name} · {source.grid.length - 1} {source.grid.length === 2 ? 'row' : 'rows'}</Text>
                    {!current ? <Text className={body}>Choose a destination account for this CSV before reviewing the import.</Text> : null}
                    <Mapping source={source} mapping={mapping} open={chooser === 'account' ? null : chooser} disabled={Boolean(busy)}
                      openerRef={navigation.target} onToggle={toggleChooser}
                      onChange={(next) => {
                        if (next.quantity_micros !== mapping.quantity_micros || next.unit_price_micros !== mapping.unit_price_micros ||
                            next.cost_basis_cents !== mapping.cost_basis_cents) setNumberFormat(undefined);
                        setMapping(next);
                        dismissChooser();
                        clearReview();
                      }} />
                    {prepared?.choice ? (
                      <CsvNumberFormat sample={prepared.choice} selected={numberFormat} disabled={Boolean(busy)}
                        onChange={(next) => { setNumberFormat(next); setChooser(null); clearReview(); }} />
                    ) : null}
                    {prepared?.problem && !prepared.choice ? <Text accessibilityLiveRegion="polite" className={body}>{prepared.problem}</Text> : null}
                    {prepared?.issues.length && !prepared.problem ? (
                      <View accessibilityLiveRegion="polite" className="gap-1 rounded-xl bg-amber-50 p-3 dark:bg-amber-950">
                        <Text className={label}>Correct {prepared.issues.length} {prepared.issues.length === 1 ? 'row' : 'rows'} before reviewing.</Text>
                        {prepared.issues.slice(0, 8).map(({ line, message }) => <Text key={line} className={body}>Line {line} · {message}</Text>)}
                        {prepared.issues.length > 8 ? <Text className={body}>Additional rows need attention.</Text> : null}
                      </View>
                    ) : null}
                    <Button label="Review import" disabled={!mappingValid || Boolean(busy)} loading={busy === 'preview'} className="self-start"
                      onPress={() => void run('preview', () => submit())} />
                  </Card>
                ) : null}
              </>
            )}
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </SceneModal>
  );
}
