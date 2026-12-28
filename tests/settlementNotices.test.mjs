import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkSettlement, checkSettlementWithNotices } from '../scripts/connect-settlement.mjs';
import { checkFinancialNotices } from '../scripts/financial-notices/policy.mjs';
import { syntheticEvidence } from './support/financialNoticeFixtures.mjs';

const command = fileURLToPath(new URL('../scripts/connect-settlement.mjs', import.meta.url));
const cli = (mode, input) => spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', command, mode],
  { input, encoding: 'utf8', timeout: 10_000 });

// Independently specify which transactions appear on the closed seller
// statement. Payment attempts and dispute messages are not new sales.
function sample(channel = 'stripe') {
  const notices = syntheticEvidence(channel);
  const bindings = [];
  const invoices = [];
  const entries = [];
  const sales = [
    [1, 2, 1, '2023-02-01'], [1, 4, 2, '2023-03-01'], [1, 7, 3, channel === 'stripe' ? '2023-04-05' : '2024-03-05'],
    [2, 1, 4, '2023-01-02'], ...(channel === 'stripe' ? [[3, 1, 5, '2023-01-03']] : []),
  ];
  for (const [record, version, charge, date] of [...sales, [2, 2, 4, '2023-02-02']]) {
    const refund = record === 2 && version === 2;
    const annual = charge === 4 || (channel !== 'stripe' && [2, 3].includes(charge));
    const baseCents = refund ? 100 : annual ? 4999 : 499;
    const taxCents = refund ? 10 : annual ? 401 : 41;
    const grossCents = baseCents + taxCents;
    const invoice = 900 + charge;
    const entry = 700 + entries.length;
    const event = notices.records[record - 1].events[version - 1].event;
    const receipt = notices.receipts.find(row => row.record === record && row.event === event).receipt;
    bindings.push({ entry, invoice, receipt, record, event, payer: record + 100,
      baseCents, taxCents, adjustment: refund ? 1 : null, occurredAt: date + 'T12:00:00.000Z' });
    if (!refund) invoices.push({ invoice, charge, baseCents, taxCents,
      cadence: annual ? 'annual' : 'monthly', refundedCents: charge === 4 ? 110 : 0 });
    entries.push({ entry, charge, date, kind: refund ? 'refund' : 'sale', payout: 5, grossCents,
      feeCents: refund ? 0 : 20, withheldTaxCents: 0, netCents: refund ? -grossCents : grossCents - 20,
      ...(refund ? { adjustment: 1, customerTaxCents: 10 } : {}) });
  }
  const grossCents = channel === 'stripe' ? 5400 + 4 * 540 : 3 * 5400 + 540;
  const feeCents = 20 * sales.length;
  const netCents = grossCents - feeCents - 110;
  const settlement = {
    channel, stage: 'live', currency: 'USD', asOf: '2025-12-31',
    counts: { sales: sales.length, refunds: 1, payouts: 1 },
    invoices, entries,
    payouts: [{ payout: 5, date: '2024-03-07', grossCents, feeCents, netCents, withheldTaxCents: 0, refundCents: 110 }],
    deposits: [{ posting: 61, payout: 5, date: '2024-03-08', netCents }],
  };
  return { settlement, notices, bindings };
}

test('one settlement and one verified receipt for every new payment and successful refund across all sellers', () => {
  for (const channel of ['stripe', 'apple', 'google']) {
    const data = sample(channel);
    data.bindings.reverse();
    data.notices.receipts.reverse();
    data.notices.records[0].events.reverse();
    data.settlement.entries.reverse();
    assert.deepEqual(checkSettlementWithNotices(data), {
      channel, stage: 'live', decision: 'matched', issues: [], untested: { notices: [], settlement: [] },
    });
  }
});

test('refund receipts match the seller customer tax even when gross and settlement match', () => {
  for (const channel of ['stripe', 'apple', 'google']) {
    const data = sample(channel);
    const refund = data.settlement.entries.find(row => row.kind === 'refund');
    const sale = data.settlement.entries.find(row => row.kind === 'sale' && row.charge === refund.charge);
    const binding = data.bindings.find(row => row.entry === refund.entry);
    sale.withheldTaxCents = refund.withheldTaxCents = channel === 'stripe' ? 0 : 10;
    sale.netCents -= sale.withheldTaxCents;
    refund.netCents += refund.withheldTaxCents;
    assert.equal(checkSettlement(data.settlement).decision, 'matched');
    assert.equal(checkSettlementWithNotices(data).decision, 'matched');

    binding.baseCents += binding.taxCents;
    binding.taxCents = 0;
    const report = checkSettlementWithNotices(data);
    assert.equal(report.decision, 'hold');
    assert.deepEqual(report.issues, ['receipt_mismatch']);
  }
});

