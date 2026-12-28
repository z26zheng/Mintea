// Dwolla Me-to-Me is two linked ACH transfers. Only the second, verified
// destination leg completes the user's request. Never follow provider links.
import { createDwollaSandboxAccess, sandboxMediaType as accept, sandboxOrigin as origin } from './dwollaAccess.mjs';
import type { ProcessorObservation, SourceAvailability, TransferIntent, TransferProcessor } from './processor.ts';

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
type Json = Record<string, unknown>;
type Requester = (url: string, init: RequestInit) => Promise<Response>;
type Options = { key: string; secret: string; request?: Requester; now?: () => number };
type FundingPair = {
  customerReference: string;
  source: { reference: string };
  destination: { reference: string };
};
type Routes = { customer: string; source: string; balance: string; destination: string };
type EnrollmentVerification =
  | { status: 'verified' }
  | { error: 'sandbox_bank_balance_scope_missing' | 'sandbox_funding_unverified' };
type DwollaSandboxProcessor = TransferProcessor & {
  verifyAccess: ReturnType<typeof createDwollaSandboxAccess>['verifyAccess'];
  verifyCustomer(customerReference: string): Promise<boolean>;
  verifyEnrollment(pair: FundingPair): Promise<EnrollmentVerification>;
};

class BankBalancePermissionError extends Error {}

function object(value: unknown): Json {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid response');
  return value as Json;
}
function recordId(value: unknown): value is string {
  return typeof value === 'string' && uuid.test(value);
}
function link(item: Json, relation: string): string | null {
  const relations = object(item._links);
  if (!Object.hasOwn(relations, relation)) return null;
  const href = object(relations[relation]).href;
  if (typeof href !== 'string') throw new Error('Missing resource');
  return href;
}
function fromLocation(url: string | null): string | null {
  const prefix = origin + '/transfers/';
  if (!url?.startsWith(prefix)) return null;
  const id = url.slice(prefix.length);
  return recordId(id) ? id : null;
}
function dollars(value: unknown): number | null {
  const amount = object(value);
  if (amount.currency !== 'USD' || typeof amount.value !== 'string') return null;
  const match = /^(0|[1-9][0-9]{0,12})(?:\.([0-9]{1,2}))?$/.exec(amount.value);
  if (!match) return null;
  return Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
}
function validIntent(intent: TransferIntent) {
  return intent.provider === 'dwolla-sandbox' && intent.currency === 'USD' &&
    [
      intent.id,
      intent.source.reference,
      intent.destination.reference,
      intent.customerReference,
      intent.source.verificationId,
      intent.destination.verificationId,
    ].every(recordId) &&
    intent.source.reference !== intent.destination.reference &&
    intent.source.verificationId !== intent.destination.verificationId &&
    Number.isSafeInteger(intent.amountCents) && intent.amountCents >= 1 && intent.amountCents <= 100000 &&
    Number.isSafeInteger(intent.reserveCents) && intent.reserveCents >= 2500 && intent.reserveCents <= 10000000;
}
function matchesBankLeg(
  transfer: Json,
  bankSide: 'source' | 'destination',
  bank: string,
  { customer, balance }: Routes,
) {
  const balanceSide = bankSide === 'source' ? 'destination' : 'source';
  const bankParty = link(transfer, bankSide);
  const bankFunding = link(transfer, bankSide + '-funding-source');
  const balanceFunding = link(transfer, balanceSide + '-funding-source');
  if (
    link(transfer, balanceSide) !== customer ||
    (balanceFunding !== null && balanceFunding !== balance)
  ) return false;

  // The Transfers reference uses customer party links plus separate funding
  // links. The Me-to-Me examples also show a direct bank link and the
  // customer's implicit balance. Validate any explicit link in either shape.
  if (bankParty === customer) {
    return bankFunding === bank && balanceFunding === balance;
  }
  return bankParty === bank && (bankFunding === null || bankFunding === bank);
}
function matchesDebit(
  debit: Json,
  id: string,
  intent: TransferIntent,
  routes: Routes,
) {
  const next = link(debit, 'funded-transfer');
  const nextId = fromLocation(next);
  return debit.id === id &&
    link(debit, 'self') === origin + '/transfers/' + id &&
    debit.correlationId === intent.id &&
    matchesBankLeg(debit, 'source', routes.source, routes) &&
    link(debit, 'funding-transfer') === null &&
    (next === null || (nextId !== null && nextId !== id)) &&
    dollars(debit.amount) === intent.amountCents;
}
function matchesCredit(
  credit: Json,
  id: string,
  debitId: string,
  intent: TransferIntent,
  routes: Routes,
) {
  return id !== debitId && credit.id === id &&
    link(credit, 'self') === origin + '/transfers/' + id &&
    matchesBankLeg(credit, 'destination', routes.destination, routes) &&
    link(credit, 'funding-transfer') === origin + '/transfers/' + debitId &&
    link(credit, 'funded-transfer') === null &&
    dollars(credit.amount) === intent.amountCents &&
    (credit.correlationId == null || credit.correlationId === intent.id);
}
function pendingDebit(id: string, linkedCreditSeen: boolean): ProcessorObservation {
  return linkedCreditSeen
    ? { state: 'pending', transferId: id, linkedCreditSeen: true }
    : { state: 'pending', transferId: id };
}
function linkedLegConflict(id: string): ProcessorObservation {
  return { state: 'unknown', transferId: id, linkedCreditSeen: true, requiresReview: true };
}
function checkBank(entries: Json[], id: string, bankType: string, customer: string) {
  const matches = entries.filter((v) => v.id === id);
  if (matches.length !== 1) throw new Error('Funding source unavailable');
  const bank = matches[0];
  const owner = link(bank, 'customer');
  if (
    (owner !== null && owner !== customer) || link(bank, 'self') !== origin + '/funding-sources/' + id ||
    bank.type !== 'bank' || bank.bankAccountType !== bankType || bank.removed !== false ||
    bank.status !== 'verified' || !Array.isArray(bank.channels) || !bank.channels.includes('ach') ||
    bank.bankUsageType === 'card-network'
  ) throw new Error('Unverified funding source');
  const fingerprint = typeof bank.fingerprint === 'string' ? bank.fingerprint.trim() : '';
  if (!fingerprint || entries.some((other) =>
    other !== bank && other.type === 'bank' && typeof other.fingerprint === 'string' &&
    other.fingerprint.trim() === fingerprint
  )) throw new Error('Ambiguous funding source');
}
const unknown = (transferId: string | null = null): ProcessorObservation => ({ state: 'unknown', transferId });

