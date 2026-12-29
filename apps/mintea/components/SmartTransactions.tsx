import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  FlatList,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  useWindowDimensions,
  View,
  type GestureResponderEvent,
} from 'react-native';
import { Switch } from './Switch';
import type { MerchantRow, TransactionRuleRow } from '@mintea/core';

import { enterPickerResults, movePickerRadioFocus } from '../lib/choiceKeyboard';
import { useTheme } from '../lib/theme';
import { PickerBackdrop, PickerModal, usePickerReturnFocus } from './PickerModal';
import {
  Badge,
  Button,
  Card,
  DecorativeIcon,
  Divider,
  ErrorNotice,
  IconBadge,
  Skeleton,
} from './ui';

const merchantFocus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-600 dark:focus-visible:ring-mint-300';
const merchantRow = `min-h-12 flex-row items-center gap-3 px-4 py-3 hover:bg-ink-100 active:bg-ink-200 dark:hover:bg-ink-900 dark:active:bg-ink-800 ${merchantFocus}`;

export type MerchantChoice = {
  id: string | null;
  name: string;
};

export function MerchantPicker({
  visible,
  merchants,
  selectedId,
  selectedName,
  loading = false,
  error,
  onRetry,
  onSelect,
  onClose,
}: {
  visible: boolean;
  merchants: MerchantRow[];
  selectedId: string | null;
  selectedName: string;
  loading?: boolean;
  error?: string;
  onRetry?: () => void;
  onSelect: (choice: MerchantChoice) => void;
  onClose: () => void;
}) {
  const { colors } = useTheme();
  const viewport = useWindowDimensions();
  const desktop = viewport.width >= 768;
  const web = Platform.OS === 'web';
  const [search, setSearch] = useState('');
  const searchInput = useRef<TextInput>(null);
  const restoreFocus = usePickerReturnFocus(visible);

  useEffect(() => {
    if (!visible) setSearch('');
  }, [visible]);

  const choiceName = search.trim().replace(/\s+/g, ' ');
  const normalizedSearch = choiceName.toLowerCase();
  const filtered = useMemo(
    () =>
      normalizedSearch
        ? merchants.filter((merchant) =>
            merchant.name.trim().replace(/\s+/g, ' ').toLowerCase().includes(normalizedSearch),
          )
        : merchants,
    [merchants, normalizedSearch],
  );
  const exactMatch = filtered.some(
    (merchant) => merchant.name.trim().replace(/\s+/g, ' ').toLowerCase() === normalizedSearch,
  );
  const optionsReady = !loading && !error;
  const hasOptions = optionsReady && filtered.length > 0;
  const noMerchant = selectedId === null && !selectedName;

  const choose = (choice: MerchantChoice) => {
    onSelect(choice);
    onClose();
  };

  const content = (
    <View
      testID="merchant-picker"
      accessibilityViewIsModal
      {...(web ? { onKeyDownCapture: enterPickerResults } : {})}
      className={`overflow-hidden bg-ink-50 dark:bg-ink-950 ${
        desktop
          ? 'w-full max-w-lg rounded-2xl border border-ink-200 dark:border-ink-700'
          : 'flex-1'
      }`}
      style={desktop ? { maxHeight: Math.min(680, viewport.height - 48) } : undefined}
    >
      <View className="min-h-14 shrink-0 flex-row items-center gap-3 border-b border-ink-200 px-4 py-1 dark:border-ink-800">
        <Pressable
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel="Cancel merchant selection"
          className={`min-h-11 min-w-11 max-w-[40%] shrink-0 justify-center rounded-lg px-1.5 py-1 ${merchantFocus}`}
        >
          <Text className="text-base text-ink-500 dark:text-ink-400">
            Cancel
          </Text>
        </Pressable>
        <Text
          accessibilityRole="header"
          aria-level={2}
          className="min-w-0 flex-1 text-base font-semibold text-ink-900 dark:text-ink-50"
        >
          Choose merchant
        </Text>
      </View>

      <View className="shrink-0 px-4 py-3">
        <View className="min-h-12 flex-row items-center gap-2 rounded-xl border border-ink-300 bg-white pl-3 pr-1 focus-within:border-mint-600 focus-within:ring-2 focus-within:ring-mint-500/30 dark:border-ink-700 dark:bg-ink-900">
          <DecorativeIcon name="search" size={18} color={colors.textMuted} />
          <TextInput
            ref={searchInput}
            value={search}
            onChangeText={setSearch}
            accessibilityLabel="Search or create a merchant"
            placeholder="Merchant name"
            placeholderTextColor={colors.textMuted}
            autoCapitalize="words"
            autoFocus={desktop && web}
            className="min-h-11 min-w-0 flex-1 py-2 text-base text-ink-900 focus-visible:outline-none dark:text-ink-50"
          />
          {search ? (
            <Pressable
              onPress={() => {
                setSearch('');
                searchInput.current?.focus();
              }}
              accessibilityRole="button"
              accessibilityLabel="Clear merchant search"
              className={`h-11 w-11 shrink-0 items-center justify-center rounded-lg ${merchantFocus}`}
            >
              <DecorativeIcon
                name="close-circle"
                size={18}
                color={colors.textMuted}
              />
            </Pressable>
          ) : null}
        </View>
      </View>

      <FlatList
        className="min-h-0 flex-1"
        data={optionsReady ? filtered : []}
        accessibilityRole={hasOptions ? 'radiogroup' : undefined}
        accessibilityLabel={hasOptions ? 'Existing merchants' : undefined}
        {...(web && hasOptions ? { onKeyDown: movePickerRadioFocus } : {})}
        keyExtractor={(merchant) => merchant.id}
        keyboardShouldPersistTaps="handled"
        contentContainerClassName="pb-6"
        ListHeaderComponent={
          <>
            <Pressable
              onPress={() => choose({ id: null, name: '' })}
              accessibilityRole="button"
              accessibilityLabel="No merchant"
              accessibilityState={{ selected: noMerchant }}
              aria-pressed={noMerchant}
              className={merchantRow}
            >
              <View className="h-9 w-9 items-center justify-center rounded-full bg-ink-100 dark:bg-ink-800">
                <DecorativeIcon
                  name="remove-outline"
                  size={20}
                  color={colors.textMuted}
                />
              </View>
              <Text className="min-w-0 flex-1 text-base text-ink-900 dark:text-ink-50">
                No merchant
              </Text>
              {noMerchant ? (
                <DecorativeIcon name="checkmark" size={20} color={colors.accent} />
              ) : null}
            </Pressable>
            <Divider />

            {optionsReady && normalizedSearch && !exactMatch ? (
              <>
                <Pressable
                  testID="merchant-picker-create"
                  onPress={() => choose({ id: null, name: choiceName })}
                  accessibilityRole="button"
                  accessibilityLabel={`Create merchant ${choiceName}`}
                  className={merchantRow}
                >
                  <View className="h-9 w-9 items-center justify-center rounded-full bg-mint-100 dark:bg-mint-900">
                    <DecorativeIcon name="add" size={20} color={colors.accent} />
                  </View>
                  <View className="min-w-0 flex-1">
                    <Text className="text-sm text-ink-500 dark:text-ink-400">
                      Create merchant
                    </Text>
                    <Text
                      className="text-base font-semibold text-mint-600 web:[overflow-wrap:anywhere] dark:text-mint-400"
                    >
                      {choiceName}
                    </Text>
                  </View>
                </Pressable>
                <Divider />
              </>
            ) : null}
          </>
        }
        ListEmptyComponent={
          error ? <ErrorNotice message={error} onRetry={onRetry} /> : loading ? (
            <Text role="status" accessibilityLiveRegion="polite" className="px-4 py-6 text-center text-sm text-ink-500 dark:text-ink-400">
              Checking available merchants…
            </Text>
          ) : (
            <Text role="status" accessibilityLiveRegion="polite" className="px-4 py-6 text-center text-sm text-ink-500 dark:text-ink-400">
              No existing merchants match.
            </Text>
          )
        }
        renderItem={({ item: merchant }) => {
          const active = merchant.id === selectedId;

          // Keep newly mounted results reachable by Tab when the list is virtualized.
          return (
            <Pressable
              onPress={() =>
                choose({ id: merchant.id, name: merchant.name })
              }
              accessibilityRole="radio"
              accessibilityLabel={merchant.name}
              accessibilityState={{ checked: active }}
              aria-checked={active}
              tabIndex={web ? 0 : undefined}
              className={merchantRow}
            >
              <View className="h-9 w-9 items-center justify-center rounded-full bg-ink-100 dark:bg-ink-800">
                <DecorativeIcon
                  name="storefront-outline"
                  size={18}
                  color={colors.textMuted}
                />
              </View>
              <Text
                className={`min-w-0 flex-1 text-base web:[overflow-wrap:anywhere] ${
                  active
                    ? 'font-semibold text-mint-600 dark:text-mint-400'
                    : 'text-ink-900 dark:text-ink-50'
                }`}
              >
                {merchant.name}
              </Text>
              {active ? (
                <DecorativeIcon name="checkmark" size={20} color={colors.accent} />
              ) : null}
            </Pressable>
          );
        }}
      />
    </View>
  );

  return (
    <PickerModal
      surface={desktop ? 'bg-black/40' : 'bg-ink-50 dark:bg-ink-950'}
      aria-label="Choose merchant"
      visible={visible}
      transparent={desktop}
      animationType={desktop ? 'fade' : 'slide'}
      onRequestClose={onClose}
      onDismiss={restoreFocus}
    >
      {desktop ? (
        <View className={`flex-1 items-center justify-center p-6 ${web ? 'bg-black/40' : ''}`}>
          <PickerBackdrop onPress={onClose} />
          {content}
        </View>
      ) : (
        content
      )}
    </PickerModal>
  );
}

