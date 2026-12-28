#!/usr/bin/env node
// Private, offline comparison of a closed USD sample. This has no provider,
// database or sales-switch access. Never echo input rows, amounts or IDs.
import { fileURLToPath } from 'node:url';
import { prices } from '../supabase/functions/connect-billing/verified.ts';
import { checkFinancialNotices } from './financial-notices/policy.mjs';
import { noticeExample } from './check-financial-notices.mjs';

const example = {
  channel: 'stripe', stage: 'fixture', currency: 'USD', asOf: '2025-03-15',
  counts: { sales: 2, refunds: 1, payouts: 1 },
  invoices: [
    { invoice: 1, charge: 1, cadence: 'monthly', baseCents: 499, taxCents: 41, refundedCents: 110 },
    { invoice: 2, charge: 2, cadence: 'annual', baseCents: 4999, taxCents: 401, refundedCents: 0 },
  ],
  entries: [
    { entry: 1, charge: 1, payout: 1, kind: 'sale', date: '2025-03-01', grossCents: 540, feeCents: 45, withheldTaxCents: 0, netCents: 495 },
    { entry: 2, charge: 2, payout: 1, kind: 'sale', date: '2025-03-02', grossCents: 5400, feeCents: 190, withheldTaxCents: 0, netCents: 5210 },
    { entry: 3, charge: 1, payout: 1, kind: 'refund', date: '2025-03-03', grossCents: 110, feeCents: 0,
      withheldTaxCents: 0, netCents: -110, adjustment: 1, customerTaxCents: 10 },
  ],
  payouts: [
    { payout: 1, date: '2025-03-05', grossCents: 5940, refundCents: 110, feeCents: 235, withheldTaxCents: 0, netCents: 5595 },
  ],
  deposits: [{ posting: 1, payout: 1, date: '2025-03-06', netCents: 5595 }],
};

const integer = n => Number.isSafeInteger(n) && Math.abs(n) <= 1_000_000_000;
const amount = n => integer(n) && n >= 0;
const positive = n => integer(n) && n > 0;
const date = d => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) &&
  Number.isFinite(Date.parse(d)) && new Date(d).toISOString().slice(0, 10) === d;
const oneOf = (...values) => v => values.includes(v);
const shape = schema => value => value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).length === Object.keys(schema).length &&
  Object.entries(schema).every(([key, check]) => Object.hasOwn(value, key) && check(value[key]));
const list = check => value => Array.isArray(value) && value.length <= 10_000 && value.every(check);
const rows = schema => list(shape(schema));
const entryFields = {
  entry: positive, charge: positive, payout: positive, kind: oneOf('sale', 'refund'), date,
  grossCents: positive, feeCents: integer, withheldTaxCents: amount, netCents: integer,
};
const basicEntry = shape(entryFields);
const refundEntry = shape({
  ...entryFields, kind: oneOf('refund'),
  adjustment: value => value === null || positive(value),
  customerTaxCents: value => value === null || amount(value),
});
const valid = shape({
  channel: oneOf('stripe', 'apple', 'google'), stage: oneOf('fixture', 'sandbox', 'signed-test', 'live'),
  currency: oneOf('USD'), asOf: date,
  counts: shape({ sales: amount, refunds: amount, payouts: amount }),
  invoices: rows({ invoice: positive, charge: positive, cadence: oneOf('monthly', 'annual'),
    baseCents: positive, taxCents: amount, refundedCents: amount }),
  entries: list(row => basicEntry(row) || refundEntry(row)),
  payouts: rows({ payout: positive, date, grossCents: amount, refundCents: amount, feeCents: integer,
    withheldTaxCents: integer, netCents: integer }),
  deposits: rows({ posting: positive, payout: positive, date, netCents: integer }),
});