export function createDwollaSandboxProcessor(
  { key, secret, request = fetch, now = Date.now }: Options,
): DwollaSandboxProcessor {
  const { readReply, verifyAccess, sessionHeaders } = createDwollaSandboxAccess({ key, secret, request });
  async function session() {
    const headers = await sessionHeaders();
    async function read(path: string, checkBalanceScope = false) {
      const reply = await readReply(path, { headers }, [accept, 'application/json'], checkBalanceScope ? [200, 401, 403] : [200]);
      if (checkBalanceScope && (reply?.status === 401 || reply?.status === 403) && reply.body?.code === 'InvalidScope') {
        throw new BankBalancePermissionError();
      }
      if (reply?.status !== 200) throw new Error('Unable to verify provider response');
      return object(reply.body);
    }
    return { headers, read };
  }
  type Session = Awaited<ReturnType<typeof session>>;
  async function verifiedCustomer({ read }: Session, customerReference: string) {
    const path = '/customers/' + customerReference;
    const customer = await read(path);
    return customer.id === customerReference && customer.type === 'personal' && customer.status === 'verified' &&
      link(customer, 'self') === origin + path;
  }
  async function fundingSources({ read }: Session, customerReference: string, requireComplete = false) {
    const path = '/customers/' + customerReference;
    const sources = await read(path + '/funding-sources?removed=false');
    const customer = sources._links === undefined ? null : link(sources, 'customer');
    const entries = object(sources._embedded)['funding-sources'];
    if (
      (customer !== null && customer !== origin + path) ||
      !Array.isArray(entries) ||
      (requireComplete && ((Object.hasOwn(sources, 'total') && sources.total !== entries.length) ||
        (sources._links !== undefined && link(sources, 'next') !== null)))
    ) {
      throw new Error('Funding sources unavailable');
    }
    return entries.map(object);
  }
  function verifiedRoutes(entries: Json[], pair: FundingPair): Routes {
    const customer = origin + '/customers/' + pair.customerReference;
    const candidates = entries.filter((entry) => entry.type === 'balance');
    const [wallet] = candidates;
    if (
      candidates.length !== 1 || !recordId(wallet.id) ||
      wallet.id === pair.source.reference ||
      wallet.id === pair.destination.reference ||
      entries.filter(({ id }) => id === wallet.id).length !== 1 ||
      wallet.status !== 'verified' || wallet.removed !== false ||
      link(wallet, 'customer') !== customer ||
      link(wallet, 'self') !== origin + '/funding-sources/' + wallet.id
    ) {
      throw new Error('Verified customer balance unavailable');
    }
    return {
      customer,
      source: origin + '/funding-sources/' + pair.source.reference,
      balance: origin + '/funding-sources/' + wallet.id,
      destination: origin + '/funding-sources/' + pair.destination.reference,
    };
  }
  async function balance(
    auth: Session,
    pair: FundingPair,
  ): Promise<{ availability: SourceAvailability; routes: Routes } | null> {
    const { read } = auth;
    const [owner, entries] = await Promise.all([
      verifiedCustomer(auth, pair.customerReference),
      fundingSources(auth, pair.customerReference, true),
    ]);
    if (!owner) return null;
    const routes = verifiedRoutes(entries, pair);
    checkBank(entries, pair.source.reference, 'checking', routes.customer);
    checkBank(entries, pair.destination.reference, 'savings', routes.customer);
    const source = '/funding-sources/' + pair.source.reference;
    const result = await read(source + '/balance', true);
    if (
      link(result, 'funding-source') !== origin + source || link(result, 'self') !== origin + source + '/balance'
    ) return null;
    const observedAt = result.lastUpdated;
    if (typeof observedAt !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/.test(observedAt)) {
      return null;
    }
    const timestamp = Date.parse(observedAt);
    const age = now() - timestamp;
    if (
      !Number.isFinite(age) || age < 0 || age > 300000 ||
      new Date(timestamp).toISOString().slice(0, 19) !== observedAt.slice(0, 19)
    ) return null;
    const availableCents = dollars(result.available);
    return availableCents === null || availableCents > 1_000_000_000_000
      ? null : { availability: { availableCents, observedAt }, routes };
  }

  async function lookup(intent: TransferIntent, savedId: string | null, providerIdVerified = true): Promise<ProcessorObservation> {
    if (!validIntent(intent) || (savedId !== null && !recordId(savedId))) return unknown();
    // Older workers may have stored a syntactically valid Location header
    // before confirming it described this occurrence. Resolve those by the
    // original correlation key, the same as a lost submission response.
    const boundId = providerIdVerified ? savedId : null;
    let id = boundId;
    let indexedCreditId: string | null = null;
    try {
      const auth = await session();
      const { read } = auth;
      const routes = verifiedRoutes(await fundingSources(auth, intent.customerReference), intent);
      if (!id) {
        // The original POST may have succeeded without a response. Never post
        // again, even after the provider's 24-hour deduplication window.
        const page = await read(
          '/customers/' + intent.customerReference + '/transfers?correlationId=' + intent.id,
        );
        const rows = object(page._embedded).transfers;
        if (!Array.isArray(rows) || page.total !== rows.length || rows.length > 2 ||
            (page._links !== undefined && link(page, 'next') !== null)) return unknown();
        const transfers = rows.map(object);
        const debits = transfers.filter((row) => recordId(row.id) && matchesDebit(row, row.id, intent, routes));
        const [debit] = debits;
        if (debits.length !== 1 || !recordId(debit.id)) return unknown();
        id = debit.id;
        const creditId = fromLocation(link(debit, 'funded-transfer'));
        if (transfers.length === 2) {
          const other = transfers.find((row) => row !== debit);
          if (
            !other || !recordId(other.id) || other.id !== creditId || other.correlationId !== intent.id ||
            !matchesCredit(other, other.id, id, intent, routes)
          ) return unknown();
        }
        indexedCreditId = creditId;
      }
      const first = await read('/transfers/' + id);
      if (!matchesDebit(first, id, intent, routes)) {
        return indexedCreditId ? pendingDebit(id, true) : unknown(boundId);
      }
      const creditId = fromLocation(link(first, 'funded-transfer'));
      if (
        (indexedCreditId && creditId && creditId !== indexedCreditId) ||
        ((first.status === 'failed' || first.status === 'cancelled') && (creditId || indexedCreditId))
      ) {
        return linkedLegConflict(id);
      }
      if (first.status === 'cancelled') return { state: 'failed', transferId: id };
      if (first.status === 'failed') {
        const reason = await read('/transfers/' + id + '/failure');
        if (typeof reason.code === 'string' && /^R\d{2}$/.test(reason.code)) {
          return { state: 'returned', transferId: id };
        }
        return unknown(id);
      }
      if (!creditId) {
        if (indexedCreditId || first.status === 'pending' || first.status === 'processed') {
          return pendingDebit(id, indexedCreditId !== null);
        }
        return unknown(id);
      }
      if (first.status !== 'processed') return pendingDebit(id, true);
      let second: Json;
      let matches: boolean;
      try {
        second = await read('/transfers/' + creditId);
        matches = matchesCredit(second, creditId, id, intent, routes);
      } catch {
        // The debit and its credit link are positive evidence even if the
        // credit cannot be inspected yet. Preserve both in the observation.
        return pendingDebit(id, true);
      }
      // A failed second leg may leave funds in the customer's provider balance.
      // Keep the reservation until its disposition is confirmed.
      if (!matches || second.status === 'failed' || second.status === 'cancelled') {
        return linkedLegConflict(id);
      }
      if (second.status === 'processed') return { state: 'settled', transferId: id };
      return pendingDebit(id, true);
    } catch {
      if (id && indexedCreditId) return pendingDebit(id, true);
      return unknown(boundId);
    }
  }
  return {
    verifyAccess,
    async verifyCustomer(customerReference) {
      if (!recordId(customerReference)) return false;
      try {
        return await verifiedCustomer(await session(), customerReference);
      } catch {
        return false;
      }
    },
    async verifyEnrollment(pair) {
      if (![pair.customerReference, pair.source.reference, pair.destination.reference].every(recordId) ||
          pair.source.reference === pair.destination.reference) return { error: 'sandbox_funding_unverified' };
      try {
        if (await balance(await session(), pair)) return { status: 'verified' };
      } catch (error) {
        if (error instanceof BankBalancePermissionError) return { error: 'sandbox_bank_balance_scope_missing' };
      }
      return { error: 'sandbox_funding_unverified' };
    },
    async readAvailability(intent) {
      if (!validIntent(intent)) return null;
      try {
        return (await balance(await session(), intent))?.availability ?? null;
      } catch {
        return null;
      }
    },
    async submit(intent, authorizeBy?: string, minimumObservedAt?: string) {
      if (!validIntent(intent)) return unknown();
      const expires =
        authorizeBy && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?(?:Z|[+-]\d\d:\d\d)$/.test(authorizeBy)
          ? Date.parse(authorizeBy)
          : NaN;
      const earliestBalance = Date.parse(minimumObservedAt ?? '');
      if (!(now() < expires) || !Number.isFinite(earliestBalance)) return { state: 'failed', transferId: null };
      let posted = false;
      try {
        const auth = await session();
        const fresh = await balance(auth, intent);
        if (!(now() < expires) || !fresh || Date.parse(fresh.availability.observedAt) < earliestBalance ||
            fresh.availability.availableCents < intent.reserveCents + intent.amountCents) {
          // No transfer POST occurred. We know that no funds moved.
          return { state: 'failed', transferId: null };
        }
        const value = Math.floor(intent.amountCents / 100) + '.' +
          String(intent.amountCents % 100).padStart(2, '0');
        posted = true;
        const result = await readReply('/transfers', {
          method: 'POST',
          headers: { ...auth.headers, 'Content-Type': accept, 'Idempotency-Key': intent.id },
          body: JSON.stringify({
            _links: {
              source: { href: origin + '/funding-sources/' + intent.source.reference },
              destination: { href: origin + '/funding-sources/' + intent.destination.reference },
            },
            amount: { currency: 'USD', value },
            correlationId: intent.id,
          }),
        }, [accept], []);
        if (result?.status !== 201) return unknown();
        const transferId = fromLocation(result.location);
        if (!transferId) return unknown();
        const debit = await auth.read('/transfers/' + transferId);
        if (!matchesDebit(debit, transferId, intent, fresh.routes)) return unknown();
        return pendingDebit(transferId, link(debit, 'funded-transfer') !== null);
      } catch {
        return posted ? unknown() : { state: 'failed', transferId: null };
      }
    },
    lookup,
  };
}
