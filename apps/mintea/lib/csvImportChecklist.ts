import type {
  AmountSign, ColumnMapping, CsvAmountFormat, CsvImportApproval, DateOrder, ImportPlan, parseAppleCardStatement, parseTransactionCsvFile,
} from '@mintea/core';
import type { BankStatementFileFormat } from './filePolicy';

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
  changedPostings?: number;
  pending: number;
  possible: number;
  pendingBank: number;
  skipped: number;
};

export type CsvSourceProgress = { destination: CsvImportDestination; outcome?: CsvImportOutcome };

export type CsvStatementFormat = { dateOrder?: DateOrder; amountSign?: AmountSign; amountFormat?: CsvAmountFormat };
export type AppleCardReview = Omit<NonNullable<ReturnType<typeof parseAppleCardStatement>>,
  'grid' | 'paymentRows' | 'refundRows' | 'transactionDates'> & {
  format: 'apple-card'; accountType: 'credit-card'; currency: 'USD';
  paymentLines: ReadonlySet<number>; refundLines: ReadonlySet<number>;
  transactionDates: ReadonlyMap<number, string>;
};

export type StatementSource = ReturnType<typeof parseTransactionCsvFile> & {
  name: string;
  revision: number;
  transferLines?: readonly number[];
  bankStatement?: { format: BankStatementFileFormat; accountType: 'bank' | 'credit-card'; currency: string } |
    { format: 'simplefin'; accountType: 'unspecified'; currency: string } | AppleCardReview;
};

// The Bridge does not reliably identify the type of every account. Never
// guess one from its sign or name, nor layer a second feed onto a Plaid item.
export function acceptsSimplefinStatement(account: Pick<AccountIdentity, 'owner_user_id' | 'type' | 'currency'> & {
  is_manual: boolean; plaid_account_id?: string | null; plaid_item_id?: string | null;
}, reader: string, currency?: string) {
  return account.owner_user_id === reader && account.is_manual && !account.plaid_account_id && !account.plaid_item_id &&
    (account.type === 'depository' || account.type === 'credit') && (!currency || account.currency === currency);
}

// Local parsing choices and the per-source checklist can survive Add account.
// Never carry a posting plan, selected destination or approval into a new scope.
export type CsvAccountSetup = {
  source: StatementSource;
  columns: ColumnMapping;
  showColumns: boolean;
  sourceValue: string | undefined;
  confirmedSingleAccount: boolean;
  sessionScope: object;
  formats: ReadonlyMap<string | undefined, CsvStatementFormat>;
  mappings: ReadonlyMap<string, CsvSourceProgress>;
};

export function csvMappingUnfinished({ outcome }: CsvSourceProgress) {
  return !outcome || outcome.pending > 0 || (!outcome.imported && outcome.possible > 0);
}

export function csvImportDestinationIdentity(account: AccountIdentity) {
  return JSON.stringify([account.id, account.household_id, account.owner_user_id, account.currency, account.visibility,
    account.type, account.deleted_at, account.merged_into_account_id]);
}

export function csvImportOutcome(plan: ImportPlan, skipped: number, commit?: { approval: CsvImportApproval; imported: number }): CsvImportOutcome {
  const included = new Set(commit?.approval.approved);
  return {
    imported: commit?.imported ?? 0,
    exact: plan.duplicates.length,
    ...(plan.changedPostings?.length ? { changedPostings: plan.changedPostings.length } : {}),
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
  if (outcome.pending || outcome.possible || outcome.pendingBank || outcome.changedPostings || outcome.skipped) return 'review';
  if (outcome.imported) return 'imported';
  return outcome.exact ? 'matched' : 'review';
}
