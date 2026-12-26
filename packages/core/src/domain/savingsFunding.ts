import type { SavingsGoal } from './planning';

export type SavingsAccountFunding = {
  accountId: string | null;
  accountName: string | null;
  status: 'available' | 'account-unavailable' | 'balance-unavailable';
  allocatedCents: number | null;
  observedOn: string | null;
  basis: 'recorded' | 'cash-available' | null;
};

export type SavingsFundingChoice = {
  id: string;
  name: string;
  shared: boolean;
  assignedGoalId: string | null;
};

/** Keep the manual record and live funding mutually exclusive. */
export function savingsGoalForProjection<T extends SavingsGoal>(goal: T, funding?: SavingsAccountFunding): T | null {
  if (!funding) return goal;
  if (funding.status !== 'available' || funding.allocatedCents === null ||
      !Number.isSafeInteger(funding.allocatedCents) || funding.allocatedCents < 0) return null;
  return { ...goal, savedCents: Math.min(goal.targetCents, funding.allocatedCents) };
}
