import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

const core = new URL('../packages/core/src/', import.meta.url);
const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
  if (['./webDownload', './webAuthStorage', './fileHandoff', './requestDeadline'].includes(specifier)) return nextResolve(specifier + '.ts', context);
  const extensionless = context.parentURL?.startsWith(core.href) && specifier.startsWith('.') && !specifier.endsWith('.mjs') && !specifier.endsWith('.ts');
  return nextResolve(extensionless ? `${specifier}.ts` : specifier, context);
} });
const { exportTransactionRevisions, verifyExportTransactionRevisions } = await import(new URL('db/export.ts', core));
const { saveTextFile } = await import('../apps/mintea/lib/saveFile.web.ts');
hooks.deregister();

const row = (id) => ({ id, account_id: 'family-account', household_id: 'household',
  updated_at: '2026-12-20T00:00:00Z', deleted_at: null, is_hidden: false, notes: 'Synthetic note' });

function reader(rows, { cap = Infinity, error = false } = {}) {
  const requests = [];
  return {
    requests,
    from(name) {
      assert.equal(name, 'transactions');
      let selected;
      const query = {
        select(fields) { assert.doesNotMatch(fields, /notes|description|amount_cents/); return query; },
        in(column, ids) { assert.equal(column, 'id'); requests.push(ids); selected = new Set(ids); return query; },
        is(column, value) { assert.deepEqual([column, value], ['deleted_at', null]); return query; },
        limit(size) { assert.ok(size <= 100); return query; },
        abortSignal() { return query; },
        then(resolve) {
          return Promise.resolve({
            data: rows.filter((entry) => selected.has(entry.id) && entry.deleted_at === null).slice(0, cap),
            error: error ? { message: 'Sensitive server detail' } : null,
          }).then(resolve);
        },
      };
      return query;
    },
  };
}

test('unchanged included transactions pass in bounded ID batches even under a lower server response cap', async () => {
  const rows = Array.from({ length: 215 }, (_, index) => row(`entry-${index}`));
  const reviewed = exportTransactionRevisions(rows);
  assert.equal(Object.hasOwn(reviewed[0], 'notes'), false);
  const fixture = reader([...rows, row('new-activity')], { cap: 30 });
  await verifyExportTransactionRevisions(fixture, reviewed);
  assert.ok(fixture.requests.length > 3);
  assert.ok(fixture.requests.every((ids) => ids.length <= 100 && !ids.includes('new-activity')));
});

test('edited, removed, moved and revised-visibility rows fail closed without exposing server detail', async () => {
  const entry = row('entry');
  const reviewed = exportTransactionRevisions([entry]);
  for (const rows of [[], [{ ...entry, deleted_at: '2026-12-21T00:00:00Z' }],
    [{ ...entry, updated_at: '2026-12-21T00:00:00Z', notes: 'Revised' }], [{ ...entry, account_id: 'different' }],
    [{ ...entry, is_hidden: true }], [{ ...entry, household_id: 'other' }]]) {
    await assert.rejects(verifyExportTransactionRevisions(reader(rows), reviewed), /Prepare the export again/);
  }
  await assert.rejects(verifyExportTransactionRevisions(reader([entry], { error: true }), reviewed),
    { message: 'Transactions changed or could not be verified. Prepare the export again.' });
  const controller = new AbortController();
  controller.abort();
  const canceled = reader([entry]);
  await assert.rejects(verifyExportTransactionRevisions(canceled, reviewed, controller.signal), { name: 'AbortError' });
  assert.deepEqual(canceled.requests, []);
});

test('web export creates a download URL only after verification and a final scope check', async (t) => {
  const { document, window } = globalThis;
  const { createObjectURL, revokeObjectURL } = URL;
  const actions = [];
  let lockGate;
  const navigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {
    locks: { request: async (_name, _options, run) => {
      actions.push('locked');
      if (lockGate) { lockGate.entered.resolve(); await lockGate.release.promise; }
      return run({});
    } },
  } });
  URL.createObjectURL = () => { actions.push('url'); return 'blob:synthetic'; };
  URL.revokeObjectURL = () => { actions.push('revoke'); };
  globalThis.document = {
    body: { appendChild() {} },
    createElement: () => ({ click: () => actions.push('click'), remove() {} }),
  };
  globalThis.window = { setTimeout: (finish) => finish() };
  t.after(() => {
    if (navigator) Object.defineProperty(globalThis, 'navigator', navigator);
    else delete globalThis.navigator;
    URL.createObjectURL = createObjectURL;
    URL.revokeObjectURL = revokeObjectURL;
    if (document === undefined) delete globalThis.document;
    else globalThis.document = document;
    if (window === undefined) delete globalThis.window;
    else globalThis.window = window;
  });

  await assert.rejects(saveTextFile('mintea-archive.json', '{}', 'application/json', () => true, async () => {
    throw new Error('Transactions changed. Prepare the archive again.');
  }), /Prepare the archive again/);
  let current = true;
  assert.equal(await saveTextFile('mintea-archive.json', '{}', 'application/json', () => current, async () => {
    current = false;
  }), false);
  assert.deepEqual(actions, []);
  assert.equal(await saveTextFile('mintea-archive.json', '{}', 'application/json', () => true, async () => {
    actions.push('verified');
  }), true);
  assert.deepEqual(actions, ['verified', 'url', 'locked', 'click', 'revoke']);

  actions.length = 0;
  lockGate = { entered: Promise.withResolvers(), release: Promise.withResolvers() };
  const controller = new AbortController();
  const waiting = saveTextFile('mintea-archive.json', '{}', 'application/json', () => true, async () => {
    actions.push('verified');
  }, { signal: controller.signal, timeoutMs: 60_000, onHandoff: () => actions.push('handed off') });
  await lockGate.entered.promise;
  controller.abort();
  lockGate.release.resolve();
  assert.equal(await waiting, false);
  assert.deepEqual(actions, ['verified', 'url', 'locked', 'revoke']);

  actions.length = 0;
  lockGate = undefined;
  assert.equal(await saveTextFile('mintea-archive.json', '{}', 'application/json', () => true, async () => {
    actions.push('verified');
  }, { signal: new AbortController().signal, timeoutMs: 60_000, onHandoff: () => actions.push('handed off') }), true);
  assert.deepEqual(actions, ['verified', 'url', 'locked', 'click', 'handed off', 'revoke']);
});
