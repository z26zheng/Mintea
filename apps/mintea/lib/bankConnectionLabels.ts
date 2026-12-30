import type { BankConnection } from '@mintea/core';
import { maskPaymentCardLabel } from '@mintea/core/domain/paymentCardText';

type Connection = Pick<BankConnection, 'id' | 'institution_name' | 'owner_user_id' | 'plaid_phone_number'>;
type NamedConnection = { id: string; name: string; suffix?: string };
type LabelParts = { name: string; qualifier?: string; privateHint?: boolean };

export function bankConnectionLabelParts(items: readonly Connection[], viewerId?: string) {
  const groups = new Map<string, NamedConnection[]>();
  for (const item of items) {
    const name = maskPaymentCardLabel(item.institution_name?.trim().replace(/\s+/g, ' ') || 'Bank connection');
    const key = name.toLocaleLowerCase('en-US');
    const entry = {
      id: item.id,
      name,
      suffix: viewerId && item.owner_user_id === viewerId
        ? item.plaid_phone_number?.match(/^\+[1-9]\d{3,10}(\d{4})$/)?.[1]
        : undefined,
    };
    const group = groups.get(key);
    if (group) group.push(entry);
    else groups.set(key, [entry]);
  }

  const labels = new Map<string, LabelParts>();
  for (const group of groups.values()) {
    const [only] = group;
    if (group.length === 1 && only) {
      labels.set(only.id, { name: only.name });
      continue;
    }

    const suffixCounts = new Map<string, number>();
    for (const { suffix } of group) {
      if (suffix) suffixCounts.set(suffix, (suffixCounts.get(suffix) ?? 0) + 1);
    }
    let fallback = 0;
    // Sort only the label inputs so the same visible connections get the
    // same labels across screens. The list retains its original order.
    group.sort((a, b) => a.id.localeCompare(b.id, 'en-US'));
    for (const { id, name, suffix } of group) {
      if (suffix && suffixCounts.get(suffix) === 1) {
        labels.set(id, { name, qualifier: `Phone ending in ${suffix}`, privateHint: true });
      } else labels.set(id, { name, qualifier: `Connection ${++fallback}` });
    }
  }
  return labels;
}

export function bankConnectionLabels(items: readonly Connection[], viewerId?: string) {
  const parts = bankConnectionLabelParts(items, viewerId);
  const names = new Set(Array.from(parts.values(), ({ name }) => name.toLowerCase()));
  return new Map<string, string>(Array.from(parts, ([id, { name, qualifier }]) => {
    const ordinal = name === 'Bank connection' && qualifier?.match(/^Connection (\d+)$/)?.[1];
    if (ordinal && !names.has(`bank connection ${ordinal}`)) return [id, `${name} ${ordinal}`];
    return [id, qualifier ? `${name} · ${qualifier}` : name];
  }));
}
