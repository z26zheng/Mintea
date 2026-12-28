import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkSettlement } from '../scripts/connect-settlement.mjs';

const script = fileURLToPath(new URL('../scripts/connect-settlement.mjs', import.meta.url));
function cli(command, input) {
  return spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', script, command], {
    input, encoding: 'utf8', timeout: 10_000,
  });
}
const sample = JSON.parse(cli('--example').stdout);
// Synthetic inputs exercise all evidence labels. No processor or bank is contacted.
function ledger() {
  return { ...structuredClone(sample), stage: 'live' };
}

test('offline arithmetic never presents fixtures, sandbox or signed test purchases as live settlement', () => {
  for (const channel of ['stripe', 'apple', 'google']) {
    for (const stage of ['fixture', 'sandbox', 'signed-test']) {
      assert.deepEqual(checkSettlement({ ...sample, channel, stage }), {
        channel, stage, decision: 'hold', issues: ['no_live_settlement'], untested: [],
      });
    }
  }
  assert.equal(cli('--check', JSON.stringify(sample)).status, 1);
  const matched = cli('--check', JSON.stringify(ledger()));
  assert.equal(matched.status, 0);
  assert.deepEqual(JSON.parse(matched.stdout), {
    channel: 'stripe', stage: 'live', decision: 'matched', issues: [], untested: [],
  });
});

test('store withholding, partial refunds and fee credits reconcile across different payouts in any row order', () => {
  for (const channel of ['apple', 'google']) {
    const data = ledger();
    data.channel = channel;
    data.counts.payouts = 2;
    data.counts.refunds = 2;
    Object.assign(data.entries[0], { withheldTaxCents: 41, netCents: 454 });
    Object.assign(data.entries[2], { payout: 2, grossCents: 60, withheldTaxCents: 5, feeCents: -4, netCents: -51,
      customerTaxCents: 5 });
    data.entries.push({ ...data.entries[2], entry: 4, adjustment: 2, grossCents: 50, netCents: -41 });
    data.entries.reverse();
    data.payouts = [
      { payout: 2, date: '2025-03-08', grossCents: 0, refundCents: 110, feeCents: -8, withheldTaxCents: -10, netCents: -92 },
      { payout: 1, date: '2025-03-05', grossCents: 5940, refundCents: 0, feeCents: 235, withheldTaxCents: 41, netCents: 5664 },
    ];
    data.deposits = [
      { posting: 1, payout: 1, date: '2025-03-06', netCents: 5664 },
      { posting: 2, payout: 2, date: '2025-03-08', netCents: -92 },
    ];
    assert.deepEqual(checkSettlement(data).issues, []);
    data.entries[0].adjustment = data.entries[1].adjustment;
    assert.deepEqual(checkSettlement(data).issues, ['duplicate_refund_adjustment']);
    data.entries[0].adjustment = 2;
    data.entries[1].withheldTaxCents = 41;
    assert.ok(checkSettlement(data).issues.includes('refund_mismatch'));
  }
});

test('two identical payouts still require distinct bank statement postings', () => {
  const data = ledger();
  data.counts = { sales: 2, refunds: 0, payouts: 2 };
  data.invoices = [1, 2].map(id => ({ ...data.invoices[0], invoice: id, charge: id, refundedCents: 0 }));
  data.entries = [1, 2].map(id => ({ ...data.entries[0], entry: id, charge: id, payout: id }));
  data.payouts = [1, 2].map(payout => ({
    ...data.payouts[0], payout, grossCents: 540, refundCents: 0, feeCents: 45, netCents: 495,
  }));
  data.deposits = [1, 2].map(payout => ({ ...data.deposits[0], payout, netCents: 495 }));
  assert.deepEqual(checkSettlement(data).issues, ['reused_bank_posting']);
  data.deposits[1].posting = 2;
  assert.deepEqual(checkSettlement(data).issues, []);
});

test('a full refund with residual provider withholding needs independent tax review', () => {
  const data = ledger();
  data.invoices[0].refundedCents = 540;
  Object.assign(data.entries[0], { withheldTaxCents: 41, netCents: 454 });
  Object.assign(data.entries[2], { grossCents: 540, netCents: -540, customerTaxCents: 41 });
  Object.assign(data.payouts[0], { refundCents: 540, withheldTaxCents: 41, netCents: 5124 });
  data.deposits[0].netCents = 5124;
  assert.deepEqual(checkSettlement(data).issues, ['refund_mismatch']);
  Object.assign(data.entries[2], { withheldTaxCents: 41, netCents: -499 });
  Object.assign(data.payouts[0], { withheldTaxCents: 0, netCents: 5165 });
  data.deposits[0].netCents = 5165;
  assert.deepEqual(checkSettlement(data).issues, []);
});

