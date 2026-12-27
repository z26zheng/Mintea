// Offline only. No addresses, account numbers, provider tokens or free-form
// copy are accepted. Every reference is a positive local integer in one file.
import { isDeepStrictEqual } from 'node:util';
import { billingPolicy } from './billing.mjs';
import * as transfers from './transfers.mjs';
import * as credit from './credit.mjs';
import * as assistance from './assistance.mjs';

const sellers = ['stripe', 'apple', 'google'];
const services = {
  transfers: { ...transfers, role: 'authorized_saver', provider: 'dwolla' },
  credit: { ...credit, role: 'credit_owner', provider: 'credit_provider' },
  assistance: { ...assistance, role: 'case_owner', provider: 'service_desk' },
};
export const channels = [...sellers, ...Object.keys(services)];
function invalid() { throw new Error('Invalid financial notice evidence.'); }
export function policyFor(channel) {
  if (!channels.includes(channel)) invalid();
  return sellers.includes(channel)
    ? { ...billingPolicy(channel), role: 'payer', provider: channel } : services[channel];
}

const id = value => Number.isSafeInteger(value) && value > 0 && value <= 1_000_000_000;
const count = value => value === 0 || id(value);
const bool = value => typeof value === 'boolean';
const nullable = test => value => value === null || test(value);
const oneOf = (...options) => v => options.includes(v);
const instant = value => typeof value === 'string' && value.length === 24 && Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString() === value;
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const shape = spec => value => object(value) && Object.keys(value).length === Object.keys(spec).length &&
  Object.entries(spec).every(([key, check]) => Object.hasOwn(value, key) && check(value[key]));
const list = validate => value => Array.isArray(value) && value.length <= 10_000 && value.every(validate);
const role = oneOf('payer', 'authorized_saver', 'credit_owner', 'case_owner');
const sender = oneOf(...sellers, 'dwolla', 'credit_provider', 'service_desk', 'mintea');
const event = shape({
  event: id, version: id, owner: id, at: instant, effectiveAt: nullable(instant), verified: bool, state: object,
});
const history = shape({ record: id, owner: id, role, events: list(event) });
function valid(input, policy) {
  const kind = value => typeof value === 'string' && Object.hasOwn(policy.notices, value);
  const rule = shape({
    kind, sender, authority: oneOf('unverified', 'provider_confirmed', 'documented_gap'),
    evidence: nullable(id), supportOwner: nullable(id), maxDelaySeconds: nullable(id), leadSeconds: nullable(count),
  });
  const receipt = shape({
    receipt: id, record: id, event: id, kind, sender, role, recipient: id, at: instant,
    outcome: oneOf('delivered', 'pending', 'failed', 'suppressed', 'unknown'), verified: bool,
    authorized: bool, contentChecked: bool,
  });
  return shape({
    channel: oneOf(...channels), stage: oneOf('fixture', 'sandbox', 'signed-test', 'live'),
    asOf: instant, counts: shape({ records: count, events: count, receipts: count }),
    rules: list(rule), records: list(history), receipts: list(receipt),
  })(input);
}

// One seller, processor or service desk per purpose. A separate Mintea
// receipt is permitted only when an approved review finds an actual gap.
function senderRules(policy, rules, hold) {
  const byKind = new Map();
  for (const row of rules) {
    if (byKind.has(row.kind)) hold('duplicate_rule');
    byKind.set(row.kind, row);
    const scheduled = policy.notices[row.kind].timing === 'before_execution';
    if (!row.evidence || !row.supportOwner ||
        !(row.sender === policy.provider && row.authority === 'provider_confirmed' ||
          row.sender === 'mintea' && row.authority === 'documented_gap')) hold('sender_unverified');
    if (!row.maxDelaySeconds || (scheduled ? !row.leadSeconds : row.leadSeconds !== 0)) hold('timing_unverified');
  }
  if (byKind.size !== Object.keys(policy.notices).length) hold('missing_rule');
  return byKind;
}

// Exact redelivery is harmless. A new payload under an old ID, a gap, or
// two authoritative records claiming the same revision require investigation.
function orderedHistory(stream, seen, asOf, hold) {
  const byVersion = new Map();
  for (const row of stream.events) {
    if (seen.has(row.event)) {
      const prior = seen.get(row.event);
      if (prior.record !== stream.record || !isDeepStrictEqual(prior.row, row)) hold('conflicting_event');
      continue;
    }
    seen.set(row.event, { record: stream.record, row });
    if (byVersion.has(row.version)) hold('conflicting_revision');
    if (!row.verified) hold('unverified_event');
    if (row.owner !== stream.owner) hold('owner_mismatch');
    if (row.at > asOf) hold('future_event');
    byVersion.set(row.version, row);
  }
  const rows = [...byVersion.values()].sort((a, b) => a.version - b.version);
  if (!rows.length || rows.some((row, i) => row.version !== i + 1 || (i && row.at < rows[i - 1].at))) {
    hold('incomplete_history');
  }
  return rows;
}

