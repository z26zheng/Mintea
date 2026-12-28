import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { noticeExample } from '../scripts/check-financial-notices.mjs';
import { channels, checkFinancialNotices, policyFor } from '../scripts/financial-notices/policy.mjs';
import { syntheticEvidence } from './support/financialNoticeFixtures.mjs';

const command = fileURLToPath(new URL('../scripts/check-financial-notices.mjs', import.meta.url));
const cli = (args, input) => spawnSync(process.execPath, [command, ...args], { input, encoding: 'utf8', timeout: 10_000 });
const hold = (input, issue) => {
  const report = checkFinancialNotices(input);
  assert.equal(report.decision, 'hold', issue);
  assert.ok(report.issues.includes(issue), issue + ' ' + JSON.stringify(report));
};
const one = (input, kind) => input.receipts.find(r => r.kind === kind);
const eventFor = (input, receipt) => input.records.find(r => r.record === receipt.record).events.find(e => e.event === receipt.event);

test('each offered channel rehearses every notice with private copy and no authority or delivery claims', () => {
  assert.deepEqual(channels, ['stripe', 'apple', 'google', 'transfers', 'credit', 'assistance']);
  for (const channel of channels) {
    const fixture = noticeExample(channel);
    const report = checkFinancialNotices(fixture);
    assert.deepEqual(report.untested, []);
    assert.deepEqual(report.issues, ['content_unverified', 'delivery_unconfirmed', 'no_live_delivery_proof',
      'sender_unverified', 'timing_unverified']);
    assert.equal(report.decision, 'hold');
    assert.equal(report.required, fixture.receipts.length);
    const sample = syntheticEvidence(channel);
    assert.deepEqual(checkFinancialNotices(sample), {
      channel, stage: 'live', decision: 'matched', required: report.required, observed: report.required,
      issues: [], untested: [],
    });
    for (const stage of ['fixture', 'sandbox', 'signed-test']) {
      hold({ ...sample, stage }, 'no_live_delivery_proof');
    }
    for (const copy of Object.values(policyFor(channel).notices)) {
      for (const field of ['subject', 'preview', 'body', 'action']) {
        assert.ok(copy[field].trim());
        assert.doesNotMatch(copy[field], /[{}@$]|https?:|unsubscribe|upgrade|special offer|\d/i);
      }
    }
  }
});

test('a single named sender is required and a documented gap is necessary for Mintea to send', () => {
  for (const channel of channels) {
    const sample = syntheticEvidence(channel);
    const rule = sample.rules[0];
    rule.sender = 'mintea';
    for (const proof of sample.receipts.filter(r => r.kind === rule.kind)) proof.sender = 'mintea';
    hold(sample, 'sender_unverified');
    rule.authority = 'documented_gap';
    assert.equal(checkFinancialNotices(sample).decision, 'matched');
    rule.sender = policyFor(channel).provider;
    hold(sample, 'sender_unverified');
    hold(sample, 'wrong_sender');
    const duplicate = syntheticEvidence(channel);
    duplicate.receipts.push({ ...duplicate.receipts[0], sender: 'mintea', receipt: 999 });
    duplicate.counts.receipts++;
    hold(duplicate, 'duplicate_notice');
    hold(duplicate, 'wrong_sender');
  }
  for (const [issue, mutate] of [
    ['missing_rule', d => d.rules.pop()],
    ['duplicate_rule', d => d.rules.push(d.rules[0])],
    ['sender_unverified', d => { d.rules[0].sender = 'apple'; }],
    ['sender_unverified', d => { d.rules[0].evidence = null; }],
    ['sender_unverified', d => { d.rules[0].supportOwner = null; }],
    ['timing_unverified', d => { d.rules[0].maxDelaySeconds = null; }],
    ['timing_unverified', d => { d.rules[0].leadSeconds = 30; }],
  ]) {
    const input = syntheticEvidence('stripe');
    mutate(input);
    hold(input, issue);
  }
});

test('only the authorized owner of this record qualifies even when a household shares the underlying service', () => {
  for (const channel of channels) {
    for (const [issue, mutate] of [
      ['wrong_role', d => { d.records[0].role = channel === 'credit' ? 'payer' : 'credit_owner'; }],
      ['owner_mismatch', d => { d.records[0].events[0].owner = d.records[1].owner; }],
      ['wrong_recipient', d => { d.receipts[0].recipient = d.records[1].owner; }],
      ['wrong_recipient', d => { d.receipts[0].authorized = false; }],
      ['wrong_recipient', d => { d.receipts[0].role = channel === 'credit' ? 'payer' : 'credit_owner'; }],
      ['unexpected_receipt', d => { d.receipts[0].record = d.records[1].record; }],
    ]) {
      const input = syntheticEvidence(channel);
      mutate(input);
      hold(input, issue);
    }
  }
});