function appendRefund(data, { at, adjustment }) {
  const { settlement, notices, bindings } = data;
  const first = settlement.entries.find(row => row.kind === 'refund');
  const firstBinding = bindings.find(row => row.entry === first.entry);
  const history = notices.records.find(row => row.record === firstBinding.record);
  const firstEvent = history.events.find(row => row.event === firstBinding.event);
  const secondEvent = {
    ...firstEvent, event: ++notices.counts.events, version: history.events.length + 1, at,
    state: { ...firstEvent.state, adjustment },
  };
  const firstReceipt = notices.receipts.find(row => row.receipt === firstBinding.receipt);
  const secondReceipt = {
    ...firstReceipt, event: secondEvent.event, receipt: ++notices.counts.receipts,
    at: new Date(Date.parse(at) + 60_000).toISOString(),
  };
  history.events.push(secondEvent);
  notices.receipts.push(secondReceipt);
  const second = { ...first, entry: 1000 + settlement.entries.length, date: at.slice(0, 10), adjustment };
  settlement.entries.push(second);
  bindings.push({
    ...firstBinding, entry: second.entry, event: secondEvent.event,
    receipt: secondReceipt.receipt, adjustment, occurredAt: at,
  });
  settlement.invoices.find(row => row.charge === first.charge).refundedCents += second.grossCents;
  settlement.counts.refunds++;
  const payout = settlement.payouts.find(row => row.payout === second.payout);
  payout.refundCents += second.grossCents;
  payout.netCents += second.netCents;
  settlement.deposits.find(row => row.payout === second.payout).netCents = payout.netCents;
  return { first, second, history, payout };
}

test('equal refunds on the same day cannot swap seller adjustments', () => {
  for (const channel of ['stripe', 'apple', 'google']) {
    const data = sample(channel);
    const early = appendRefund(data, { at: '2023-04-02T12:00:00.000Z', adjustment: 33 }).second;
    const late = appendRefund(data, { at: '2023-04-02T13:00:00.000Z', adjustment: 34 }).second;
    assert.deepEqual(checkSettlementWithNotices(data).issues, []);
    const earlyBinding = data.bindings.find(row => row.entry === early.entry);
    const lateBinding = data.bindings.find(row => row.entry === late.entry);
    earlyBinding.entry = late.entry;
    lateBinding.entry = early.entry;
    assert.deepEqual(checkSettlement(data.settlement).issues, []);
    assert.deepEqual(checkFinancialNotices(data.notices).issues, []);
    assert.deepEqual(checkSettlementWithNotices(data).issues, ['receipt_mismatch']);
  }
});

test('the merchant portion of multiple tax refunds cannot exceed the original tax it received', () => {
  for (const channel of ['apple', 'google']) {
    for (const [withheld, receiptTax, matched] of [
      [401, [20, 30], true],
      [401, [20, 31], false],
      [396, [22, 33], true],
      [396, [23, 33], false],
      [396, [19, 34], false],
    ]) {
      const data = sample(channel);
      const { settlement, notices, bindings } = data;
      const { first, second, history, payout } = appendRefund(data, { at: '2023-04-02T12:00:00.000Z', adjustment: 2 });
      const sale = settlement.entries.find(row => row.kind === 'sale' && row.charge === first.charge);
      sale.withheldTaxCents = withheld;
      sale.netCents -= withheld;
      for (const [index, entry] of [first, second].entries()) {
        entry.withheldTaxCents = index === 0 ? 20 : 30;
        entry.netCents += entry.withheldTaxCents;
        const binding = bindings.find(row => row.entry === entry.entry);
        entry.customerTaxCents = binding.taxCents = receiptTax[index];
        binding.baseCents = entry.grossCents - binding.taxCents;
      }
      payout.withheldTaxCents = sale.withheldTaxCents - first.withheldTaxCents - second.withheldTaxCents;
      payout.netCents = settlement.entries.reduce((total, entry) => total + entry.netCents, 0);
      settlement.deposits[0].netCents = payout.netCents;
      const issues = matched ? [] : ['refund_mismatch'];
      assert.deepEqual(checkSettlement(settlement).issues, issues);
      const report = checkSettlementWithNotices(data);
      assert.equal(report.decision, matched ? 'matched' : 'hold');
      assert.deepEqual(report.issues, issues);
      for (const list of [settlement.entries, settlement.invoices, bindings, notices.receipts, history.events]) list.reverse();
      assert.deepEqual(checkSettlementWithNotices(data), report);
    }
  }
});