export function TransactionAutomationCard({
  matchDescription,
  accountName,
  enabled,
  existingRule,
  loading = false,
  error,
  hasAction,
  onToggle,
}: {
  matchDescription: string;
  accountName?: string;
  enabled: boolean;
  existingRule: boolean;
  loading?: boolean;
  error?: string | null;
  hasAction: boolean;
  onToggle: (enabled: boolean) => void;
}) {
  const { colors } = useTheme();

  return (
    <Card testID="transaction-automation-card" className="mb-5 overflow-hidden">
      <View className="flex-row items-start gap-3 p-4">
        <View className="h-9 w-9 shrink-0 items-center justify-center rounded-full bg-mint-100 dark:bg-mint-900">
          <DecorativeIcon name="sparkles-outline" size={18} color={colors.accent} />
        </View>
        <View className="min-w-0 flex-1">
          <View className="flex-row items-center gap-2">
            <Text accessibilityRole="header" aria-level={2} className="min-w-0 flex-1 text-base font-semibold text-ink-900 dark:text-ink-50">
              {existingRule ? 'Saved rule' : 'Automate this cleanup'}
            </Text>
            {existingRule ? (
              <Badge label={enabled ? 'Active' : 'Paused'} tone="accent" />
            ) : null}
          </View>
          <Text className="mt-1 text-sm text-ink-500 dark:text-ink-400">
            Match this exact bank description:
          </Text>
          <Text
            numberOfLines={2}
            className="mt-1 text-sm font-medium text-ink-700 dark:text-ink-200"
          >
            {matchDescription}
          </Text>
        </View>
      </View>

      <Divider />

      <View className="flex-row items-center gap-3 px-4 py-3">
        <View className="min-w-0 flex-1">
          <Text className="text-sm font-medium text-ink-900 dark:text-ink-50">
            {existingRule ? 'Enable saved rule' : 'Remember merchant and category'}
          </Text>
          <Text className="mt-0.5 text-sm text-ink-500 dark:text-ink-400">
            {existingRule ? 'Manage matching conditions, actions, and past transactions in Transaction rules.'
              : `Future exact matches on ${accountName || 'this account'} will use these selections. To update past transactions, preview the rule in Transaction rules.`}
          </Text>
          {!hasAction && enabled ? (
            <Text className="mt-1 text-sm text-amber-700 dark:text-amber-300">
              Choose a merchant or category to enable automation.
            </Text>
          ) : null}
          {error ? (
            <Text
              accessibilityLiveRegion="polite"
              className="mt-1 text-sm text-negative"
            >
              {error}
            </Text>
          ) : null}
        </View>
        <Switch
          value={enabled}
          onValueChange={onToggle}
          disabled={loading || Boolean(error)}
          trackColor={{ true: colors.accent }}
          accessibilityLabel={existingRule ? 'Enable saved rule' : 'Remember merchant and category for exact matches'}
        />
      </View>
    </Card>
  );
}

