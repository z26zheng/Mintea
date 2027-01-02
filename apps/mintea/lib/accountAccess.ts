import type { CategoryRow, ManualCaptureKind, MinteaClient, ReviewedManualTransactionMove } from '@mintea/core';
import type { QueryClient } from '@tanstack/react-query';
import type { SignInStatus } from './authFlow';
import type { AccountCreationAttempt, AccountCreationScope } from './accountCreationRecovery';
import type { CsvAccountSetup } from './csvImportChecklist';
import type { SimplefinPreviewAccount, SimplefinSnapshot } from './simplefin';

type MemberAccess = { household_id: string; user_id: string; role: string };
type AccountAccess = { household_id: string; id: string; owner_user_id: string; plaid_item_id: string | null; visibility: string };
const memberFields = ({ user_id, role }: MemberAccess) => [user_id, role] as const;
const accountFields = ({ id, owner_user_id, plaid_item_id, visibility }: AccountAccess) =>
  [id, owner_user_id, plaid_item_id, visibility] as const;

export function accountAccessFingerprint(viewer: string, members: MemberAccess[], accounts: AccountAccess[]): string {
  const ownMembership = members.filter(({ user_id }) => user_id === viewer);
  if (ownMembership.length !== 1) throw new Error('Could not verify your current household.');
  const household = ownMembership[0].household_id;
  if (members.some((row) => row.household_id !== household) || accounts.some((row) => row.household_id !== household)) {
    throw new Error('Your household changed while checking account access.');
  }
  const roster = members.map(memberFields).sort(([first], [second]) => first.localeCompare(second));
  const visibleAccounts = accounts.map(accountFields).sort(([first], [second]) => first.localeCompare(second));
  return JSON.stringify([household, roster, visibleAccounts]);
}

const PAGE_SIZE = 500;

/** An account-creation handoff requires exactly one new, unlinked account
 * owned by this reader, with the rest of the access scope intact. */
function addedOwnAccount(before: string, after: string, viewer: string, household: string, expectedId?: string, onlyAccount = false) {
  type Scope = [string, string[][], [string, string, string | null, string][]];
  try {
    const [home, roster, prior] = JSON.parse(before) as Scope;
    const [current, members, accounts] = JSON.parse(after) as Scope;
    if (home !== household || current !== home || (onlyAccount && prior.length !== 0) || JSON.stringify(members) !== JSON.stringify(roster) ||
        accounts.length !== prior.length + 1) return false;
    const ids = new Set(prior.map(([id]) => id));
    const added = accounts.filter(([id]) => !ids.has(id));
    return added.length === 1 && (!expectedId || added[0]![0] === expectedId) &&
      added[0]![1] === viewer && added[0]![2] === null &&
      JSON.stringify(accounts.filter(([id]) => ids.has(id))) === JSON.stringify(prior);
  } catch {
    return false;
  }
}

type RejectedRecording = {
  transactionAccount: { id: string | null; suggestedId: string | null };
  kind: ManualCaptureKind | 'refund';
  category: CategoryRow | null;
  accountId: string;
  destinationId: string | null;
  currency: string;
  amount: string;
  description: string;
  date: string;
  tagIds: string[];
  notes: string;
  showDetails: boolean;
};

// A visibility conflict rotates the query cache and remounts the form. Carry
// user input only if that change affected the reader's selected accounts alone.
function onlyRecordingVisibilityChanged(before: string, after: string, viewer: string, household: string, draft: RejectedRecording) {
  type Scope = [string, string[][], [string, string, string | null, string][]];
  try {
    const normalize = (scope: string) => {
      const [home, members, accounts] = JSON.parse(scope) as Scope;
      const selected = new Set(draft.destinationId ? [draft.accountId, draft.destinationId] : [draft.accountId]);
      for (const account of accounts) {
        if (!selected.delete(account[0])) continue;
        if (account[1] !== viewer || !['family', 'private'].includes(account[3])) return;
        account[3] = '';
      }
      if (home === household && selected.size === 0) return JSON.stringify([home, members, accounts]);
    };
    const original = normalize(before);
    return before !== after && original !== undefined && original === normalize(after);
  } catch {
    return false;
  }
}

type TransferDraft = {
  accountId: string | null;
  destinationId: string | null;
  transactionAccount: { id: string | null; suggestedId: string | null };
  sourceCurrency?: string;
  // A previous source can become unavailable while the amount belongs to an expense.
  amountCurrency?: string;
  sourceChosen: boolean;
  amount: string;
  description: string;
  date: string;
  tagIds: string[];
  notes: string;
  showDetails: boolean;
};