export function checkSettlement(input, today = new Date().toISOString().slice(0, 10)) {
  if (!valid(input)) throw new Error('Invalid settlement evidence.');
  const { channel, stage, asOf, counts, invoices, entries, payouts, deposits } = input;
  const issues = new Set();
  const hold = code => issues.add(code);
  if (asOf > today) hold('future_cutoff');
  if (stage !== 'live') hold('no_live_settlement');
  const sales = entries.filter(row => row.kind === 'sale');
  const refunds = entries.filter(row => row.kind === 'refund');
  if (!sales.length || !payouts.length || !deposits.some(row => row.netCents > 0)) hold('missing_evidence');
  if (sales.length !== counts.sales || refunds.length !== counts.refunds || payouts.length !== counts.payouts) {
    hold('statement_count_mismatch');
  }
  function index(rows, key, duplicate) {
    const result = new Map();
    for (const row of rows) {
      if (result.has(row[key])) hold(duplicate);
      result.set(row[key], row);
      if (row.date && row.date > asOf) hold('after_cutoff');
    }
    return result;
  }
  index(invoices, 'invoice', 'duplicate_invoice');
  index(entries, 'entry', 'duplicate_entry');
  const orders = index(invoices, 'charge', 'duplicate_invoice_charge');
  const charges = index(sales, 'charge', 'duplicate_charge');
  index(refunds.filter(row => row.adjustment != null), 'adjustment', 'duplicate_refund_adjustment');
  const batches = index(payouts, 'payout', 'duplicate_payout');
  index(deposits, 'posting', 'reused_bank_posting');
  const bank = index(deposits, 'payout', 'duplicate_deposit');
  const returned = new Map();
  const totals = new Map();
  for (const row of entries) {
    const refund = row.kind === 'refund';
    const sign = refund ? -1 : 1;
    const invoice = orders.get(row.charge);
    const sale = charges.get(row.charge);
    const payout = batches.get(row.payout);
    if (!invoice || !sale) hold('unmatched_charge');
    if (!payout) hold('missing_payout');
    if (row.date > payout?.date || row.date < sale?.date) hold('entry_date_mismatch');
    if (row.withheldTaxCents > row.grossCents || (!refund && row.feeCents < 0) ||
        row.netCents !== sign * (row.grossCents - row.withheldTaxCents) - row.feeCents) hold('entry_net_mismatch');
    if (refund) {
      const prior = returned.get(row.charge) ?? { gross: 0, withheldTax: 0, customerTax: 0, base: 0 };
      prior.gross += row.grossCents;
      prior.withheldTax += row.withheldTaxCents;
      if (row.adjustment == null || row.customerTaxCents == null) hold('missing_refund_evidence');
      if (row.customerTaxCents != null) {
        if (row.customerTaxCents < row.withheldTaxCents || row.customerTaxCents > row.grossCents) {
          hold('refund_mismatch');
        }
        prior.customerTax += row.customerTaxCents;
        prior.base += row.grossCents - row.customerTaxCents;
      }
      returned.set(row.charge, prior);
    }
    const batch = totals.get(row.payout) ?? { grossCents: 0, refundCents: 0, feeCents: 0, withheldTaxCents: 0, netCents: 0 };
    batch[refund ? 'refundCents' : 'grossCents'] += row.grossCents;
    batch.feeCents += row.feeCents;
    batch.withheldTaxCents += sign * row.withheldTaxCents;
    batch.netCents += row.netCents;
    totals.set(row.payout, batch);
  }
  for (const invoice of invoices) {
    const sale = charges.get(invoice.charge);
    if (!sale) { hold('missing_sale'); continue; }
    if (prices[invoice.cadence] !== invoice.baseCents || invoice.baseCents + invoice.taxCents !== sale.grossCents ||
        sale.withheldTaxCents > invoice.taxCents) hold('invoice_mismatch');
    const refund = returned.get(invoice.charge) ?? { gross: 0, withheldTax: 0, customerTax: 0, base: 0 };
    if (refund.gross !== invoice.refundedCents || refund.gross > sale.grossCents ||
        refund.withheldTax > sale.withheldTaxCents || refund.gross - refund.withheldTax > sale.grossCents - sale.withheldTaxCents ||
        refund.base > invoice.baseCents || refund.customerTax > invoice.taxCents ||
        refund.customerTax - refund.withheldTax > invoice.taxCents - sale.withheldTaxCents) {
      hold('refund_mismatch');
    }
  }
  for (const payout of payouts) {
    const batch = totals.get(payout.payout);
    if (!batch || Object.keys(batch).some(key => batch[key] !== payout[key])) hold('payout_mismatch');
    const deposit = bank.get(payout.payout);
    if (!deposit || deposit.netCents !== payout.netCents || deposit.date < payout.date) hold('deposit_mismatch');
  }
  if (deposits.some(row => !batches.has(row.payout))) hold('unmatched_deposit');
  const untested = ['monthly', 'annual'].filter(term => !invoices.some(row => row.cadence === term));
  if (!refunds.length) untested.push('refund');
  return { channel, stage, decision: issues.size ? 'hold' : 'matched', issues: [...issues].sort(), untested };
}

// Compare an independent seller order and receipt export to the verified
// checkout history. All keys, including payer, are local numeric aliases.
const validBundle = shape({
  settlement: valid, notices: value => value && typeof value === 'object',
  bindings: rows({
    entry: positive, invoice: positive, record: positive, event: positive, receipt: positive, payer: positive,
    adjustment: value => value === null || positive(value), baseCents: amount, taxCents: amount,
    occurredAt: value => typeof value === 'string' && value.length === 24 && Number.isFinite(Date.parse(value)) &&
      new Date(value).toISOString() === value,
  }),
});

