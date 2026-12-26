import type { AccountRow, CategoryBreakdown, MerchantRow, ReportCashFlow, ReportFlowLane } from '@mintea/core';
import { activityAccountCatalog, type AccountLabelScope } from '../../lib/accountDisambiguation';
import type { ReportOptions } from './ReportControls';

type Labels = ReadonlyMap<string, string>;

export function reportAccountCatalog(accounts: readonly AccountRow[], scope: AccountLabelScope, shared = false) {
  // Shared readers get labels based on the published account set, without bank or mask hints.
  const rows = shared ? accounts.filter(({ visibility }) => visibility === 'family')
    .map((account) => ({ ...account, is_manual: false, plaid_item_id: null, mask: null })) : accounts;
  return activityAccountCatalog(rows, scope);
}

export function reportAccountOptions(catalog: ReturnType<typeof reportAccountCatalog>, markFamily = false): ReportOptions['accountIds'] {
  return catalog?.accounts.map((account) => ({
    id: account.id,
    label: catalog.labels.get(account.id) ?? account.name,
    sublabel: markFamily && account.visibility === 'family' ? `${account.currency} · Family` : account.currency,
  })) ?? [];
}

export function familyPublishingAccountOptions(accounts: readonly AccountRow[], scope: AccountLabelScope, selected: ReadonlySet<string> | null) {
  const eligible = accounts.filter(({ id, visibility }) => visibility === 'family' && (!selected || selected.has(id)));
  return reportAccountOptions(reportAccountCatalog(eligible, scope));
}

export function reportMerchantOptions(
  merchants: Iterable<Pick<MerchantRow, 'id' | 'name' | 'account_id'>>,
  accountLabels: Labels | undefined,
): ReportOptions['merchantIds'] {
  const choices = [...merchants];
  const nameKey = (name: string) => name.normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('en-US');
  const counts = new Map<string, number>();
  for (const { name } of choices) {
    const key = nameKey(name);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return choices.map(({ id, name: label, account_id }) => ({
    id, label,
    sublabel: account_id && (counts.get(nameKey(label)) ?? 0) > 1 ? accountLabels?.get(account_id) : undefined,
  })).sort((a, b) => a.label.localeCompare(b.label) || (a.sublabel ?? '').localeCompare(b.sublabel ?? '') || a.id.localeCompare(b.id));
}

export function labelReportBreakdown(breakdown: CategoryBreakdown, labels: Labels): CategoryBreakdown {
  return { ...breakdown, rows: breakdown.rows.map((row) => ({ ...row, label: labels.get(row.id) ?? row.label })) };
}

export function labelReportFlow(flow: ReportCashFlow, labels: Labels, grouping: 'account' | 'merchant'): ReportCashFlow {
  const labelLane = (lane: ReportFlowLane) => {
    const entry = lane.transactions[0];
    const id = grouping === 'account' ? entry?.account?.id : entry?.merchant?.id;
    // Combined and balancing lanes keep their own labels.
    const label = id && lane.id === `${lane.kind}:${id}` ? labels.get(id) : undefined;
    return label ? { ...lane, label } : lane;
  };
  return { ...flow, inflows: flow.inflows.map(labelLane), outflows: flow.outflows.map(labelLane) };
}
