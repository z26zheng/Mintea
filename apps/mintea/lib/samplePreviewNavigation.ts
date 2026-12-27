import { createSampleEdits, sampleLimits, sampleRows, sampleStoryEdits, type SampleEdits } from './sample';

export const previewPages = {
  overview: 'Overview', budget: 'June budget', bills: 'Upcoming bills', goal: 'Savings goal',
  accounts: 'Accounts', activity: 'June activity', review: 'Review a transaction', report: 'June cash flow',
};
export type PreviewPage = keyof typeof previewPages;
type PreviewParams = { section?: unknown; entry?: unknown; limit?: unknown; monthly?: unknown; basket?: unknown; paid?: unknown };
type Route = { name: string; key: string; params?: Readonly<object> | undefined };

export function previewPanel({ section, entry, limit }: PreviewParams) {
  const page = typeof section === 'string' && Object.hasOwn(previewPages, section) ? section as PreviewPage : 'overview';
  return {
    page,
    entry: page === 'review' && typeof entry === 'string' && sampleRows().some(({ id }) => id === entry) ? entry : '1',
    limit: page === 'budget' && typeof limit === 'string' && sampleLimits.some(({ category }) => category === limit) ? limit : null,
  };
}

export function previewStack(routes: readonly Route[], key: string) {
  const current = routes.findIndex((route) => route.key === key);
  let start = current;
  while (start > 0 && routes[start - 1]?.name === 'preview') start--;
  return { anchor: routes[start]?.key ?? key, previous: current > start ? routes[current - 1] : undefined };
}

type Notice = { page: PreviewPage; text: string };
type SampleState = { edits: SampleEdits; revision: number; notice: Notice | null };
type BudgetOpener = { category: string } | 'unplanned';
type AccountOpener = { key: string; action: 'sign-in' | 'sign-up' };

function createSession(params: PreviewParams) {
  let snapshot: SampleState = { edits: sampleStoryEdits(params), revision: 0, notice: null };
  const listeners = new Set<() => void>();
  const budgetOpeners = new Map<string, BudgetOpener>();
  let accountOpener: AccountOpener | undefined;
  function write(next: SampleState) {
    snapshot = next;
    listeners.forEach((listener) => listener());
  }
  return {
    read: () => snapshot,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    update(edits: (current: SampleEdits) => SampleEdits) { write({ ...snapshot, edits: edits(snapshot.edits) }); },
    notify(notice: Notice | null) { if (notice || snapshot.notice) write({ ...snapshot, notice }); },
    rememberBudgetOpener(key: string, opener: BudgetOpener) { budgetOpeners.set(key, opener); },
    takeBudgetOpener(key: string) {
      const opener = budgetOpeners.get(key);
      budgetOpeners.delete(key);
      return opener;
    },
    takeAccountOpener(key: string) {
      if (accountOpener?.key !== key) return undefined;
      const { action } = accountOpener;
      accountOpener = undefined;
      return action;
    },
    reset(returnToAccountLink?: AccountOpener) {
      budgetOpeners.clear();
      accountOpener = returnToAccountLink;
      write({ edits: createSampleEdits(), revision: snapshot.revision + 1, notice: null });
    },
  };
}

// Expo retains stack entry keys in its in-memory browser history. The first
// entry identifies a demo visit, even if later panels unmount on Back.
const sessions = new Map<string, ReturnType<typeof createSession>>();

export function previewSession(anchor: string, params: PreviewParams) {
  let session = sessions.get(anchor);
  if (!session) {
    session = createSession(params);
    sessions.set(anchor, session);
  }
  return session;
}
