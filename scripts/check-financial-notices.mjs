#!/usr/bin/env node
// Offline review only. Keep the inputs out of Git, logs and command arguments.
import { fileURLToPath } from 'node:url';
import { channels, checkFinancialNotices, policyFor } from './financial-notices/policy.mjs';

// Keep the initial monthly term and subsequent native annual switch in
// chronological order. These are fictional dates, never a timing policy.
function exampleAt(channel, record, index) {
  if (record === 1 && ['stripe', 'apple', 'google'].includes(channel)) {
    const dates = ['2023-01-31', '2023-02-01', '2023-02-05', '2023-03-01', ...(channel === 'stripe'
      ? ['2023-04-01', '2023-04-04', '2023-04-05', '2023-04-10', '2023-04-12', '2023-05-05']
      : ['2024-03-01', '2024-03-04', '2024-03-05', '2024-04-10', '2024-05-01',
        '2025-01-05', '2025-02-01', '2025-03-05'])];
    return dates[index] + 'T12:00:00.000Z';
  }
  if (channel === 'transfers') {
    // The first sample is still upcoming at the end of the review period.
    const firstDay = record === 1 ? 28 : 4;
    return new Date(Date.UTC(2025, 11, firstDay + index * 3, 12)).toISOString();
  }
  return new Date(Date.UTC(2023, index, record, 12)).toISOString();
}

export function noticeExample(channel, histories) {
  const { role, provider, notices, examples, derive } = policyFor(channel);
  const rules = Object.keys(notices).map(kind => ({
    kind, sender: provider, authority: 'unverified', evidence: null, supportOwner: null,
    maxDelaySeconds: null, leadSeconds: null,
  }));
  let sequence = 0;
  const receipts = [];
  const records = (histories ?? examples).map((history, i) => {
    const record = i + 1;
    const owner = 101 + i;
    const events = history.map((state, index) => ({
      event: ++sequence, version: index + 1, owner, verified: true,
      at: exampleAt(channel, record, index), effectiveAt: null, state: structuredClone(state),
    }));
    for (const { index, kind, untilIndex } of derive(history)) {
      const row = events[index];
      if (notices[kind].timing === 'before_execution') {
        const next = events[untilIndex];
        row.effectiveAt = next?.state.type === 'occurrence' ? next.at :
          new Date(Date.parse(row.at) + 7 * 86_400_000).toISOString();
      }
      receipts.push({
        receipt: receipts.length + 1, record, event: row.event, recipient: owner, role, kind, sender: provider,
        at: new Date(Date.parse(row.at) + 60_000).toISOString(), outcome: 'delivered',
        verified: false, authorized: true, contentChecked: false,
      });
    }
    return { record, owner, role, events };
  });
  return { channel, stage: 'fixture', asOf: '2025-12-31T23:59:59.999Z',
    counts: { records: records.length, events: sequence, receipts: receipts.length }, rules, records, receipts };
}

async function run([mode, channel, ...extra]) {
  if (!extra.length && channels.includes(channel)) {
    if (mode === '--example') return noticeExample(channel);
    if (mode === '--policy') {
      const { role, provider, notices } = policyFor(channel);
      return { channel, role, proposedProvider: provider, notices };
    }
  }
  if (mode !== '--check' || channel !== undefined) throw new Error();
  let size = 0;
  const chunks = [];
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > 8 * 1024 * 1024) throw new Error();
    chunks.push(chunk);
  }
  const report = checkFinancialNotices(JSON.parse(Buffer.concat(chunks).toString('utf8')));
  if (report.decision !== 'matched') process.exitCode = 1;
  return report;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    console.log(JSON.stringify(await run(process.argv.slice(2)), null, 2));
  } catch {
    console.error('Invalid input. Use --policy CHANNEL, --example CHANNEL or --check with private JSON on stdin.');
    process.exitCode = 2;
  }
}
