import type { AccountRow, CategoryBreakdown, ReportCashFlow, ReportFlowLane } from '@mintea/core';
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

export function labelReportAccountBreakdown(breakdown: CategoryBreakdown, labels: Labels): CategoryBreakdown {
  return { ...breakdown, rows: breakdown.rows.map((row) => ({ ...row, label: labels.get(row.id) ?? row.label })) };
}

export function labelReportAccountFlow(flow: ReportCashFlow, labels: Labels): ReportCashFlow {
  const labelLane = (lane: ReportFlowLane) => {
    const account = lane.transactions[0]?.account;
    // Combined and balancing lanes keep their own labels even if their first entry has an account.
    const label = account && lane.id === `${lane.kind}:${account.id}` ? labels.get(account.id) : undefined;
    return label ? { ...lane, label } : lane;
  };
  return { ...flow, inflows: flow.inflows.map(labelLane), outflows: flow.outflows.map(labelLane) };
}
