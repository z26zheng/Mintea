import type { CsvImportApproval, ImportPlan } from '@mintea/core';

type AccountIdentity = {
  id: string;
  household_id: string;
  owner_user_id: string;
  currency: string;
  visibility: string;
  type: string;
  deleted_at: string | null;
  merged_into_account_id: string | null;
};

export type CsvImportDestination = {
  id: string;
  name: string;
  currency: string;
  identity: string;
};

export type CsvImportOutcome = {
  imported: number;
  exact: number;
  pending: number;
  possible: number;
  pendingBank: number;
  skipped: number;
};

export type CsvSourceProgress = { destination: CsvImportDestination; outcome?: CsvImportOutcome };

export function csvImportDestinationIdentity(account: AccountIdentity) {
  return JSON.stringify([account.id, account.household_id, account.owner_user_id, account.currency, account.visibility,
    account.type, account.deleted_at, account.merged_into_account_id]);
}

export function csvImportOutcome(plan: ImportPlan, skipped: number, commit?: { approval: CsvImportApproval; imported: number }): CsvImportOutcome {
  const included = new Set(commit?.approval.approved);
  return {
    imported: commit?.imported ?? 0,
    exact: plan.duplicates.length,
    pending: commit ? Math.max(0, commit.approval.approved.length - commit.imported) : plan.toImport.length,
    possible: plan.possibleMatches.filter(({ line }) => !included.has(line)).length,
    pendingBank: plan.pendingMatches.length,
    skipped,
  };
}

export function csvSourceProgressStatus(
  progress: CsvSourceProgress | undefined,
  account: AccountIdentity | undefined,
): 'unmapped' | 'unavailable' | 'mapped' | 'review' | 'imported' | 'matched' {
  if (!progress) return 'unmapped';
  if (!account || csvImportDestinationIdentity(account) !== progress.destination.identity) return 'unavailable';
  const outcome = progress.outcome;
  if (!outcome) return 'mapped';
  if (outcome.pending || outcome.possible || outcome.pendingBank || outcome.skipped) return 'review';
  if (outcome.imported) return 'imported';
  return outcome.exact ? 'matched' : 'review';
}