test('order by authoritative version and collapse only exact redeliveries without losing independent counts', () => {
  for (const channel of channels) {
    const input = syntheticEvidence(channel);
    const { events } = input.records[0];
    const replay = structuredClone(events[0]);
    events.reverse();
    events.push(replay);
    input.receipts.reverse();
    assert.equal(checkFinancialNotices(input).decision, 'matched');
    replay.owner++;
    hold(input, 'conflicting_event');
  }
  for (const [issue, mutate] of [
    ['conflicting_revision', d => { d.records[0].events[1].version = 1; }],
    ['conflicting_event', d => { d.records[1].events[0].event = d.records[0].events[0].event; }],
    ['duplicate_record', d => d.records.push(d.records[0])],
    ['incomplete_history', d => d.records[0].events.splice(2, 1)],
    ['incomplete_history', d => { d.records[0].events[2].at = d.records[0].events[0].at; }],
    ['unverified_event', d => { d.records[0].events[0].verified = false; }],
    ['unverified_transition', d => { d.records[0].events[0].state.fact = 'raw_hook'; }],
    ['unexpected_receipt', d => { d.receipts[0].event = d.records[0].events[0].event; }],
    ['independent_count_mismatch', d => { d.counts.events++; }],
    ['future_event', d => { d.records[0].events[0].at = '2099-01-01T00:00:00.000Z'; }],
    ['unexpected_execution_time', d => { d.records[0].events[0].effectiveAt = d.asOf; }],
    ['future_cutoff', d => { d.asOf = '2099-01-01T00:00:00.000Z'; }],
    ['cross_record_payment', d => { for (const e of d.records[1].events) e.state.charge = 1; }],
    ['cross_record_payment', d => { for (const e of d.records[2].events.slice(1)) e.state.adjustment = 1; }],
  ]) {
    const input = syntheticEvidence('stripe');
    mutate(input);
    hold(input, issue);
  }
});

test('missing or extra evidence, a bounce, a suppression, or a provider acknowledgment alone cannot pass', () => {
  for (const [issue, mutate] of [
    ['missing_notice', d => d.receipts.pop()],
    ['unexpected_receipt', d => { d.receipts[0].event = 888; }],
    ['duplicate_notice', d => d.receipts.push(d.receipts[0])],
    ['reused_receipt', d => { d.receipts[1].receipt = d.receipts[0].receipt; }],
    ['content_unverified', d => { d.receipts[0].contentChecked = false; }],
    ['delivery_unconfirmed', d => { d.receipts[0].verified = false; }],
    ['delivery_window_missed', d => { d.rules[0].maxDelaySeconds = 59; }],
    ['stale_or_premature_delivery', d => { d.receipts[0].at = '2020-01-01T00:00:00.000Z'; }],
    ['stale_or_premature_delivery', d => { d.receipts[0].at = '2026-01-01T00:00:00.000Z'; }],
    ['missing_evidence', d => { d.records = []; d.receipts = []; }],
    ['untested_transitions', d => { d.records.pop(); }],
  ]) {
    const input = syntheticEvidence('stripe');
    mutate(input);
    hold(input, issue);
  }
  for (const outcome of ['pending', 'failed', 'suppressed', 'unknown']) {
    const input = syntheticEvidence('google');
    input.receipts[0].outcome = outcome;
    hold(input, 'delivery_unconfirmed');
  }
});

test('superseding transitions stop stale notices even inside the approved time budget', () => {
  for (const [channel, kind, after] of [
    ['stripe', 'payment_failed', 'payment_recovered'], ['stripe', 'dispute', 'reversal'],
    ['google', 'cancellation', 'renewal_resumed'], ['credit', 'credit_action_required', 'credit_access_revoked'],
    ['assistance', 'assistance_review_ready', 'assistance_outcome_recorded'],
    ['assistance', 'assistance_limitation', 'assistance_withdrawn'],
    ['transfers', 'transfer_settled', 'transfer_reversed'],
  ]) {
    const input = syntheticEvidence(channel);
    input.rules.find(row => row.kind === kind).maxDelaySeconds = 20_000_000;
    one(input, kind).at = eventFor(input, one(input, after)).at;
    hold(input, 'stale_or_premature_delivery');
  }
});

test('both stores require one verified correction and reject the withdrawn schedule as stale', () => {
  for (const store of ['apple', 'google']) {
    const input = syntheticEvidence(store);
    const correction = one(input, 'plan_change_withdrawn');
    const withdrawn = eventFor(input, correction);
    const schedule = input.records.find(row => row.record === correction.record).events
      .find(row => row.state.fact === 'change_scheduled' && row.state.change === withdrawn.state.change);
    const original = input.receipts.find(row => row.event === schedule.event && row.kind === 'plan_change');

    const replayed = structuredClone(input);
    replayed.records[0].events.push(structuredClone(withdrawn));
    assert.equal(checkFinancialNotices(replayed).decision, 'matched');

    const missing = structuredClone(input);
    missing.receipts = missing.receipts.filter(row => row.receipt !== correction.receipt);
    missing.counts.receipts--;
    hold(missing, 'missing_notice');

    const duplicate = structuredClone(input);
    duplicate.receipts.push({ ...correction, receipt: ++duplicate.counts.receipts });
    hold(duplicate, 'duplicate_notice');

    input.rules.find(row => row.kind === 'plan_change').maxDelaySeconds = 30 * 86_400;
    original.at = withdrawn.at;
    hold(input, 'stale_or_premature_delivery');
  }
});