export function TransactionRuleCard({
  rule,
  merchantName,
  categoryLabel,
  tagLabel,
  accountName,
  conditionLabel,
  unavailableManualScope,
  panel,
  confirmingDelete,
  busy,
  onToggle,
  onRequestDelete,
  onCancelDelete,
  onDelete,
  onPreviewHistory,
  onEditConditions,
  onEditTag,
}: {
  rule: TransactionRuleRow;
  merchantName?: string;
  categoryLabel?: string;
  tagLabel?: string;
  accountName: string;
  conditionLabel: string;
  unavailableManualScope?: boolean;
  panel?: ReactNode;
  confirmingDelete?: boolean;
  busy: boolean;
  onToggle: (enabled: boolean) => void;
  onRequestDelete: (event: GestureResponderEvent) => void;
  onCancelDelete?: () => void;
  onDelete?: () => void;
  onPreviewHistory: (event: GestureResponderEvent) => void;
  onEditConditions: (event: GestureResponderEvent) => void;
  onEditTag?: (event: GestureResponderEvent) => void;
}) {
  const { colors } = useTheme();
  const needsAction = !rule.enabled && !rule.merchant_id && !rule.category_id && !rule.tag_id && !rule.flag_for_review;
  const switchDisabled = busy || needsAction;

  return (
    <Card testID={`transaction-rule-${rule.id}`} className="mb-3 overflow-hidden">
      <View className="p-4">
        <View className="flex-row items-start gap-3">
          <IconBadge
            name={rule.enabled ? 'flash' : 'pause-outline'}
            size={40}
            tone={rule.enabled ? 'accent' : 'neutral'}
          />
          <View className="min-w-0 flex-1">
            <View className="flex-row flex-wrap items-center gap-2">
              <Text className="text-xs font-semibold uppercase tracking-wider text-ink-500 dark:text-ink-400">
                {rule.manual_account_only ? 'Manual entries and file imports' : 'When the bank says'}
              </Text>
              <Badge
                label={rule.enabled && unavailableManualScope ? 'On hold' : rule.enabled ? 'Active' : 'Paused'}
                tone={rule.enabled && !unavailableManualScope ? 'accent' : 'neutral'}
              />
            </View>
            <Text className="mt-2 text-base font-semibold leading-5 text-ink-900 dark:text-ink-50">
              {rule.match_description}
            </Text>
            <Text className="mt-1 text-sm text-ink-500 dark:text-ink-400">
              {accountName} · {conditionLabel}
            </Text>
          </View>
          <Switch
            value={rule.enabled}
            onValueChange={onToggle}
            disabled={switchDisabled}
            trackColor={{ true: colors.accent }}
            accessibilityLabel={`Rule for ${rule.match_description} on ${accountName}`}
            {...(Platform.OS !== 'web' ? { accessibilityState: { checked: rule.enabled, disabled: switchDisabled } } : {})}
          />
        </View>
        {needsAction ? <Text className="mt-2 text-sm text-ink-600 dark:text-ink-300">Add an action before enabling this rule.</Text> : null}
        {unavailableManualScope ? <Text className="mt-2 text-sm text-ink-600 dark:text-ink-300">This rule runs while the account is private and manual.</Text> : null}

        <View className="mt-4 flex-row flex-wrap gap-2">
          {rule.flag_for_review ? (
            <View className="flex-row items-center gap-1.5 rounded-full bg-ink-50 px-3 py-1.5 dark:bg-ink-800">
              <DecorativeIcon name="flag-outline" size={14} color={colors.textMuted} />
              <Text className="text-xs font-medium text-ink-600 dark:text-ink-300">Flag for review</Text>
            </View>
          ) : null}
          {merchantName ? (
            <View className="flex-row items-center gap-1.5 rounded-full bg-ink-50 px-3 py-1.5 dark:bg-ink-800">
              <DecorativeIcon
                name="storefront-outline"
                size={14}
                color={colors.textMuted}
              />
              <Text
                numberOfLines={1}
                className="max-w-[220px] text-xs font-medium text-ink-600 dark:text-ink-300"
              >
                {merchantName}
              </Text>
            </View>
          ) : null}
          {tagLabel ? (
            <View className="flex-row items-center gap-1.5 rounded-full bg-ink-50 px-3 py-1.5 dark:bg-ink-800">
              <DecorativeIcon name="pricetag-outline" size={14} color={colors.textMuted} />
              <Text numberOfLines={1} className="max-w-[220px] text-xs font-medium text-ink-600 dark:text-ink-300">{tagLabel}</Text>
            </View>
          ) : null}
          {categoryLabel ? (
            <View className="flex-row items-center gap-1.5 rounded-full bg-ink-50 px-3 py-1.5 dark:bg-ink-800">
              <DecorativeIcon
                name="folder-open-outline"
                size={14}
                color={colors.textMuted}
              />
              <Text
                numberOfLines={1}
                className="max-w-[220px] text-xs font-medium text-ink-600 dark:text-ink-300"
              >
                {categoryLabel}
              </Text>
            </View>
          ) : null}
        </View>
      </View>

      <Divider />

      {panel ?? (confirmingDelete && onCancelDelete && onDelete ? (
        <View className="bg-red-50 p-4 dark:bg-red-950/30">
          <View className="flex-row items-center gap-3">
            <IconBadge name="trash-outline" size={38} tone="danger" />
            <Text className="min-w-0 flex-1 text-sm font-semibold text-ink-900 dark:text-ink-50">
              Delete this rule?
            </Text>
          </View>
          <Text className="mb-4 mt-1 text-sm text-ink-500 dark:text-ink-400">
            Existing transactions keep their cleanup. Future matches will no
            longer be changed.
          </Text>
          <View className="flex-row gap-3">
            <Button
              label="Cancel"
              variant="secondary"
              disabled={busy}
              onPress={onCancelDelete}
              className="flex-1"
            />
            <Button
              label="Delete rule"
              variant="danger"
              loading={busy}
              onPress={onDelete}
              className="flex-1"
            />
          </View>
        </View>
      ) : (
        <View className="gap-2 p-4">
          <Button label="Edit rule settings" variant="secondary" disabled={busy} onPress={onEditConditions} />
          {onEditTag ? <Button label="Edit tag action" variant="secondary" disabled={busy} onPress={onEditTag} /> : null}
          {rule.enabled && !rule.manual_account_only ? <Button label="Review past matches" variant="secondary" disabled={busy} onPress={onPreviewHistory} /> : null}
          <Pressable
            onPress={onRequestDelete}
            disabled={busy}
            accessibilityRole="button"
            accessibilityLabel={`Delete rule for ${rule.match_description}`}
            className="flex-row items-center justify-center gap-2 px-4 py-3 hover:bg-red-50 active:bg-red-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-red-500 dark:hover:bg-red-950/30 dark:active:bg-red-950/50"
          >
            <DecorativeIcon name="trash-outline" size={16} color={colors.negative} />
            <Text className="text-center text-sm font-semibold text-negative">
              Delete rule
            </Text>
          </Pressable>
        </View>
      ))}
    </Card>
  );
}

export function RuleListSkeleton() {
  return (
    <ScrollView contentContainerClassName="p-4 pb-16">
      <View className="gap-4 lg:flex-row lg:items-start">
        <Skeleton className="h-64 lg:w-[310px]" rounded="2xl" />
        <View className="min-w-0 flex-1 gap-3">
          {[0, 1].map((index) => (
            <Skeleton key={index} className="h-52 w-full" rounded="2xl" />
          ))}
        </View>
      </View>
    </ScrollView>
  );
}
