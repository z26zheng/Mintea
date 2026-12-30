import type { MinteaClient } from './client';
import { rejectPaymentCardText } from '@mintea/core/domain/paymentCardText';
import { unwrap } from './client';
import { readExportPages } from '../domain/exportPages';
import type { ManualAccountRuleSource } from '../domain/manualAccountRule';
import type {
  TransactionRuleApplyResultRow,
  TransactionRulePreviewRow,
  TransactionRuleHistoryReviewRow,
  TransactionRuleRow,
} from '../types/database';

type RequestSignal = Parameters<ReturnType<MinteaClient['rpc']>['abortSignal']>[0];

export async function readManualAccountRule(client: MinteaClient, source: ManualAccountRuleSource, signal?: RequestSignal) {
  const request = client.rpc('read_manual_account_rule', {
    p_transaction_id: source.transactionId, p_source_revision: source.revision,
  });
  const [rule] = unwrap(await (signal ? request.abortSignal(signal) : request));
  return rule ?? null;
}

export async function createManualAccountRule(client: MinteaClient, source: ManualAccountRuleSource, actions: {
  merchantId: string | null; categoryId: string | null; tagId: string | null; flagForReview: boolean;
}, signal?: RequestSignal) {
  rejectPaymentCardText(source.description);
  const request = client.rpc('create_manual_account_rule', {
    p_transaction_id: source.transactionId, p_source_revision: source.revision, p_account_id: source.accountId,
    p_match_description: source.description, p_merchant_id: actions.merchantId, p_category_id: actions.categoryId,
    p_tag_id: actions.tagId, p_flag_for_review: actions.flagForReview,
  });
  return unwrap(await (signal ? request.abortSignal(signal) : request));
}

export async function fetchTransactionRules(client: MinteaClient, signal?: RequestSignal): Promise<TransactionRuleRow[]> {
  const rules = await readExportPages(async (cursor, size) => {
    let query = client.from('transaction_rules').select('*').order('id').limit(size);
    if (cursor) query = query.gt('id', cursor);
    if (signal) query = query.abortSignal(signal);
    return unwrap(await query);
  }, undefined, { signal });
  return rules.sort((a, b) => b.created_at.localeCompare(a.created_at) || a.id.localeCompare(b.id));
}

export async function fetchTransactionRulePreview(client: MinteaClient, transactionId: string): Promise<TransactionRulePreviewRow> {
  const [preview] = unwrap(await client.rpc('transaction_rule_preview', { p_transaction_id: transactionId }));
  if (!preview) throw new Error('Could not preview matching transactions');
  return preview;
}

export async function saveTransactionRule(
  client: MinteaClient,
  input: { transactionId: string; merchantId: string | null; categoryId: string | null },
): Promise<TransactionRuleApplyResultRow> {
  const [result] = unwrap(await client.rpc('save_transaction_rule', {
    p_transaction_id: input.transactionId, p_merchant_id: input.merchantId, p_category_id: input.categoryId,
  }));
  if (!result) throw new Error('Could not save the transaction rule');
  return result;
}

export async function setTransactionRuleEnabled(
  client: MinteaClient,
  ruleId: string,
  enabled: boolean,
  expectedUpdatedAt: string,
): Promise<TransactionRuleRow> {
  return unwrap(await client.rpc('apply_reviewed_transaction_rule_action', {
    p_rule_id: ruleId,
    p_expected_updated_at: expectedUpdatedAt,
    p_action: enabled ? 'enable' : 'disable',
  }).single());
}

export async function deleteTransactionRule(client: MinteaClient, ruleId: string, expectedUpdatedAt: string): Promise<void> {
  unwrap(await client.rpc('apply_reviewed_transaction_rule_action', {
    p_rule_id: ruleId,
    p_expected_updated_at: expectedUpdatedAt,
    p_action: 'delete',
  }).single());
}

export async function fetchTransactionRuleHistoryPreview(
  client: MinteaClient,
  rule: Pick<TransactionRuleRow, 'id' | 'updated_at'>,
  range: { from?: string; through?: string } = {},
): Promise<TransactionRuleHistoryReviewRow> {
  const [preview] = unwrap(await client.rpc('review_transaction_rule_history_v2', {
    p_rule_id: rule.id, p_expected_updated_at: rule.updated_at, p_from: range.from, p_through: range.through,
  }));
  if (!preview) throw new Error('This rule is unavailable. Refresh the rules and try again.');
  return preview;
}

export async function applyTransactionRuleHistory(client: MinteaClient, ruleId: string, reviewId: string): Promise<number> {
  return unwrap(await client.rpc('apply_reviewed_transaction_rule_history', {
    p_rule_id: ruleId, p_review_id: reviewId,
  }));
}

export async function updateTransactionRuleConditions(
  client: MinteaClient,
  rule: Pick<TransactionRuleRow, 'id' | 'updated_at'>,
  conditions: { direction: TransactionRuleRow['match_direction']; minimum: number | null; maximum: number | null; currency: string | null },
): Promise<TransactionRuleRow> {
  return unwrap(await client.rpc('update_transaction_rule_conditions', {
    p_rule_id: rule.id,
    p_expected_updated_at: rule.updated_at,
    p_direction: conditions.direction,
    p_min_cents: conditions.minimum,
    p_max_cents: conditions.maximum,
    p_currency: conditions.currency,
  }).single());
}

export async function fetchTransactionRuleSuggestions(client: MinteaClient) {
  return unwrap(await client.rpc('transaction_rule_suggestions'));
}

export async function updateTransactionRuleSettings(
  client: MinteaClient,
  rule: Pick<TransactionRuleRow, 'id' | 'updated_at'>,
  settings: { direction: TransactionRuleRow['match_direction']; minimum: number | null; maximum: number | null;
    currency: string | null; flagForReview: boolean },
): Promise<TransactionRuleRow> {
  return unwrap(await client.rpc('update_transaction_rule_settings', {
    p_rule_id: rule.id, p_expected_updated_at: rule.updated_at, p_direction: settings.direction,
    p_min_cents: settings.minimum, p_max_cents: settings.maximum, p_currency: settings.currency,
    p_flag_for_review: settings.flagForReview,
  }).single());
}

export async function readTransactionRuleTagSource(client: MinteaClient, transactionId: string) {
  const [source] = unwrap(await client.rpc('transaction_rule_tag_source', { p_transaction_id: transactionId }));
  if (!source) throw new Error('This transaction is unavailable for tag rules.');
  return source;
}

export async function createTransactionRuleTag(
  client: MinteaClient, transactionId: string, sourceRevision: string, tagId: string,
) {
  return unwrap(await client.rpc('create_transaction_rule_tag', {
    p_transaction_id: transactionId, p_source_revision: sourceRevision, p_tag_id: tagId,
  }));
}

export async function createTransactionRuleFromSource(
  client: MinteaClient, transactionId: string, sourceRevision: string, tagId: string | null, flagForReview: boolean,
) {
  return unwrap(await client.rpc('create_transaction_rule_from_source', {
    p_transaction_id: transactionId, p_source_revision: sourceRevision, p_tag_id: tagId, p_flag_for_review: flagForReview,
  }));
}

export async function updateTransactionRuleTag(
  client: MinteaClient, rule: Pick<TransactionRuleRow, 'id' | 'updated_at'>, tagId: string | null,
) {
  return unwrap(await client.rpc('update_transaction_rule_tag', {
    p_rule_id: rule.id, p_expected_updated_at: rule.updated_at, p_tag_id: tagId,
  }).single());
}