/** One in-memory handoff for the exact account form opened from a transfer. */
export function createTransferAccountSetup() {
  const rejected = new WeakMap<object, {
    sessionScope: object; viewer: string; household: string; revision: number; scope: string; draft: RejectedRecording;
  }>();
  let pending: {
    token: string; viewer: string; household: string; sessionScope: object; destinationCurrency?: string; addedId?: string;
    // A hidden React Activity disconnects effects without retiring the route.
    // Only the mounted receipt keeps this draft alive, including across a
    // cache rotation. A new route or a replacement login cannot read it.
    drafts: WeakMap<object, { revision: number; scope: string; draft: TransferDraft }>;
  } | null = null;

  return {
    rememberRejected<Cache>(scene: object, viewer: string, household: string, sessionScope: object,
      revision: number, monitor: ReturnType<typeof createAccountAccessMonitor<Cache>>, draft: RejectedRecording) {
      const scope = monitor.verifiedScope();
      if (!scope || monitor.getSnapshot().revision !== revision) return;
      const entry = { sessionScope, viewer, household, revision, scope, draft };
      rejected.set(scene, entry);
      // A check already in flight might predate the failed save. If the form
      // stays mounted, it still owns its fields and must not replay them later.
      return monitor.verifyAfterReturn().then(() => {
        if (rejected.get(scene) === entry && monitor.getSnapshot().revision === revision) rejected.delete(scene);
      });
    },
    takeRejected(scene: object, viewer: string, household: string, sessionScope: object, revision: number, scope: string) {
      const entry = rejected.get(scene);
      if (!entry || entry.revision >= revision) return;
      rejected.delete(scene);
      if (entry.sessionScope === sessionScope && entry.viewer === viewer && entry.household === household &&
          entry.revision + 1 === revision && onlyRecordingVisibilityChanged(entry.scope, scope, viewer, household, entry.draft)) {
        return entry.draft;
      }
    },
    begin(scene: object, viewer: string, household: string, revision: number, scope: string,
      draft: TransferDraft, sessionScope: object, destinationCurrency?: string) {
      const token = globalThis.crypto?.randomUUID?.() ?? `transfer-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      pending = { token, viewer, household, sessionScope, destinationCurrency,
        drafts: new WeakMap([[scene, { revision, scope, draft }]]) };
      return token;
    },
    destinationCurrency(token: string, viewer: string, household: string, sessionScope: object) {
      if (pending?.token === token && pending.viewer === viewer && pending.household === household &&
          pending.sessionScope === sessionScope) return pending.destinationCurrency;
    },
    confirm(token: string, viewer: string, household: string, accountId: string) {
      if (pending?.token === token && pending.viewer === viewer && pending.household === household && !pending.addedId) {
        pending.addedId = accountId;
      }
    },
    has(scene: object) { return pending?.drafts.has(scene) ?? false; },
    async verifyReturn<Cache>(scene: object, monitor: ReturnType<typeof createAccountAccessMonitor<Cache>>) {
      if (pending?.drafts.get(scene)?.revision === monitor.getSnapshot().revision) await monitor.verifyAfterReturn();
    },
    take(scene: object, viewer: string | null, revision: number, scope: string, sessionScope: object) {
      const handoff = pending?.drafts.get(scene);
      if (!pending || !handoff) return;
      const { viewer: owner, household, addedId, sessionScope: pendingSession } = pending;
      pending = null;
      if (owner === viewer && pendingSession === sessionScope && handoff.revision + 1 === revision && addedId &&
          addedOwnAccount(handoff.scope, scope, viewer, household, addedId)) return handoff.draft;
    },
    clear(scene: object) {
      rejected.delete(scene);
      if (pending?.drafts.has(scene)) pending = null;
    },
  };
}

type AccessRecheck = { prior: string; cover: () => void };
type AccessFields = readonly [string, ...(string | null)[]];

// Either parallel request can establish that the old access is stale. Cover
// it immediately, even if a sibling request or a later page is still pending.
// Only the completed pair may make a workspace visible again.
function watchAccess<Row extends { household_id: string }>(
  household: string, previous: AccessFields[], fields: (row: Row) => AccessFields, cover: () => void,
) {
  const remaining = new Map(previous.map((entry) => [entry[0], entry] as const));
  return (rows: Row[], last: boolean) => {
    for (const row of rows) {
      const current = fields(row);
      const prior = remaining.get(current[0]);
      if (row.household_id !== household || !prior || current.some((field, i) => prior[i] !== field)) {
        cover();
        return;
      }
      remaining.delete(current[0]);
    }
    if (last && remaining.size) cover();
  };
}

function watchPreviousAccess({ prior, cover }: AccessRecheck) {
  const [household, members, accounts] = JSON.parse(prior) as [string, AccessFields[], AccessFields[]];
  return {
    members: watchAccess(household, members, memberFields, cover),
    accounts: watchAccess(household, accounts, accountFields, cover),
  };
}

// Both versions of the financial pre-request hook return 42501. An
// unrelated 403 or an offline reply also hides the screen, but cannot
// establish that the previous financial access itself has been denied.
class FinancialAccessDenied extends Error {}

async function readPages<Row>(read: (start: number, end: number) => PromiseLike<{
  data: Row[] | null; error: { code: string; message: string } | null; status: number;
}>, signal: AbortSignal, onPage?: (rows: Row[], last: boolean) => void): Promise<Row[]> {
  const rows: Row[] = [];
  for (let offset = 0; ; offset += PAGE_SIZE) {
    if (signal.aborted) throw new Error('Account access check interrupted.');
    const page = await read(offset, offset + PAGE_SIZE - 1);
    if (page.status === 403 && page.error?.code === '42501' && (
      page.error.message === 'Sign in again or verify your authenticator to access Mintea.' ||
      page.error.message === 'Verify your authenticator to access Mintea.'
    )) throw new FinancialAccessDenied();
    if (page.error || !page.data) throw new Error('Could not verify account access.');
    onPage?.(page.data, page.data.length < PAGE_SIZE);
    rows.push(...page.data);
    if (page.data.length < PAGE_SIZE) return rows;
  }
}

/** Both reads use the caller's RLS and carry no names, amounts, or bank details. */
export async function readAccountAccess(
  client: MinteaClient, viewer: string, signal: AbortSignal, recheck?: AccessRecheck,
): Promise<string> {
  const watch = recheck && watchPreviousAccess(recheck);
  // A transient failure covers the screen immediately. Let the other
  // read report a definitive refusal before treating both as retryable.
  function failedRead(error: unknown): null {
    if (error instanceof FinancialAccessDenied) throw error;
    recheck?.cover();
    return null;
  }
  const [members, accounts] = await Promise.all([
    readPages<MemberAccess>((start, end) => client.from('household_members').select('household_id,user_id,role')
      .order('household_id').order('user_id').range(start, end).abortSignal(signal), signal, watch?.members).catch(failedRead),
    readPages<AccountAccess>((start, end) => client.from('accounts').select('household_id,id,owner_user_id,plaid_item_id,visibility')
      .is('deleted_at', null).order('id').range(start, end).abortSignal(signal), signal, watch?.accounts).catch(failedRead),
  ]);
  if (!members || !accounts) throw new Error('Could not verify account access.');
  return accountAccessFingerprint(viewer, members, accounts);
}

export function keepPersonalPlans(prior: QueryClient, next: QueryClient, viewer: string | null): QueryClient {
  // Web’s unsaved personal plans exist only in memory and belong to the
  // viewer across households. Everything else is read again in the new scope.
  const key = ['personal-plans', viewer] as const;
  const personalPlans = prior.getQueryData(key);
  if (viewer && personalPlans !== undefined) next.setQueryData(key, personalPlans);
  return next;
}

const CHECK_RECOVERY_MS = 1_500;

export type AccountRecoveryExit = { scope: object; action: SignInStatus; phase: 'confirm' | 'pending' | 'failed' };

type AccessState<Cache> = {
  cache: Cache;
  revision: number;
  // Only a normal account change can carry setup drafts into a new revision.
  setupScope: object;
  receiptScope?: object;
  changedWhileChecking: boolean;
  status: 'checking' | 'checking-slow' | 'ready' | 'unavailable' | 'retrying';
  recoveryExit: AccountRecoveryExit | null;
  recoveryGeneration: number;
};

export function isAccessRecovery(status: AccessState<unknown>['status']) {
  return status === 'checking-slow' || status === 'unavailable' || status === 'retrying';
}

type CheckOptions = { block?: boolean; maxAgeMs?: number; blockAfterMs?: number };
type PendingAccessCheck = {
  controller: AbortController;
  result: Promise<void>;
  recoveryTimer?: ReturnType<typeof setTimeout>;
};

export function createAccountAccessMonitor<Cache>({ initialCache, read, replaceCache, login, viewer, now = Date.now, timeoutMs = 10_000 }: {
  initialCache: Cache;
  read: (signal: AbortSignal, recheck?: AccessRecheck) => Promise<string>;
  replaceCache: (prior: Cache) => Cache;
  // MFA may replace a monitor during the same login. Keep the revision used
  // to validate a completed save, never the earlier account list or cache.
  login?: { revision: number; owner?: { viewer: string; household: string } };
  viewer?: string | null;
  now?: () => number;
  timeoutMs?: number;
}) {
  let state: AccessState<Cache> = {
    cache: initialCache, revision: login?.revision ?? 0, setupScope: {}, receiptScope: login?.owner,
    status: 'checking', changedWhileChecking: false,
    recoveryExit: null, recoveryGeneration: 0,
  };
  let lastFingerprint: string | undefined;
  let previousFingerprint: string | undefined;
  let lastCheckedAt = 0;
  let active = false;
  let acceptingReceipts = false;
  let pending: PendingAccessCheck | undefined;
  const listeners = new Set<() => void>();

  function publish(next: AccessState<Cache>) {
    if (next.cache === state.cache && next.status === state.status && next.revision === state.revision &&
        next.setupScope === state.setupScope && next.receiptScope === state.receiptScope &&
        next.changedWhileChecking === state.changedWhileChecking &&
        next.recoveryExit === state.recoveryExit && next.recoveryGeneration === state.recoveryGeneration) return;
    if (login && next.revision > login.revision) login.revision = next.revision;
    state = next;
    for (const listener of listeners) listener();
  }

  function markChecking(check: PendingAccessCheck, changed = false) {
    // Keep recovery actions through a slow check or a retry after failure.
    if (state.status === 'checking-slow' || state.status === 'retrying') return;
    const status = state.status === 'unavailable' ? 'retrying' : 'checking';
    // A background read can become blocking when a screen gains focus.
    // Measure the wait from when the workspace is covered.
    if (status === 'checking' && check.recoveryTimer === undefined) {
      check.recoveryTimer = setTimeout(() => {
        if (pending === check && state.status === 'checking') {
          publish({ ...state, status: 'checking-slow' });
        }
      }, CHECK_RECOVERY_MS);
    }
    publish({ ...state, status, changedWhileChecking: changed || state.changedWhileChecking });
  }

  function verify({ block = false, maxAgeMs = 0, blockAfterMs }: CheckOptions = {}): Promise<void> {
    if (!active) return Promise.resolve();
    const age = now() - lastCheckedAt;
    const mustBlock = block || lastFingerprint === undefined ||
      (blockAfterMs !== undefined && (age < 0 || age >= blockAfterMs));
    if (pending) {
      const current = pending;
      if (mustBlock) markChecking(current);
      return current.result;
    }
    if (state.status === 'ready' && age >= 0 && age < maxAgeMs) return Promise.resolve();

    const controller = new AbortController();
    const interrupted = new Promise<never>((_, reject) => {
      controller.signal.addEventListener('abort', () => reject(new Error('Account access check interrupted.')), { once: true });
    });
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const recheck = state.status === 'ready' && !mustBlock && lastFingerprint !== undefined ? {
      prior: lastFingerprint,
      cover() {
        if (pending?.controller === controller && state.status === 'ready') markChecking(pending, true);
      },
    } : undefined;
    const response = Promise.resolve().then(() => read(controller.signal, recheck));
    const result = Promise.race([response, interrupted]).then((fingerprint) => {
      if (pending?.controller !== controller) return;
      // A hidden route may miss a household change and return. Retire its
      // confirmations here even if no Import effect runs between the reads.
      if (login && viewer) {
        const [household] = JSON.parse(fingerprint) as [string];
        if (login.owner?.viewer !== viewer || login.owner.household !== household) login.owner = { viewer, household };
      }
      const changed = lastFingerprint !== undefined && lastFingerprint !== fingerprint;
      const cache = changed ? replaceCache(state.cache) : state.cache;
      if (changed) previousFingerprint = lastFingerprint;
      lastFingerprint = fingerprint;
      lastCheckedAt = now();
      // React can synchronously run a newly visible screen’s focus effect
      // inside publish. It must see a completed read, or it can put the
      // scene back into checking with no request left to wake it.
      pending = undefined;
      publish({
        ...state,
        cache,
        revision: Math.max(state.revision, login?.revision ?? 0) + (changed ? 1 : 0),
        receiptScope: login?.owner,
        status: 'ready',
        changedWhileChecking: false,
      });
    }).catch((error: unknown) => {
      if (pending?.controller !== controller) return;
      pending = undefined;
      // The other request may still have pages left when this one refuses access.
      if (error instanceof FinancialAccessDenied) controller.abort();
      // A confirmed denial retires the prior scenes and their query cache.
      // The same household may be verified again after MFA. Do not let the
      // old revision or an earlier account handoff cross that gap.
      if (error instanceof FinancialAccessDenied && lastFingerprint !== undefined) {
        lastFingerprint = previousFingerprint = undefined;
        publish({
          ...state, status: 'unavailable', changedWhileChecking: true,
          cache: replaceCache(state.cache), revision: state.revision + 1, setupScope: {},
        });
        return;
      }
      publish({ ...state, status: 'unavailable' });
    }).finally(() => {
      clearTimeout(timer);
      clearTimeout(check.recoveryTimer);
    });
    const check: PendingAccessCheck = { controller, result };
    pending = check;
    if (mustBlock || state.status === 'unavailable') markChecking(check);
    return result;
  }

  function retirePendingCheck() {
    const previous = pending;
    pending = undefined;
    previous?.controller.abort();
  }

  return {
    getSnapshot: () => state,
    waitForSessionVerification() {
      // Token renewal pauses membership reads but retains the same cache.
      // Offer exits during a slow renewal without starting a household read.
      const timer = setTimeout(() => {
        if (!active && !pending && state.status === 'checking') {
          publish({ ...state, status: 'checking-slow' });
        }
      }, CHECK_RECOVERY_MS);
      return () => clearTimeout(timer);
    },
    reviewRecoveryExit(scope: object, action: SignInStatus) {
      if (!isAccessRecovery(state.status) || state.recoveryExit?.scope === scope) return null;
      const review = { scope, action, phase: 'confirm' } as const;
      publish({ ...state, recoveryExit: review });
      return review;
    },
    beginRecoveryExit(review: AccountRecoveryExit) {
      // A successful access check can leave a review on screen. Accept only
      // that exact decision, including after a scope or lifecycle change.
      if (state.recoveryExit !== review || review.phase === 'pending') return null;
      const request = { ...review, phase: 'pending' } as const;
      publish({ ...state, recoveryExit: request });
      return request;
    },
    failRecoveryExit(request: AccountRecoveryExit) {
      if (state.recoveryExit === request) publish({ ...state, recoveryExit: { ...request, phase: 'failed' } });
    },
    cancelRecoveryExit(review: AccountRecoveryExit) {
      if (state.recoveryExit === review && review.phase !== 'pending') publish({ ...state, recoveryExit: null });
    },
    attachReceipts() {
      // Backgrounding pauses reads. Replacing the monitor also retires its
      // write callbacks, even if the same login later returns from MFA.
      acceptingReceipts = true;
      return () => { acceptingReceipts = false; };
    },
    canUseReceipt(setup: object, owner: object | undefined, action: 'read' | 'confirm') {
      return acceptingReceipts && lastFingerprint !== undefined &&
        state.setupScope === setup && state.receiptScope === owner &&
        (action === 'confirm' || (active && state.status === 'ready'));
    },
    verifiedScope: () => state.status === 'ready' ? lastFingerprint : undefined,
    lastVerifiedHousehold: () => lastFingerprint === undefined ? undefined : (JSON.parse(lastFingerprint) as [string])[0],
    isSoloOwnerWithNoAccounts(viewer: string, householdId: string) {
      if (state.status !== 'ready' || !lastFingerprint) return false;
      const [household, members, accounts] = JSON.parse(lastFingerprint) as [string, [string, string][], unknown[]];
      return household === householdId && members.length === 1 && members[0]?.[0] === viewer &&
        members[0]?.[1] === 'owner' && accounts.length === 0;
    },
    possibleOwnAccountAddition({ revision, viewer, householdId }: Pick<AccountRecordingReceipt, 'viewer' | 'householdId' | 'revision'>) {
      return state.status === 'ready' && state.revision === revision + 1 && Boolean(previousFingerprint && lastFingerprint &&
        addedOwnAccount(previousFingerprint, lastFingerprint, viewer, householdId));
    },
    verifiedAccountAdded({ revision, accountId, viewer, householdId }: AccountRecordingReceipt) {
      return state.revision === revision + 1 && Boolean(accountId && previousFingerprint && lastFingerprint &&
        addedOwnAccount(previousFingerprint, lastFingerprint, viewer, householdId, accountId));
    },
    verifiedLastAccountRemoved({ revision, accountId, viewer, householdId }: AccountAccessReceipt) {
      return state.revision === revision + 1 && Boolean(accountId && previousFingerprint && lastFingerprint &&
        addedOwnAccount(lastFingerprint, previousFingerprint, viewer, householdId, accountId, true));
    },
    async verifyAfterReturn({ repeatAfterRotation = false } = {}) {
      // An earlier query may have started before the editor saved the account.
      const priorRevision = state.revision;
      if (pending) await pending.result;
      if (repeatAfterRotation || state.revision === priorRevision) await verify();
    },
    verifyAfterMembershipChange() {
      // A confirmed change makes any in-flight membership snapshot stale.
      // Foreground or credential readiness still owns reactivation.
      if (!active) return Promise.resolve();
      retirePendingCheck();
      return verify({ block: true });
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    activate() {
      if (active) return Promise.resolve();
      active = true;
      return verify({ block: true });
    },
    pause() {
      const recovering = state.status === 'unavailable' || state.status === 'retrying';
      const recoveryExit = state.recoveryExit?.phase === 'confirm' ? null : state.recoveryExit;
      const retireReview = isAccessRecovery(state.status) || recoveryExit !== state.recoveryExit;
      const recoveryGeneration = active && retireReview ? state.recoveryGeneration + 1 : state.recoveryGeneration;
      active = false;
      retirePendingCheck();
      // An interrupted recovery can still offer exits at the next activation.
      // Retire its confirmation even when pause and resume render together.
      publish({ ...state, status: recovering ? 'unavailable' : 'checking', recoveryExit, recoveryGeneration });
    },
    verify,
  };
}

// Acknowledgements live only in the current route. Resolve the name and
// visibility from the latest verified account read after a cache rotation.
type AccountOutcomeTarget = {
  accountId: string;
  householdId: string;
  viewer: string;
  revision: number;
};

export type AccountAccessReceipt = AccountOutcomeTarget & { sessionScope: object };
export type AccountRecordingReceipt = AccountAccessReceipt;

export type TransactionMoveRecovery = {
  reader: object;
  accessRevision: number;
  householdId: string;
  request: ReviewedManualTransactionMove;
  status: 'sending' | 'checking' | 'unconfirmed' | 'confirmed' | 'recovered' | 'retired';
  retrying: boolean;
};

/** Multiple editors in the same session and household share each move attempt. */
export function createTransactionMoveRecovery() {
  const pending = new Map<string, TransactionMoveRecovery>();
  const listeners = new Set<() => void>();
  let retired = false;
  const read = (id: string) => pending.get(id) ?? null;
  return {
    read,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    replace(id: string, expected: TransactionMoveRecovery | null, next: TransactionMoveRecovery | null) {
      if (retired || read(id) !== expected) return false;
      if (next) pending.set(id, next);
      else pending.delete(id);
      for (const listener of listeners) listener();
      return true;
    },
    retire() {
      retired = true;
      pending.clear();
      for (const listener of listeners) listener();
      listeners.clear();
    },
  };
}

/** Hide pending moves during access checks while allowing an in-flight result to settle. */
export function verifiedTransactionMoveRecovery(store: ReturnType<typeof createTransactionMoveRecovery>, isVerified: () => boolean) {
  return {
    subscribe: store.subscribe,
    read: (id: string) => isVerified() ? store.read(id) : null,
    replace(id: string, expected: TransactionMoveRecovery | null, next: TransactionMoveRecovery | null) {
      const completing = (expected?.status === 'sending' || expected?.status === 'checking') &&
        next?.status !== 'sending' && next?.status !== 'checking';
      return (isVerified() || completing) && store.replace(id, expected, next);
    },
  };
}

type StatementSetupScope = Omit<AccountAccessReceipt, 'accountId'> & { originatingRoute: string };
export type StatementDestinationSuggestion = StatementSetupScope & { accountId: string; destinationIdentity: string };
type SimplefinAccountContinuation = StatementSetupScope & {
  account: SimplefinPreviewAccount; snapshot: SimplefinSnapshot; accountId: string; release: () => void;
  submittedSourcePositions?: ReadonlyMap<string, ReadonlySet<number>>;
};
export type StatementAccountSuggestion = StatementSetupScope & { type?: 'depository' | 'credit'; currency: string };

function createStatementSuggestion<T extends StatementSetupScope>() {
  let pending: T | undefined;
  return {
    remember(suggestion: T) { pending = suggestion; },
    clear(originatingRoute: string) {
      if (pending?.originatingRoute === originatingRoute) pending = undefined;
    },
    take(originatingRoute: string | undefined, viewer: string, householdId: string, revision: number, sessionScope: object) {
      const suggestion = pending;
      pending = undefined;
      if (suggestion && suggestion.originatingRoute === originatingRoute && suggestion.viewer === viewer &&
          suggestion.householdId === householdId && suggestion.revision === revision && suggestion.sessionScope === sessionScope) {
        return suggestion;
      }
    },
  };
}

/** One in-memory hint in each direction between Import and an account route. */
export function createStatementDestinationSetup() {
  return {
    ...createStatementSuggestion<StatementDestinationSuggestion>(),
    accountCreation: createStatementSuggestion<StatementAccountSuggestion>(),
  };
}

export type AccountOutcome = AccountOutcomeTarget & (
  | { kind: 'recovery' }
  | { kind: 'merge'; moved: number; archived: number; verifiedBalances: number; bank: 'disconnected' | 'pending' | null }
);

export function verifiedOutcomeAccount<T extends AccountAccess & { deleted_at: string | null; merged_into_account_id: string | null }>(
  outcome: AccountOutcome | AccountRecordingReceipt | null, accounts: readonly T[] | undefined, viewer: string | undefined, revision: number,
) {
  if (!outcome || outcome.viewer !== viewer || revision < outcome.revision || revision > outcome.revision + 1) return;
  return accounts?.find((row) => row.id === outcome.accountId && row.household_id === outcome.householdId &&
    row.owner_user_id === viewer && !row.deleted_at && !row.merged_into_account_id &&
    (!('kind' in outcome) || outcome.kind !== 'recovery' || row.visibility === 'private'));
}

// Confirmation of a previous write is separate from any draft, selected file,
// preview or approval. Each route owns its own in-memory acknowledgments.
type DeferredCreation = {
  accountId: string;
  scope: AccountCreationScope;
  attempt: AccountCreationAttempt;
  transferSetup?: string;
  activityReturn?: string;
};

type AccountConfirmations = {
  saved?: { form: string; recording: AccountRecordingReceipt | null; handled: boolean; creation?: DeferredCreation };
  outcome?: AccountOutcome | null;
  posting?: { viewer: string; householdId: string; sessionScope: object; route: string; requestId: string };
};

/** The account list can change between a successful write and its invalidation.
 * The route and authenticated reader each own a separate instance. */
export function createAccountFormReceipt(
  confirmations: AccountConfirmations = {},
  mayUse: (action: 'read' | 'confirm') => boolean = () => true,
) {
  let statementAccountOrigin = false;
  let statement: {
    viewer: string; household: string; revision: number; scope: string; draft: CsvAccountSetup;
  } | null = null;
  let simplefin: SimplefinAccountContinuation | null = null;
  function clearSimplefin(continuation = simplefin) {
    if (!continuation || simplefin !== continuation) return;
    simplefin = null;
    continuation.release();
    if (!continuation.accountId) for (const listener of listeners) listener();
  }
  const listeners = new Set<() => void>();
  let creating: object | undefined;
  function storeCompletion(form: string, recording?: AccountRecordingReceipt, creation?: DeferredCreation) {
    if (!mayUse('confirm') || confirmations.saved?.form === form) return;
    creating = undefined;
    confirmations.saved = { form, recording: recording ?? null, handled: false, creation };
    for (const listener of listeners) listener();
  }
  return {
    getSnapshot: () => mayUse('read') ? confirmations.saved?.form ?? null : null,
    getRecording: () => mayUse('read') ? confirmations.saved?.recording ?? null : null,
    hasStatementAccountOrigin: () => statementAccountOrigin,
    markStatementAccountOrigin() { statementAccountOrigin = true; },
    rememberStatement(viewer: string, household: string, revision: number, scope: string | undefined, draft: CsvAccountSetup | null) {
      statement = scope && draft ? { viewer, household, revision, scope, draft } : null;
    },
    statementAfterSetup(viewer: string, household: string, revision: number, scope: string | undefined) {
      if (!statement || !scope || statement.viewer !== viewer || statement.household !== household ||
          statement.revision + 1 !== revision || !addedOwnAccount(statement.scope, scope, viewer, household)) return;
      return statement.draft;
    },
    async settleStatement<Cache>(monitor: ReturnType<typeof createAccountAccessMonitor<Cache>>) {
      const draft = statement;
      if (!draft) return;
      if (draft.revision === monitor.getSnapshot().revision) {
        // The original screen can regain focus while a slow access read is
        // still in flight. Keep its file until the next scene can restore it.
        await monitor.verifyAfterReturn();
        const current = monitor.getSnapshot();
        if (current.status !== 'ready' || current.revision !== draft.revision) return;
      }
      if (statement === draft) statement = null;
    },
    clearStatement() { statement = null; },
    rememberSimplefin(continuation: SimplefinAccountContinuation) {
      clearSimplefin();
      simplefin = continuation;
    },
    checkingSimplefin(viewer: string | undefined, householdId: string | undefined, sessionScope: object,
      route: string, revision: number) {
      return !!simplefin && !simplefin.accountId && simplefin.viewer === viewer && simplefin.householdId === householdId &&
        simplefin.sessionScope === sessionScope && simplefin.originatingRoute === route && simplefin.revision + 1 === revision;
    },
    confirmSimplefin(continuation: SimplefinAccountContinuation, accountId: string) {
      if (!accountId || continuation !== simplefin || continuation.accountId) return;
      continuation.accountId = accountId;
      for (const listener of listeners) listener();
    },
    simplefinAfterSetup(viewer: string, householdId: string, sessionScope: object, route: string,
      monitor: Pick<ReturnType<typeof createAccountAccessMonitor<unknown>>, 'verifiedScope' | 'verifiedAccountAdded'>) {
      if (!simplefin?.accountId || simplefin.viewer !== viewer || simplefin.householdId !== householdId ||
          simplefin.sessionScope !== sessionScope || simplefin.originatingRoute !== route ||
          !monitor.verifiedScope() || !monitor.verifiedAccountAdded(simplefin)) return;
      return simplefin;
    },
    clearSimplefin,
    rememberSimplefinPosting(viewer: string, householdId: string, sessionScope: object, route: string, requestId: string) {
      if (mayUse('read')) confirmations.posting = { viewer, householdId, sessionScope, route, requestId };
    },
    pendingSimplefinPosting(viewer: string, householdId: string, sessionScope: object, route: string) {
      const posting = confirmations.posting;
      return mayUse('read') && posting?.viewer === viewer && posting.householdId === householdId &&
        posting.sessionScope === sessionScope && posting.route === route ? posting.requestId : null;
    },
    retireSimplefinPostingOutsideScope(viewer: string | undefined, householdId: string | undefined, sessionScope: object,
      route: string, verifiedScope: string | undefined) {
      const posting = confirmations.posting;
      if (!posting || !mayUse('read')) return;
      let verifiedHousehold: unknown;
      if (verifiedScope) {
        try { [verifiedHousehold] = JSON.parse(verifiedScope) as [unknown]; } catch { /* No verified household. */ }
      }
      if (posting.sessionScope !== sessionScope || posting.route !== route ||
          (viewer !== undefined && posting.viewer !== viewer) || (householdId !== undefined && posting.householdId !== householdId) ||
          (typeof verifiedHousehold === 'string' && posting.householdId !== verifiedHousehold)) {
        delete confirmations.posting;
      }
    },
    clearSimplefinPosting(requestId: string) {
      if (mayUse('read') && confirmations.posting?.requestId === requestId) delete confirmations.posting;
    },
    getOutcome: () => mayUse('read') ? confirmations.outcome ?? null : null,
    report(next: AccountOutcome | null) {
      if (!mayUse(next ? 'confirm' : 'read') || next === confirmations.outcome) return;
      confirmations.outcome = next;
      for (const listener of listeners) listener();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    // Bind the callback when the write starts. The mutation's options can
    // change and Activity can disconnect the form before the reply arrives.
    beginCreation<Cache>(form: string, monitor: ReturnType<typeof createAccountAccessMonitor<Cache>>, viewer: string, sessionScope: object) {
      if (!mayUse('read')) return;
      const revision = monitor.getSnapshot().revision;
      const token = {};
      creating = token;
      return (account: Pick<AccountAccess, 'id' | 'owner_user_id' | 'household_id'>,
        scope: AccountCreationScope, attempt: AccountCreationAttempt,
        setup?: { transferSetup?: string; recordActivity?: { activityReturn?: string } }) => {
        const { id: accountId } = account;
        const { viewerId, householdId } = scope;
        if (creating !== token || !accountId || viewerId !== viewer || monitor.lastVerifiedHousehold() !== householdId ||
            account.owner_user_id !== viewer || account.household_id !== householdId) return;
        const target = { accountId, viewer, householdId, revision, sessionScope };
        // A remounted editor may already have a different draft. The only
        // rotation that can finish it is this exact account's addition.
        if (monitor.getSnapshot().revision !== revision && !monitor.verifiedAccountAdded(target)) return;
        storeCompletion(form, setup?.recordActivity ? target : undefined, {
          accountId, scope: { viewerId, householdId }, attempt: { requestId: attempt.requestId, expiresAt: attempt.expiresAt },
          transferSetup: setup?.transferSetup, activityReturn: setup?.recordActivity?.activityReturn,
        });
      };
    },
    takeCreation(form: string) {
      const saved = confirmations.saved;
      if (!mayUse('read') || !saved?.creation || saved.form !== form || saved.handled) return;
      const creation = saved.creation;
      delete saved.creation;
      return creation;
    },
    complete(form: string, recording?: AccountRecordingReceipt) { storeCompletion(form, recording); },
    take(form: string) {
      const saved = confirmations.saved;
      if (!mayUse('read') || !saved || saved.creation || saved.handled || form !== saved.form) return false;
      saved.handled = true;
      return true;
    },
  };
}