test('a balanced statement and individually valid receipts cannot substitute a different payer, term or charge', () => {
  for (const [issue, mutate] of [
    ['payment_binding_mismatch', d => { d.bindings[0].payer = 102; }],
    ['payment_binding_mismatch', d => { d.bindings[0].event = d.bindings[1].event; }],
    ['payment_binding_mismatch', d => { d.bindings[0].record = 2; }],
    ['payment_binding_mismatch', d => { d.bindings[0].occurredAt = '2023-02-01T11:59:59.000Z'; }],
    ['payment_binding_mismatch', d => { d.bindings.at(-1).adjustment = 17; }],
    ['payment_binding_mismatch', d => { d.bindings[0].receipt = d.notices.receipts.find(p => p.kind === 'dispute').receipt; }],
    ['payment_binding_mismatch', d => {
      for (const e of d.notices.records[1].events) e.state.cadence = 'monthly';
    }],
    ['payment_binding_mismatch', d => {
      for (const e of d.notices.records[1].events) e.state.charge = 6;
    }],
    ['unmatched_binding', d => { d.bindings[0].invoice = d.bindings[1].invoice; }],
    ['missing_binding', d => d.bindings.pop()],
    ['reused_binding', d => d.bindings.push(d.bindings[0])],
    ['reused_binding', d => { d.bindings[0].receipt = d.bindings[1].receipt; }],
    ['receipt_mismatch', d => { d.bindings[0].baseCents--; d.bindings[0].taxCents++; }],
    ['receipt_mismatch', d => { d.bindings.at(-1).baseCents--; }],
    ['receipt_mismatch', d => { d.bindings.at(-1).adjustment = null; }],
    ['receipt_mismatch', d => { d.bindings[0].occurredAt = '2023-02-02T00:00:00.000Z'; }],
    ['evidence_scope_mismatch', d => { d.settlement.channel = 'apple'; }],
    ['evidence_scope_mismatch', d => { d.settlement.asOf = '2025-12-30'; }],
    ['evidence_scope_mismatch', d => { d.notices.asOf = '2025-12-31T12:00:00.000Z'; }],
  ]) {
    const data = sample();
    mutate(data);
    assert.equal(checkSettlement(data.settlement).decision, 'matched', issue);
    assert.equal(checkFinancialNotices(data.notices).decision, 'matched', issue);
    const result = checkSettlementWithNotices(data);
    assert.equal(result.decision, 'hold', issue);
    assert.ok(result.issues.includes(issue), issue + ' ' + JSON.stringify(result));
  }
});

test('the combined check also respects each component hold and denies mixed evidence stages', () => {
  const data = sample();
  data.settlement.deposits[0].netCents--;
  data.notices.receipts[0].verified = false;
  data.notices.stage = 'sandbox';
  const review = checkSettlementWithNotices(data);
  assert.equal(review.decision, 'hold');
  assert.deepEqual(review.issues, [
    'delivery_unconfirmed', 'deposit_mismatch', 'evidence_scope_mismatch', 'no_live_delivery_proof',
  ]);
});

test('the CLI rehearsal is blocked and neither malformed input nor a failed match echoes private evidence', () => {
  const example = cli('--example-with-notices');
  assert.equal(example.status, 0);
  const review = cli('--check-with-notices', example.stdout);
  assert.equal(review.status, 1);
  assert.deepEqual(JSON.parse(review.stdout).issues, [
    'content_unverified', 'delivery_unconfirmed', 'no_live_delivery_proof', 'no_live_settlement',
    'sender_unverified', 'timing_unverified', 'untested_transitions',
  ]);
  const data = sample('apple');
  assert.equal(cli('--check-with-notices', JSON.stringify(data)).status, 0);
  data.bindings[0].payer = 7999888;
  const mismatch = cli('--check-with-notices', JSON.stringify(data));
  assert.equal(mismatch.status, 1);
  assert.doesNotMatch(mismatch.stdout + mismatch.stderr, /7999888/);
  data.bindings[0].notes = 'private-sentinel';
  const bad = cli('--check-with-notices', JSON.stringify(data));
  assert.equal(bad.status, 2);
  assert.equal(bad.stdout, '');
  assert.doesNotMatch(bad.stderr, /private-sentinel/);
});
