export type BudgetPurchaseScope = {
  userId: string;
  householdId: string;
  today: string;
  timezone: string;
};

type Scope = BudgetPurchaseScope & { currency: string };
type Request = object;
type PendingPurchase = { request: Request; owner: object; scope: Scope; amountCents: number; stagedAt: number };

const lifetime = 2 * 60 * 1000;
const listeners = new Set<() => void>();
let pending: PendingPurchase | null = null;
let expiry: ReturnType<typeof setTimeout> | undefined;

export function subscribeBudgetPurchase(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

// Subscribers see an opaque request until Plan verifies its household calendar.
export function budgetPurchaseRequest() {
  return pending?.request ?? null;
}

export function discardBudgetPurchase(request: Request) {
  if (pending?.request !== request) return;
  pending = null;
  clearTimeout(expiry);
  listeners.forEach((listener) => listener());
}

export function stageBudgetPurchase(owner: object, scope: Scope, amountCents: number) {
  if (!Number.isSafeInteger(amountCents) || amountCents <= 0) return false;
  const request = {};
  pending = { request, owner, scope: { ...scope }, amountCents, stagedAt: Date.now() };
  clearTimeout(expiry);
  expiry = setTimeout(() => discardBudgetPurchase(request), lifetime);
  listeners.forEach((listener) => listener());
  return true;
}

export function ownsBudgetPurchase(request: Request, owner: object) {
  if (pending?.request !== request || pending.owner !== owner) return false;
  const age = Date.now() - pending.stagedAt;
  return age >= 0 && age < lifetime;
}

export function readBudgetPurchase(request: Request, owner: object, scope: BudgetPurchaseScope) {
  if (!pending || !ownsBudgetPurchase(request, owner) ||
      pending.scope.userId !== scope.userId || pending.scope.householdId !== scope.householdId ||
      pending.scope.today !== scope.today || pending.scope.timezone !== scope.timezone) return null;
  return { amountCents: pending.amountCents, currency: pending.scope.currency };
}

export function takeBudgetPurchase(request: Request, owner: object, scope: Scope) {
  const purchase = readBudgetPurchase(request, owner, scope);
  if (purchase?.currency !== scope.currency) return null;
  discardBudgetPurchase(request);
  return purchase.amountCents;
}