const key = (record, event, kind) => [record, event, kind].join('/');
// The settlement command supplies an independent receipt index. No links
// or private identifiers are included in the public result.
export function checkFinancialNotices(input, now = Date.now(), payments = null) {
  const policy = policyFor(input?.channel);
  if (!valid(input, policy)) invalid();
  const { channel, stage, asOf, records, receipts, counts } = input;
  const issues = new Set();
  const hold = issue => issues.add(issue);
  if (stage !== 'live') hold('no_live_delivery_proof');
  if (Date.parse(asOf) > now) hold('future_cutoff');
  const rules = senderRules(policy, input.rules, hold);
  const seen = new Map();
  const recordIds = new Set();
  const charges = new Map();
  const adjustments = new Map();
  const mandates = new Map();
  const debits = new Map();
  const expected = new Map();
  function bind(index, alias, record, issue) {
    if (alias == null) return;
    if (index.has(alias) && index.get(alias) !== record) hold(issue);
    index.set(alias, record);
  }
  let totalRows = 0;
  for (const stream of records) {
    totalRows += stream.events.length;
    if (totalRows > 10_000) invalid();
    if (recordIds.has(stream.record)) hold('duplicate_record');
    recordIds.add(stream.record);
    if (stream.role !== policy.role) hold('wrong_role');
    const rows = orderedHistory(stream, seen, asOf, hold);
    let obligations;
    try { obligations = policy.derive(rows.map(row => row.state)); }
    catch { hold('unverified_transition'); continue; }
    if (sellers.includes(channel)) {
      if (rows.at(-1).state.fact === 'change_pending') hold('unresolved_status');
      for (const { state } of rows) {
        bind(charges, state.charge, stream.record, 'cross_record_payment');
        bind(adjustments, state.adjustment, stream.record, 'cross_record_payment');
      }
    }
    if (channel === 'credit' && rows.at(-1).state.phase === 'uncertain') hold('unresolved_status');
    if (channel === 'transfers') {
      const final = new Map();
      for (const { state } of rows) {
        bind(mandates, state.rule, stream.record, 'cross_record_transfer');
        bind(debits, state.occurrence, stream.record, 'cross_record_transfer');
        if (state.type === 'occurrence') final.set(state.occurrence, state.status);
      }
      if ([...final.values()].some(status => ['unknown', 'submitting'].includes(status))) hold('unresolved_status');
    }
    const scheduledIndexes = new Set();
    for (const { index, kind, untilIndex, entry } of obligations) {
      const row = rows[index];
      const next = rows[untilIndex];
      const scheduled = policy.notices[kind].timing === 'before_execution';
      if (scheduled) scheduledIndexes.add(index);
      if (scheduled && (!row.effectiveAt || row.effectiveAt <= row.at)) hold('missing_execution_time');
      if (scheduled && !next && row.effectiveAt <= asOf) hold('unresolved_status');
      if (scheduled && next?.state.authorized && next.at < row.effectiveAt) hold('premature_execution');
      const ref = key(stream.record, row.event, kind);
      if (expected.has(ref)) hold('duplicate_obligation');
      expected.set(ref, { row, kind, entry, owner: stream.owner, scheduled, until: next?.at });
    }
    if (rows.some((row, i) => row.effectiveAt !== null && !scheduledIndexes.has(i))) hold('unexpected_execution_time');
  }
  const receiptIds = new Set();
  const received = new Set();
  const linked = new Set();
  for (const proof of receipts) {
    if (receiptIds.has(proof.receipt)) hold('reused_receipt');
    receiptIds.add(proof.receipt);
    const ref = key(proof.record, proof.event, proof.kind);
    const obligation = expected.get(ref);
    if (!obligation) { hold('unexpected_receipt'); continue; }
    if (received.has(ref)) hold('duplicate_notice');
    received.add(ref);
    const { owner, row, scheduled, until, entry } = obligation;
    if (entry && payments) {
      const link = payments.get(proof.receipt);
      if (!link || link.kind !== entry || link.charge !== row.state.charge || link.cadence !== row.state.cadence ||
          link.adjustment !== row.state.adjustment || link.record !== proof.record || link.event !== row.event ||
          link.payer !== owner || link.occurredAt !== row.at) hold('payment_binding_mismatch');
      else linked.add(proof.receipt);
    }
    const rule = rules.get(proof.kind);
    if (proof.sender !== rule?.sender) hold('wrong_sender');
    if (!proof.authorized || proof.role !== policy.role || proof.recipient !== owner) hold('wrong_recipient');
    if (!proof.verified || proof.outcome !== 'delivered') hold('delivery_unconfirmed');
    if (!proof.contentChecked) hold('content_unverified');
    if (proof.at < row.at || proof.at > asOf || (until && proof.at >= until)) hold('stale_or_premature_delivery');
    const delay = Date.parse(proof.at) - Date.parse(row.at);
    const lead = Date.parse(row.effectiveAt) - Date.parse(proof.at);
    if ((rule?.maxDelaySeconds && delay > rule.maxDelaySeconds * 1000) ||
        (scheduled && rule?.leadSeconds && lead < rule.leadSeconds * 1000)) {
      hold('delivery_window_missed');
    }
  }
  if (payments && linked.size !== payments.size) hold('unmatched_payment');
  if (!records.length || !expected.size) hold('missing_evidence');
  if (counts.records !== recordIds.size || counts.events !== seen.size || counts.receipts !== receiptIds.size) {
    hold('independent_count_mismatch');
  }
  if (received.size !== expected.size) hold('missing_notice');
  const represented = new Set([...expected.values()].map(value => value.kind));
  const untested = Object.keys(policy.notices).filter(kind => !represented.has(kind));
  if (untested.length) hold('untested_transitions');
  return { channel, stage, decision: issues.size ? 'hold' : 'matched', required: expected.size,
    observed: receipts.length, issues: [...issues].sort(), untested };
}