export function checkSettlementWithNotices(input, now = Date.now()) {
  if (!validBundle(input)) throw new Error('Invalid settlement and notice evidence.');
  const { settlement, notices, bindings } = input;
  const ledger = checkSettlement(settlement, new Date(now).toISOString().slice(0, 10));
  const issues = new Set(ledger.issues);
  if (notices.channel !== ledger.channel || notices.stage !== ledger.stage ||
      notices.asOf !== settlement.asOf + 'T23:59:59.999Z') issues.add('evidence_scope_mismatch');
  if (ledger.untested.length) issues.add('untested_settlement');
  const invoices = new Map(settlement.invoices.map(row => [row.invoice, row]));
  const entries = new Map(settlement.entries.map(row => [row.entry, row]));
  const used = new Set();
  const payments = new Map();
  for (const row of bindings) {
    const invoice = invoices.get(row.invoice);
    const entry = entries.get(row.entry);
    if (used.has(row.entry) || payments.has(row.receipt)) issues.add('reused_binding');
    used.add(row.entry);
    if (!invoice || !entry || invoice.charge !== entry.charge) {
      issues.add('unmatched_binding');
      continue;
    }
    if (row.occurredAt.slice(0, 10) > entry.date || row.baseCents + row.taxCents !== entry.grossCents) {
      issues.add('receipt_mismatch');
    }
    if (entry.kind === 'sale') {
      if (row.adjustment !== null || invoice.baseCents !== row.baseCents || invoice.taxCents !== row.taxCents) {
        issues.add('receipt_mismatch');
      }
    } else if (entry.adjustment !== row.adjustment || entry.customerTaxCents !== row.taxCents) {
      issues.add('receipt_mismatch');
    }
    payments.set(row.receipt, { ...row, kind: entry.kind, charge: entry.charge, cadence: invoice.cadence });
  }
  if (entries.size !== used.size || [...entries.keys()].some(entry => !used.has(entry))) issues.add('missing_binding');
  const delivery = checkFinancialNotices(notices, now, payments);
  for (const issue of delivery.issues) issues.add(issue);
  return { channel: ledger.channel, stage: ledger.stage, decision: issues.size ? 'hold' : 'matched',
    issues: [...issues].sort(), untested: { settlement: ledger.untested, notices: delivery.untested } };
}

function exampleWithNotices() {
  const paid = { status: 'active', cadence: 'monthly', charge: 1, closed: false, fact: 'paid', adjustment: null };
  const notices = noticeExample('stripe', [
    [paid, { ...paid, status: 'refunded', fact: 'refund', adjustment: 1 }],
    [{ ...paid, charge: 2, cadence: 'annual' }],
  ]);
  notices.asOf = example.asOf + 'T23:59:59.999Z';
  const bindings = example.entries.map(entry => {
    const refund = entry.kind === 'refund';
    const record = notices.records[entry.charge - 1];
    const event = record.events[refund ? 1 : 0];
    const proof = notices.receipts.find(item => item.event === event.event);
    event.at = entry.date + 'T12:00:00.000Z';
    proof.at = entry.date + 'T12:01:00.000Z';
    const taxCents = refund ? entry.customerTaxCents : example.invoices[entry.charge - 1].taxCents;
    return { entry: entry.entry, invoice: entry.charge, record: record.record, event: event.event,
      receipt: proof.receipt, payer: record.owner, adjustment: event.state.adjustment,
      baseCents: entry.grossCents - taxCents, taxCents, occurredAt: event.at };
  });
  return { settlement: example, notices, bindings };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 3) throw new Error();
    if (process.argv[2] === '--example') console.log(JSON.stringify(example, null, 2));
    else if (process.argv[2] === '--example-with-notices') console.log(JSON.stringify(exampleWithNotices(), null, 2));
    else if (['--check', '--check-with-notices'].includes(process.argv[2])) {
      const chunks = [];
      let size = 0;
      for await (const chunk of process.stdin) {
        size += chunk.length;
        if (size > 8 * 1024 * 1024) throw new Error();
        chunks.push(chunk);
      }
      const check = process.argv[2] === '--check' ? checkSettlement : checkSettlementWithNotices;
      const result = check(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      console.log(JSON.stringify(result));
      if (result.decision === 'hold') process.exitCode = 1;
    } else throw new Error();
  } catch {
    console.error('Invalid input. Use --example or --check, optionally suffixed with -with-notices. Supply private JSON on stdin.');
    process.exitCode = 2;
  }
}