test('a balanced refund with incomplete independent evidence holds', () => {
  for (const channel of ['stripe', 'apple', 'google']) {
    const data = ledger();
    data.channel = channel;
    const refund = data.entries.find(row => row.kind === 'refund');
    refund.adjustment = null;
    assert.deepEqual(checkSettlement(data).issues, ['missing_refund_evidence']);
    refund.adjustment = 1;
    refund.customerTaxCents = null;
    assert.deepEqual(checkSettlement(data).issues, ['missing_refund_evidence']);
    delete refund.adjustment;
    delete refund.customerTaxCents;
    const held = cli('--check', JSON.stringify(data));
    assert.equal(held.status, 1);
    assert.deepEqual(JSON.parse(held.stdout).issues, ['missing_refund_evidence']);
  }
});

test('missing, reused and inconsistent records hold even if the remaining totals balance', () => {
  const mutations = [
    ['duplicate_invoice', d => { d.invoices[1].invoice = 1; }],
    ['duplicate_invoice_charge', d => { d.invoices[1].charge = 1; }],
    ['duplicate_entry', d => { d.entries[1].entry = 1; }],
    ['duplicate_charge', d => { d.entries[1].charge = 1; }],
    ['duplicate_payout', d => d.payouts.push(d.payouts[0])],
    ['duplicate_deposit', d => d.deposits.push(d.deposits[0])],
    ['unmatched_deposit', d => { d.deposits[0].payout = 2; }],
    ['missing_evidence', d => { d.deposits = []; }],
    ['statement_count_mismatch', d => { d.counts.refunds = 2; }],
    ['missing_sale', d => d.entries.shift()],
    ['unmatched_charge', d => d.invoices.shift()],
    ['missing_payout', d => { d.entries[2].payout = 2; }],
    ['invoice_mismatch', d => { d.invoices[0].cadence = 'annual'; }],
    ['invoice_mismatch', d => { d.invoices[0].taxCents--; }],
    ['entry_net_mismatch', d => { d.entries[2].netCents++; }],
    ['refund_mismatch', d => { d.entries[2].charge = 2; }],
    ['refund_mismatch', d => { d.invoices[0].refundedCents = d.entries[2].grossCents = 541; }],
    ['payout_mismatch', d => { d.payouts[0].feeCents++; }],
    ['payout_mismatch', d => { d.payouts[0].netCents = ++d.deposits[0].netCents; }],
    ['deposit_mismatch', d => { d.deposits[0].netCents--; }],
    ['entry_date_mismatch', d => { d.entries[2].date = '2025-02-28'; }],
    ['entry_date_mismatch', d => { d.entries[0].date = '2025-03-06'; }],
    ['deposit_mismatch', d => { d.deposits[0].date = '2025-03-04'; }],
    ['after_cutoff', d => { d.asOf = '2025-03-05'; }],
    ['future_cutoff', d => { d.asOf = '2099-12-31'; }],
  ];
  for (const [issue, mutate] of mutations) {
    const data = ledger();
    mutate(data);
    const report = checkSettlement(data, '2025-03-20');
    assert.equal(report.decision, 'hold', issue);
    assert.ok(report.issues.includes(issue), issue);
  }
});

test('an internally balanced sample still identifies missing lifecycle scenarios', () => {
  const data = ledger();
  data.counts = { sales: 1, refunds: 0, payouts: 1 };
  data.invoices = [data.invoices[1]];
  data.entries = [data.entries[1]];
  Object.assign(data.payouts[0], { grossCents: 5400, feeCents: 190, refundCents: 0, netCents: 5210 });
  data.deposits[0].netCents = 5210;
  const report = checkSettlement(data);
  assert.equal(report.decision, 'matched');
  assert.deepEqual(report.untested, ['monthly', 'refund']);
});

test('only normalized USD whole cents and anonymous local keys are accepted, with no input echoed on error', () => {
  for (const mutate of [
    d => { d.currency = 'EUR'; }, d => { d.stage = 'unknown'; }, d => { d.channel = 'other'; },
    d => { d.invoices[0].charge = 'raw_id'; }, d => { d.deposits[0].netCents = 1.1; },
    d => { d.asOf = '2025-02-29'; }, d => { delete d.entries[0].feeCents; },
    d => { d.payouts[0].netCents = Number.MAX_SAFE_INTEGER; }, d => { d.entries[0].url = 'private'; },
  ]) {
    const data = ledger();
    mutate(data);
    assert.throws(() => checkSettlement(data), /Invalid settlement evidence/);
  }
  for (const raw of ['{private-sentinel', JSON.stringify({ ...sample, notes: 'private-sentinel' })]) {
    const failed = cli('--check', raw);
    assert.equal(failed.status, 2);
    assert.equal(failed.stdout, '');
    assert.doesNotMatch(failed.stderr, /private-sentinel/);
  }
});
