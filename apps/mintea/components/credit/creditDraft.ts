import type { CreditBureau, CreditJournal, CreditModel } from '@mintea/core';

export type ScoreFields = { bureau: CreditBureau | null; model: CreditModel | null; date: string; score: string };
export type CreditManualDraft =
  | { kind: 'score'; fields: ScoreFields; original: { id: string; revision: number } | null }
  | { kind: 'review'; bureau: CreditBureau; date: string; revision: number };

const MAX_TAB_PAUSE_MS = 120_000;

/** One route-local manual draft. Only a fresh read can restore it after a tab pause. */
export function createCreditDraft() {
  let candidate: { draft: CreditManualDraft; monitor: object; revision: number } | null = null;
  let held: { expires: number; current: () => boolean; stop: () => void } | null = null;

  function clear() {
    held?.stop();
    held = null;
    candidate = null;
  }

  return {
    clear,
    remember(draft: CreditManualDraft, monitor: object, revision: number) {
      clear();
      candidate = { draft, monitor, revision };
    },
    hold(monitor: object, revision: number, current: () => boolean, watch: (discard: () => void) => () => void) {
      if (!candidate) return;
      if (candidate.monitor !== monitor || candidate.revision !== revision) { clear(); return; }
      // A second hide while a return read is pending invalidates that read's claim.
      if (held) { held = { ...held, current }; return; }
      const timer = setTimeout(clear, MAX_TAB_PAUSE_MS);
      const unwatch = watch(clear);
      held = { expires: performance.now() + MAX_TAB_PAUSE_MS, current, stop: () => { clearTimeout(timer); unwatch(); } };
    },
    prepareRestore() {
      const pause = held;
      if (!pause) return undefined;
      return (journal: CreditJournal) => {
        if (!candidate || held !== pause) return null;
        const { draft } = candidate;
        const original = draft.kind === 'score' ? draft.original : null;
        const stillMatches = draft.kind === 'review'
          ? (journal.reviewRevisions[draft.bureau] ?? 0) === draft.revision
          : !original || journal.entries.some(({ id, revision }) => id === original.id && revision === original.revision);
        const restored = stillMatches && performance.now() < pause.expires && pause.current() ? candidate : null;
        clear();
        candidate = restored;
        return restored?.draft ?? null;
      };
    },
  };
}
