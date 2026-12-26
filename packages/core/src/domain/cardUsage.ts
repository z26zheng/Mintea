import type { AccountRow, BankConnection } from '../types/database';

export const CARD_BALANCE_MAX_AGE_DAYS = 5;
const DAY_MS = 86_400_000;

type Scope = { householdId: string; readerId: string };
type CardAccount = Pick<AccountRow,
  'id' | 'name' | 'type' | 'is_asset' | 'is_hidden' | 'deleted_at' | 'merged_into_account_id' |
  'currency' | 'household_id' | 'owner_user_id' | 'visibility' | 'is_manual' | 'plaid_item_id' |
  'current_balance_cents' | 'limit_cents'>;

export type CardBalanceObservation = { accountId: string; date: string; balanceCents: string; currency: string | null };
export type CardUsageConnection = Pick<BankConnection, 'id' | 'household_id' | 'owner_user_id' | 'status' | 'consent_expires_at'>;

export function visibleCreditCards<Account extends CardAccount>(accounts: readonly Account[], scope: Scope) {
  return accounts.filter((account) => account.type === 'credit' && !account.is_asset &&
    !account.is_hidden && account.deleted_at === null && !account.merged_into_account_id &&
    account.household_id === scope.householdId && (account.owner_user_id === scope.readerId || account.visibility === 'family'));
}

export function hasCardLimit(card: Pick<CardAccount, 'limit_cents'>): card is typeof card & { limit_cents: number } {
  return card.limit_cents !== null && Number.isSafeInteger(card.limit_cents) && card.limit_cents > 0;
}

type CardUsage = {
  id: string;
  name: string;
  manual: boolean;
} & (
  | { state: 'missing-limit' }
  | { state: 'unverified-balance' }
  | { state: 'unavailable-connection' }
  | { state: 'stale-balance'; date: string }
  | { state: 'included'; date: string; owedCents: bigint; limitCents: bigint; creditCents: bigint; excessCents: bigint }
);

function isoDay(value: string) {
  const time = Date.parse(value + 'T00:00:00Z');
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value ? time : NaN;
}

function classifyCard(
  card: CardAccount, currency: string, observation: CardBalanceObservation | undefined,
  connection: CardUsageConnection | undefined, today: string, now: number,
): CardUsage {
  const identity = { id: card.id, name: card.name, manual: card.is_manual };
  if (!hasCardLimit(card)) return { ...identity, state: 'missing-limit' };

  const connectionReady = card.is_manual ? card.plaid_item_id === null : connection?.status === 'good' &&
    connection.owner_user_id === card.owner_user_id && connection.household_id === card.household_id &&
    (connection.consent_expires_at === null || Date.parse(connection.consent_expires_at) > now);
  if (!connectionReady) {
    return { ...identity, state: 'unavailable-connection' };
  }

  const age = observation ? (isoDay(today) - isoDay(observation.date)) / DAY_MS : NaN;
  if (!observation || !(age >= 0) || observation.currency !== currency ||
      !Number.isSafeInteger(card.current_balance_cents) || observation.balanceCents !== String(card.current_balance_cents)) {
    return { ...identity, state: 'unverified-balance' };
  }
  if (age >= CARD_BALANCE_MAX_AGE_DAYS) return { ...identity, state: 'stale-balance', date: observation.date };

  const balance = BigInt(card.current_balance_cents);
  const limitCents = BigInt(card.limit_cents);
  const owedCents = balance < 0n ? -balance : 0n;
  return {
    ...identity, state: 'included', date: observation.date, owedCents, limitCents,
    creditCents: balance > 0n ? balance : 0n,
    excessCents: owedCents > limitCents ? owedCents - limitCents : 0n,
  };
}

export function summarizeCardUsage({
  accounts, scope, balances, connections, today, now,
}: {
  accounts: readonly CardAccount[];
  scope: Scope;
  balances: readonly CardBalanceObservation[];
  connections: readonly CardUsageConnection[];
  today: string;
  now: number;
}) {
  const balanceById = new Map(balances.map((balance) => [balance.accountId, balance]));
  const connectionById = new Map(connections.map((connection) => [connection.id, connection]));
  const groups = new Map<string, CardUsage[]>();
  for (const card of visibleCreditCards(accounts, scope)) {
    const currency = card.currency.trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(currency)) continue;
    const cards = groups.get(currency) ?? [];
    cards.push(classifyCard(card, currency, balanceById.get(card.id),
      card.plaid_item_id ? connectionById.get(card.plaid_item_id) : undefined, today, now));
    groups.set(currency, cards);
  }
  return [...groups].sort(([a], [b]) => a.localeCompare(b)).map(([currency, cards]) => {
    const included = cards.filter((card) => card.state === 'included');
    const dates = included.map(({ date }) => date).sort();
    return {
      currency, cards, included: included.length,
      missingLimit: cards.filter(({ state }) => state === 'missing-limit').length,
      oldest: dates[0], newest: dates.at(-1),
      owedCents: included.reduce((total, card) => total + card.owedCents, 0n),
      limitCents: included.reduce((total, card) => total + card.limitCents, 0n),
      creditCents: included.reduce((total, card) => total + card.creditCents, 0n),
      excessCents: included.reduce((total, card) => total + card.excessCents, 0n),
      overLimit: included.filter(({ excessCents }) => excessCents > 0n).length,
    };
  });
}

/** Round to a tenth of a percent without losing precision in large totals. */
export function formatCardUsage(owedCents: bigint, limitCents: bigint): string {
  const tenths = (owedCents * 1_000n + limitCents / 2n) / limitCents;
  if (tenths === 0n && owedCents > 0n) return '<0.1%';
  if (tenths === 1_000n && owedCents !== limitCents) return owedCents > limitCents ? '>100%' : '<100%';
  const decimal = tenths % 10n;
  return `${tenths / 10n}${decimal ? `.${decimal}` : ''}%`;
}

/** Floor the target balance to the last cent at or below the chosen ratio. */
export function estimateCardUsagePayment(owedCents: bigint, limitCents: bigint, targetPercent: number) {
  if (owedCents < 0n || limitCents <= 0n || !Number.isInteger(targetPercent) || targetPercent < 0 || targetPercent > 100) return null;
  const targetBalance = limitCents * BigInt(targetPercent) / 100n;
  const remainingCents = owedCents < targetBalance ? owedCents : targetBalance;
  return { paymentCents: owedCents - remainingCents, remainingCents };
}
