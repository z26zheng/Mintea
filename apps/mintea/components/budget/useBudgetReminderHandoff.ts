import { useLayoutEffect } from 'react';
import {
  isBudgetCategory, resolveBudgetReminderTarget, type BudgetIrregularTargetRow, type BudgetReminderTarget, type CategoryTreeNode,
} from '@mintea/core';

type FreshRead<T> = (options: { throwOnError: true }) => Promise<{
  data: T | undefined;
  isSuccess: boolean;
  isPaused: boolean;
}>;

const unavailable = 'Could not open this Budget reminder. Refresh Alerts and try again.';
const changed = 'This Budget target changed or is no longer available. Refresh Alerts for current reminders.';

export function useBudgetReminderHandoff({
  requested, link, focused, accessReady, profileError, blocked, hasChildDraft, viewerId, householdId,
  readProfile, readCategories, readTargets, open, clear, report,
}: {
  requested: boolean;
  link: BudgetReminderTarget | null;
  focused: boolean;
  accessReady: boolean;
  profileError: boolean;
  blocked: boolean;
  hasChildDraft: () => boolean;
  viewerId: string | undefined;
  householdId: string;
  readProfile: FreshRead<{ id: string; household_id: string }>;
  readCategories: FreshRead<CategoryTreeNode[]>;
  readTargets: FreshRead<BudgetIrregularTargetRow[]>;
  open: (target: BudgetIrregularTargetRow) => void;
  clear: () => void;
  report: (message?: string) => void;
}) {
  // Retire the previous link during commit, before its async read can apply to
  // a new route, editor or viewer.
  useLayoutEffect(() => {
    if (!requested || !focused) return;
    if (!link || profileError) {
      report(unavailable);
      clear();
      return;
    }
    if (!accessReady || blocked || hasChildDraft()) return;
    let active = true;
    report();
    const stillCurrent = () => active && !hasChildDraft();
    const fail = (message: string) => {
      if (!stillCurrent()) return;
      report(message);
      clear();
    };
    void Promise.all([
      readProfile({ throwOnError: true }), readCategories({ throwOnError: true }), readTargets({ throwOnError: true }),
    ]).then(([profile, categories, targets]) => {
      if (!stillCurrent()) return;
      if ([profile, categories, targets].some((result) => !result.isSuccess || result.isPaused) ||
          profile.data?.id !== viewerId || profile.data?.household_id !== householdId || !categories.data || !targets.data) {
        fail(unavailable);
        return;
      }
      const eligibleIds = new Set(categories.data
        .filter((group) => group.household_id === householdId)
        .flatMap((group) => group.categories
          .filter((category) => category.household_id === householdId && isBudgetCategory(category, group.type))
          .map((category) => category.id)));
      const target = resolveBudgetReminderTarget(link, householdId, targets.data, eligibleIds);
      if (!target) {
        fail(changed);
        return;
      }
      open(target);
      clear();
    }).catch(() => fail(unavailable));
    return () => { active = false; };
  }, [accessReady, blocked, clear, focused, hasChildDraft, householdId, link, open, profileError,
    readCategories, readProfile, readTargets, report, requested, viewerId]);
}