test('debit lead time runs from actual delivery to earliest execution, including changed schedules', () => {
  for (const kind of ['transfer_debit_scheduled', 'transfer_schedule_changed']) {
    const input = syntheticEvidence('transfers');
    const rule = input.rules.find(row => row.kind === kind);
    const receipt = one(input, kind);
    const event = eventFor(input, receipt);
    rule.leadSeconds = 0;
    hold(input, 'timing_unverified');
    rule.leadSeconds = 86_400;
    event.effectiveAt = new Date(Date.parse(receipt.at) + 86_400_000).toISOString();
    assert.equal(checkFinancialNotices(input).decision, 'matched');
    event.effectiveAt = new Date(Date.parse(event.effectiveAt) - 1).toISOString();
    hold(input, 'delivery_window_missed');
    event.effectiveAt = null;
    hold(input, 'missing_execution_time');
  }
  const sample = syntheticEvidence('transfers');
  const stream = sample.records.find(r => r.events.some(e => e.state.status === 'settled'));
  const scheduled = stream.events.find(e => e.state.type === 'schedule');
  const submit = stream.events.find(e => e.state.status === 'submitting');
  scheduled.effectiveAt = new Date(Date.parse(submit.at) + 1).toISOString();
  hold(sample, 'premature_execution');
  const overdue = syntheticEvidence('transfers');
  overdue.asOf = '2026-01-12T00:00:00.000Z';
  hold(overdue, 'unresolved_status');
});

test('transfer records cannot reuse another owner’s mandate or debit references, or deliver an obsolete pause', () => {
  for (const key of ['rule', 'occurrence']) {
    const input = syntheticEvidence('transfers');
    const first = input.records[0].events.find(e => e.state.type === 'schedule').state;
    const other = input.records.at(-1);
    for (const { state } of other.events) if (key in state) state[key] = first[key];
    hold(input, 'cross_record_transfer');
  }
  const sample = syntheticEvidence('transfers');
  const paused = one(sample, 'transfer_schedule_paused');
  const resumed = sample.records.find(r => r.record === paused.record).events.find(e => e.state.action === 'resumed');
  paused.at = resumed.at;
  hold(sample, 'stale_or_premature_delivery');
});

test('a final inconclusive credit observation or debit reconciliation leaves the review open', () => {
  const credit = syntheticEvidence('credit');
  const previous = credit.records[0].events.at(-1);
  credit.records[0].events.push({ ...previous, version: previous.version + 1, event: 999,
    at: credit.asOf, state: { phase: 'uncertain' } });
  credit.counts.events++;
  hold(credit, 'unresolved_status');
  const transfers = syntheticEvidence('transfers');
  const last = transfers.records.at(-1).events.at(-1);
  last.state = { ...last.state, reason: null, status: 'unknown' };
  hold(transfers, 'unresolved_status');
});

test('offline CLI distinguishes matched, held and invalid inputs without logging sensitive fields', () => {
  const fixture = cli(['--example', 'stripe']);
  assert.equal(fixture.status, 0);
  assert.equal(cli(['--check'], fixture.stdout).status, 1);
  const catalog = JSON.parse(cli(['--policy', 'credit']).stdout);
  assert.equal(catalog.role, 'credit_owner');
  assert.deepEqual(catalog.notices, policyFor('credit').notices);
  const sample = syntheticEvidence('assistance');
  sample.records[0].owner = 8877733;
  const held = cli(['--check'], JSON.stringify(sample));
  assert.equal(held.status, 1);
  assert.doesNotMatch(held.stdout + held.stderr, /8877733/);
  const match = cli(['--check'], JSON.stringify(syntheticEvidence('transfers')));
  assert.equal(match.status, 0);
  assert.equal(JSON.parse(match.stdout).decision, 'matched');
  for (const [args, data] of [
    [['--check'], '{private-sentinel'], [['--check'], JSON.stringify({ ...sample, email: 'private-sentinel' })],
    [['--check', 'private-sentinel'], '{}'], [['--example', 'private-sentinel'], ''],
    [['--check'], JSON.stringify({ ...sample, channel: 'private-sentinel' })],
    [['--check'], JSON.stringify({ ...sample, asOf: '2025-02-29T00:00:00.000Z' })],
  ]) {
    const bad = cli(args, data);
    assert.equal(bad.status, 2);
    assert.equal(bad.stdout, '');
    assert.doesNotMatch(bad.stderr, /private-sentinel/);
  }
});
