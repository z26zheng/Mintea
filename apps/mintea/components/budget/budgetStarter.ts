type BudgetRead = { isSuccess: boolean; isPaused: boolean; isFetching: boolean };

export function showBudgetStarter(reads: readonly BudgetRead[], {
  verified, currentMonth, partialActivity, hasLimits,
}: {
  verified: boolean;
  currentMonth: boolean;
  partialActivity: boolean;
  hasLimits: boolean;
}) {
  return verified && currentMonth && !partialActivity && !hasLimits &&
    reads.every((read) => read.isSuccess && !read.isPaused && !read.isFetching);
}
