// Dwolla Me-to-Me is two linked ACH transfers. Only the second, verified
// destination leg completes the user's request. Never follow provider links.
import type { ProcessorObservation, SourceAvailability, TransferIntent, TransferProcessor } from './processor.ts';

const origin = 'https://api-sandbox.dwolla.com';
const accept = 'application/vnd.dwolla.v1.hal+json';
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
type Json = Record<string, unknown>;
type Requester = (url: string, init: RequestInit) => Promise<Response>;
type Options = { key: string; secret: string; request?: Requester; now?: () => number };
type FundingPair = {
  customerReference: string;
  source: { reference: string };
  destination: { reference: string };
};
type DwollaSandboxProcessor = TransferProcessor & {
  verifyCustomer(customerReference: string): Promise<boolean>;
  verifyEnrollment(pair: FundingPair): Promise<boolean>;
};

function object(value: unknown): Json {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid response');
  return value as Json;
}
function recordId(value: unknown): value is string {
  return typeof value === 'string' && uuid.test(value);
}
function link(item: Json, relation: string): string | null {
  const entry = object(item._links)[relation];
  if (!entry) return null;
  const href = object(entry).href;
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
function matchesDebit(debit: Json, id: string, intent: TransferIntent) {
  return debit.id === id && link(debit, 'self') === origin + '/transfers/' + id &&
    debit.correlationId === intent.id && link(debit, 'source') === origin + '/funding-sources/' + intent.source.reference &&
    link(debit, 'destination') === origin + '/customers/' + intent.customerReference && dollars(debit.amount) === intent.amountCents;
}
function pendingDebit(id: string, debit: Json): ProcessorObservation {
  return fromLocation(link(debit, 'funded-transfer'))
    ? { state: 'pending', transferId: id, linkedCreditSeen: true }
    : { state: 'pending', transferId: id };
}
function checkBank(entries: unknown[], id: string, bankType: string, customer: string) {
  const matches = entries.map(object).filter((v) => v.id === id);
  if (matches.length !== 1) throw new Error('Funding source unavailable');
  const bank = matches[0];
  const owner = link(bank, 'customer');
  if (
    (owner !== null && owner !== customer) || link(bank, 'self') !== origin + '/funding-sources/' + id ||
    bank.type !== 'bank' || bank.bankAccountType !== bankType || bank.removed !== false ||
    bank.status !== 'verified' || !Array.isArray(bank.channels) || !bank.channels.includes('ach') ||
    bank.bankUsageType === 'card-network'
  ) throw new Error('Unverified funding source');
  return bank.fingerprint;
}
const unknown = (transferId: string | null = null): ProcessorObservation => ({ state: 'unknown', transferId });

export function createDwollaSandboxProcessor(
  { key, secret, request = fetch, now = Date.now }: Options,
): DwollaSandboxProcessor {
  // This module has no live host, configurable base URL, redirect or provider-chosen path.
  async function send(path: string, init: RequestInit = {}) {
    return await request(origin + path, {
      ...init,
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(6500),
    });
  }
  async function session() {
    if (!key || !secret || /[:\s]/.test(key) || /\s/.test(secret)) throw new Error('Not configured');
    const response = await send('/token', {
      method: 'POST',
      headers: {
        Authorization: 'Basic ' + btoa(key + ':' + secret),
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: 'grant_type=client_credentials',
    });
    if (response.status !== 200) throw new Error('Service unavailable');
    const token = object(await response.json());
    if (
      typeof token.access_token !== 'string' || !token.access_token || /\s/.test(token.access_token) ||
      token.token_type !== 'Bearer'
    ) throw new Error('Service unavailable');
    const headers = { Accept: accept, Authorization: 'Bearer ' + token.access_token };
    async function read(path: string) {
      const response = await send(path, { headers });
      if (response.status !== 200) throw new Error('Unable to verify provider response');
      return object(await response.json());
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
  async function balance(auth: Session, pair: FundingPair): Promise<SourceAvailability | null> {
    const { read } = auth;
    const customerPath = '/customers/' + pair.customerReference;
    const [owner, sources] = await Promise.all([
      verifiedCustomer(auth, pair.customerReference),
      read(customerPath + '/funding-sources?removed=false'),
    ]);
    if (!owner) return null;
    const entries = object(sources._embedded)['funding-sources'];
    if (!Array.isArray(entries)) return null;
    const from = checkBank(entries, pair.source.reference, 'checking', origin + customerPath);
    const to = checkBank(entries, pair.destination.reference, 'savings', origin + customerPath);
    if (
      typeof from !== 'string' || typeof to !== 'string' || !from.trim() || !to.trim() || from.trim() === to.trim()
    ) return null;
    const source = '/funding-sources/' + pair.source.reference;
    const result = await read(source + '/balance');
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
    return availableCents === null || availableCents > 1_000_000_000_000 ? null : { availableCents, observedAt };
  }

  async function lookup(intent: TransferIntent, savedId: string | null, providerIdVerified = true): Promise<ProcessorObservation> {
    if (!validIntent(intent) || (savedId !== null && !recordId(savedId))) return unknown();
    // Older workers may have stored a syntactically valid Location header
    // before confirming it described this occurrence. Resolve those by the
    // original correlation key, the same as a lost submission response.
    const boundId = providerIdVerified ? savedId : null;
    let id = boundId;
    let expectedCredit: string | null = null;
    try {
      const { read } = await session();
      const owner = origin + '/customers/' + intent.customerReference;
      const source = origin + '/funding-sources/' + intent.source.reference;
      const destination = origin + '/funding-sources/' + intent.destination.reference;
      if (!id) {
        // The original POST may have succeeded without a response. Never post
        // again, even after the provider's 24-hour deduplication window.
        const page = await read(
          '/customers/' + intent.customerReference + '/transfers?correlationId=' + intent.id,
        );
        const rows = object(page._embedded).transfers;
        if (!Array.isArray(rows) || page.total !== rows.length || rows.length > 2) return unknown();
        const debits = rows.map(object).filter((row) =>
          row.correlationId === intent.id && link(row, 'source') === source &&
          link(row, 'destination') === owner && dollars(row.amount) === intent.amountCents
        );
        if (debits.length !== 1 || !recordId(debits[0].id)) return unknown();
        if (rows.length === 2) {
          const other = object(rows.find((row) => row !== debits[0]));
          if (
            !recordId(other.id) || other.id === debits[0].id || other.correlationId !== intent.id ||
            link(other, 'source') !== owner || link(other, 'destination') !== destination ||
            dollars(other.amount) !== intent.amountCents ||
            link(other, 'funding-transfer') !== origin + '/transfers/' + debits[0].id ||
            link(debits[0], 'funded-transfer') !== origin + '/transfers/' + other.id
          ) return unknown();
          expectedCredit = other.id;
        }
        id = debits[0].id;
      }
      const first = await read('/transfers/' + id);
      if (!matchesDebit(first, id, intent)) return unknown(boundId);
      const next = link(first, 'funded-transfer');
      if (expectedCredit && fromLocation(next) !== expectedCredit) return unknown(boundId);
      if ((first.status === 'failed' || first.status === 'cancelled') && next) {
        return { state: 'unknown', transferId: id, requiresReview: true };
      }
      if (first.status === 'cancelled' && !next) return { state: 'failed', transferId: id };
      if (first.status === 'failed' && !next) {
        const reason = await read('/transfers/' + id + '/failure');
        if (typeof reason.code === 'string' && /^R\d{2}$/.test(reason.code)) {
          return { state: 'returned', transferId: id };
        }
        return unknown(id);
      }
      if (first.status === 'pending' || (first.status === 'processed' && !next)) {
        return pendingDebit(id, first);
      }
      const secondId = fromLocation(next);
      if (first.status !== 'processed' || !secondId || secondId === id) return unknown(id);
      const second = await read('/transfers/' + secondId);
      if (
        second.id !== secondId || link(second, 'self') !== next ||
        link(second, 'funding-transfer') !== origin + '/transfers/' + id ||
        link(second, 'source') !== owner || link(second, 'destination') !== destination ||
        dollars(second.amount) !== intent.amountCents ||
        (second.correlationId != null && second.correlationId !== intent.id)
      ) return unknown(id);
      // A failed second leg may leave funds in the customer's provider balance.
      // Keep the reservation for investigation rather than suggesting a retry.
      if (second.status === 'failed' || second.status === 'cancelled') {
        return { state: 'unknown', transferId: id, requiresReview: true };
      }
      if (second.status === 'processed') return { state: 'settled', transferId: id };
      if (second.status === 'pending') return { state: 'pending', transferId: id, linkedCreditSeen: true };
      return unknown(id);
    } catch {
      return unknown(boundId);
    }
  }
  return {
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
          pair.source.reference === pair.destination.reference) return false;
      try {
        return (await balance(await session(), pair)) !== null;
      } catch {
        return false;
      }
    },
    async readAvailability(intent) {
      if (!validIntent(intent)) return null;
      try {
        return await balance(await session(), intent);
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
        if (!(now() < expires) || !fresh || Date.parse(fresh.observedAt) < earliestBalance ||
            fresh.availableCents < intent.reserveCents + intent.amountCents) {
          // No transfer POST occurred. We know that no funds moved.
          return { state: 'failed', transferId: null };
        }
        const value = Math.floor(intent.amountCents / 100) + '.' +
          String(intent.amountCents % 100).padStart(2, '0');
        posted = true;
        const result = await send('/transfers', {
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
        });
        if (result.status !== 201) return unknown();
        const transferId = fromLocation(result.headers.get('location'));
        if (!transferId) return unknown();
        const debit = await auth.read('/transfers/' + transferId);
        return matchesDebit(debit, transferId, intent) ? pendingDebit(transferId, debit) : unknown();
      } catch {
        return posted ? unknown() : { state: 'failed', transferId: null };
      }
    },
    lookup,
  };
}
