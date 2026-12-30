import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import test from 'node:test';
import { withLedgerFixture } from '../scripts/local-ledger-fixture.mjs';
import { withLedgerEdgeWorker } from './support/ledgerEdgeWorker.mjs';

const checked = result => {
  assert.ifError(result.error);
  return result.data;
};
const fixtures = { skip: process.env.MINTEA_LOCAL_PLAID_PERMISSION_WORKERS !== '1' };
const itemId = 'synthetic-item';
const early = '2097-06-01T00:00:00Z';
const later = '2098-06-01T00:00:00Z';
const expired = '2020-01-01T00:00:00Z';
const snapshot = account_id => ({
  account_id, balances: { current: account_id === 'keep' ? 12.34 : 999, iso_currency_code: 'USD' },
});
const encode = input => Buffer.from(JSON.stringify(input)).toString('base64url');
const bankHoldFixtureSql = `
  create function public.qa_seed_unfinished_bank_setup(
    reader uuid, home uuid, login uuid, fingerprint text, bridge_connection uuid,
    bank_account uuid, bank_transaction uuid
  ) returns void language sql security definer set search_path = '' as $$
    insert into public.plaid_exchange_requests
      (owner_user_id, household_id, session_id, membership_token, token_fingerprint, environment,
       attempt_id, lease_expires_at, staged_at, provider_item_id, provider_access_token)
    select reader, home, login, member.membership_token, fingerprint, 'production',
      gen_random_uuid(), clock_timestamp() - interval '1 minute', clock_timestamp() - interval '1 minute',
      'fixture-unfinished-item', 'fixture-unfinished-credential'
    from public.household_members member where member.household_id = home and member.user_id = reader;
    insert into mintea_bridge.connections (owner_id, household_id, connection_id, envelope)
    values (reader, home, bridge_connection, 'v1:AAAAAAAAAAAAAAAA:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA');
    insert into public.transactions (id, household_id, account_id, plaid_transaction_id, date, amount_cents, currency, description)
    values (bank_transaction, home, bank_account, 'fixture-posted-purchase', '2025-01-01', -32, 'USD', 'Fictional retained purchase');
    select mintea_bridge.set_activity_enabled(true);
  $$;
  revoke all on function public.qa_seed_unfinished_bank_setup(uuid, uuid, uuid, text, uuid, uuid, uuid)
    from public, anon, authenticated;
  grant execute on function public.qa_seed_unfinished_bank_setup(uuid, uuid, uuid, text, uuid, uuid, uuid)
    to service_role;
`;

test('the live setup hold preserves late private authorization, owner withdrawal and history through the actual workers', fixtures, async () => {
  const signal = AbortSignal.timeout(110_000);
  await withLedgerFixture(async ({ service, client, edge, readers }) => {
    const { owner, member } = readers;
    const { household_id } = checked(await client(owner).from('profiles').select('household_id').eq('id', owner.id).single());
    checked(await service.from('households').update({ plaid_environment: 'production' }).eq('id', household_id));
    const common = { household_id, owner_user_id: owner.id };
    const { id } = checked(await service.from('plaid_items').insert({
      ...common, plaid_item_id: 'fixture-existing-item', plaid_environment: 'production', status: 'revoked', consent_expires_at: later,
    }).select('id').single());
    const { id: pendingId } = checked(await service.from('plaid_items').insert({
      ...common, plaid_item_id: 'fixture-partial-item', plaid_environment: 'production', setup_pending: true,
    }).select('id').single());
    checked(await service.from('plaid_item_secrets').insert([
      { item_id: id, access_token: 'fixture-existing-credential' }, { item_id: pendingId, access_token: 'fixture-partial-credential' },
    ]));
    const { id: accountId } = checked(await service.from('accounts').insert({
      ...common, plaid_item_id: id, plaid_account_id: 'fixture-existing-account', name: 'Fictional account',
      current_balance_cents: 200, currency: 'USD', visibility: 'private',
    }).select('id').single());
    const transactionId = randomUUID();
    const lateToken = 'public-production-fixture-late';
    const connectionId = randomUUID();
    checked(await service.rpc('qa_seed_unfinished_bank_setup', {
      reader: owner.id, home: household_id, login: owner.session,
      fingerprint: createHash('sha256').update(lateToken).digest('hex'), bridge_connection: connectionId,
      bank_account: accountId, bank_transaction: transactionId,
    }));
    const calls = [];
    await withLedgerEdgeWorker({
      edge, readers, signal, script: new URL('../scripts/local-plaid-permission-worker.mjs', import.meta.url),
      variables: {
        PLAID_CLIENT_ID: 'fictional-client', PLAID_SECRET_PRODUCTION: 'fictional-provider-key', PLAID_COUNTRY_CODES: 'US,CA',
        MINTEA_PLAID_PRODUCTION_ENROLLMENT: 'pilot', MINTEA_PLAID_PRODUCTION_PILOT_USER_ID: owner.id,
        MINTEA_PLAID_PAID_CONNECT_ENABLED: 'true', MINTEA_SIMPLEFIN_ENABLED: 'true', MINTEA_SIMPLEFIN_SCOPE: 'all',
        MINTEA_SIMPLEFIN_ENCRYPTION_KEY: Buffer.alloc(32).toString('base64'),
      },
      provider: async ({ url, body }) => {
        assert.equal(url.pathname, '/fixture/item/remove');
        const { access_token } = JSON.parse(body);
        assert.equal(access_token, 'fixture-existing-credential');
        calls.push(url.pathname);
        return { request_id: 'provider-fixture-removal' };
      },
    }, async ({ address, bearer }) => {
      const send = async (path, body, expected, reader = owner) => {
        const response = await fetch(address + path, {
          method: 'POST', headers: { Authorization: bearer(reader), 'Content-Type': 'application/json' },
          body: JSON.stringify(body), signal,
        });
        const raw = await response.text();
        assert.doesNotMatch(raw, /fixture-(?:existing|partial|unfinished)-credential/);
        assert.equal(response.status, expected, raw);
        if (expected === 503 && path !== 'simplefin-connect') {
          assert.equal(response.headers.get('Cache-Control'), 'private, no-store');
        }
        return JSON.parse(raw);
      };
      const plaidPause = 'PLAID_PRODUCTION_ENROLLMENT_PAUSED';
      const repairPause = 'PLAID_PRODUCTION_REPAIR_PAUSED';
      for (const client of [{ platform: 'web' }, { platform: 'ios', iosRedirectUri: null }, { platform: 'android' }]) {
        assert.equal((await send('plaid-link-token', { ...client, environment: 'sandbox' }, 503)).code, plaidPause);
        assert.equal((await send('plaid-link-token', { ...client, itemId: id }, 503)).code, repairPause);
      }
      assert.equal((await send('plaid-sync', { itemId: id, afterReconnect: true }, 503)).code, repairPause);
      assert.equal((await send('plaid-sync', { itemId: pendingId, transactionsOnly: true }, 200)).pausedConnections, 1);
      await send('plaid-link-token', { platform: 'web', itemId: id }, 404, member);
      await send('plaid-sync', { itemId: id, afterReconnect: true }, 404, member);
      assert.deepEqual(await send('plaid-exchange', { action: 'availability-v1' }, 200),
        { availability: 'unavailable', periodEndsAt: null });
      for (const body of [
        { publicToken: lateToken }, { action: 'continue-link', publicToken: lateToken },
        { action: 'finish-saved', selector: 'a'.repeat(64) },
      ]) assert.equal((await send('plaid-exchange', body, 503)).code, plaidPause);
      assert.deepEqual(await send('plaid-exchange', { action: 'review-saved' }, 200), { review: null });
      assert.deepEqual(await send('plaid-exchange', { action: 'status' }, 200), { status: 'pending' });
      assert.deepEqual(await send('plaid-exchange', { action: 'status' }, 200, member), { status: 'none' });
      const bridge = { ownerId: owner.id, householdId: household_id };
      assert.deepEqual(await send('simplefin-connect', { ...bridge, action: 'status' }, 200),
        { enabled: false, connectionId, refreshAfter: null });
      await send('simplefin-connect', { ...bridge, action: 'claim', setupToken: 'previously-issued' }, 503);
      await send('simplefin-connect', { ...bridge, action: 'read', connectionId }, 503);
      await send('simplefin-connect', { ...bridge, action: 'forget', connectionId }, 403, member);
      assert.deepEqual(await send('simplefin-connect', { ...bridge, action: 'forget', connectionId }, 200),
        { enabled: false, connectionId: null, refreshAfter: null });
      assert.deepEqual(calls, []);
      assert.deepEqual(checked(await service.from('plaid_items').select('id').eq('household_id', household_id))
        .map(item => item.id).sort(), [id, pendingId].sort());

      await send('plaid-remove', { itemId: id, mode: 'keep' }, 404, member);
      const removed = await send('plaid-remove', { itemId: id, mode: 'keep' }, 200);
      assert.equal(removed.accountsKept, 1);
      assert.deepEqual(await send('plaid-remove', { itemId: id, mode: 'keep' }, 200), removed);
      assert.deepEqual(calls, ['/fixture/item/remove']);
      assert.deepEqual(checked(await client(owner).from('accounts')
        .select('plaid_item_id,current_balance_cents,visibility').eq('id', accountId).single()),
        { plaid_item_id: null, current_balance_cents: 200, visibility: 'private' });
      assert.deepEqual(checked(await client(member).from('accounts').select('id').eq('id', accountId)), []);
      assert.deepEqual(checked(await client(owner).from('transactions').select('amount_cents,description').eq('id', transactionId).single()),
        { amount_cents: -32, description: 'Fictional retained purchase' });
      assert.deepEqual(checked(await client(member).from('transactions').select('id').eq('id', transactionId)), []);
      assert.deepEqual(await send('plaid-exchange', { action: 'status' }, 200), { status: 'pending' });
    });
  }, signal, { fixtureSql: bankHoldFixtureSql, serviceAccess: true, edgeAccess: true });
});

function fixtureSigner() {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const key = { ...publicKey.export({ format: 'jwk' }), kid: randomUUID(), expired_at: null };
  const token = (body, age = 0) => {
    const header = encode({ alg: 'ES256', kid: key.kid });
    const claims = encode({ iat: Math.floor(Date.now() / 1000) - age,
      request_body_sha256: createHash('sha256').update(body).digest('hex') });
    const signed = header + '.' + claims;
    const signature = sign('sha256', Buffer.from(signed), { key: privateKey, dsaEncoding: 'ieee-p1363' });
    return signed + '.' + signature.toString('base64url');
  };
  return { key, token };
}

test('signed permission events, overlapping provider responses, scoped sync, withdrawal and owner repair through PostgREST', fixtures, async () => {
  const signal = AbortSignal.timeout(110_000);
  await withLedgerFixture(async ({ service, client, edge, readers }) => {
    const { owner, member } = readers;
    const { household_id } = checked(await client(owner).from('profiles').select('household_id').eq('id', owner.id).single());
    const common = { household_id, owner_user_id: owner.id };
    const { id } = checked(await service.from('plaid_items').insert({
      ...common, plaid_item_id: itemId, plaid_environment: 'sandbox', consent_expires_at: later,
    }).select('id').single());
    checked(await service.from('plaid_item_secrets').insert({ item_id: id, access_token: 'synthetic-access' }));
    const bankAccounts = checked(await service.from('accounts').insert(['keep', 'withdrawn'].map(plaid_account_id => ({
      ...common, plaid_item_id: id, plaid_account_id, name: 'Fictional account', current_balance_cents: 200, currency: 'USD',
    }))).select('id,plaid_account_id'));
    const oldLogo = 'https://images.example.test/legacy/books.png';
    const books = checked(await service.from('merchants').insert({
      household_id, account_id: bankAccounts.find(row => row.plaid_account_id === 'keep').id,
      name: 'Books', logo_url: oldLogo,
    }).select('id').single());
    const seeded = checked(await service.rpc('apply_scoped_plaid_transaction_sync', {
      p_item_id: id, p_household_id: household_id, p_start_cursor: null, p_next_cursor: 'seed',
      p_started_at: new Date().toISOString(), p_permission_revision: null, p_initial_history_complete: false,
      p_accounts: [], p_removed: [], p_changes: [{ operation: 'added', plaid_account_id: 'withdrawn', amount_cents: -125,
        original_description: 'Retained receipt', merchant_name: 'Fixture', currency: 'USD', is_pending: false,
        date: '2026-01-01', plaid_transaction_id: 'existing' }],
    }).single());
    assert.equal(seeded.added, 1);
    const state = () => service.from('plaid_items').select('status,transactions_cursor,consent_expires_at,updated_at')
      .eq('id', id).single().then(checked);
    const scope = () => service.rpc('read_plaid_permission_dispatch', { p_item_id: id, p_household_id: household_id,
      p_kind: 'transactions', p_claim_id: null, p_observation_at: null, p_expires_at: null }).then(checked);
    const signer = fixtureSigner();
    const calls = [];
    let currentItem = { item_id: itemId, consent_expiration_time: early, error: null, consented_products: ['transactions'] };
    let delayed;
    let permissionIds = ['keep', 'withdrawn'];
    let wrongBank = false;
    let pauseTransaction;
    let laggingPage = false;
    const cardLabel = Array(4).fill(String(42).repeat(2)).join('—');
    const provider = async ({ url, method, body }) => {
      assert.equal(method, 'POST');
      const args = JSON.parse(body);
      const path = url.pathname.slice('/fixture'.length);
      calls.push(path);
      if (path === '/webhook_verification_key/get') {
        assert.equal(args.key_id, signer.key.kid);
        return { key: signer.key };
      }
      assert.equal(args.access_token, 'synthetic-access');
      if (path === '/item/get') {
        const item = currentItem;
        if (delayed) {
          const hold = delayed;
          delayed = null;
          hold.started.resolve();
          await hold.release.promise;
        }
        return { item };
      }
      if (path === '/accounts/get') {
        if (args.options) assert.deepEqual(args.options.account_ids, ['keep']);
        return { item: wrongBank ? { ...currentItem, item_id: 'a-different-bank' } : currentItem,
          accounts: permissionIds.map(snapshot) };
      }
      assert.equal(path, '/transactions/sync');
      if (pauseTransaction) {
        const hold = pauseTransaction;
        pauseTransaction = null;
        hold.started.resolve();
        await hold.release.promise;
      }
      if (args.cursor !== 'seed') return { added: [], modified: [], removed: [], has_more: false, next_cursor: 'latest' };
      return {
        added: [
          { account_id: 'withdrawn', transaction_id: 'must-not-import', unofficial_currency_code: 'invalid' },
          { account_id: 'keep', transaction_id: 'permitted', amount: 1.25, name: 'Lunch', iso_currency_code: 'USD',
            logo_url: 'https://images.example.test/provider/fictional-shop.png',
            personal_finance_category: { primary: 'MEDICAL', detailed: 'MEDICAL_OTHER_MEDICAL', confidence_level: 'HIGH' },
            date: '2026-01-02', pending: false },
          { account_id: 'keep', transaction_id: 'redacted', amount: 2.5, name: cardLabel, iso_currency_code: 'USD',
            date: '2026-01-03', pending: false, logo_url: 'https://fixture.example.test/image' },
          { account_id: 'keep', transaction_id: 'safe-name', amount: 3.75, name: 'Cedar shop', merchant_name: cardLabel,
            iso_currency_code: 'USD', date: '2026-01-04', pending: false },
          { account_id: 'keep', transaction_id: 'safe-merchant', amount: 5, name: cardLabel, merchant_name: 'Books',
            logo_url: 'https://images.example.test/provider/new-books.png',
            iso_currency_code: 'USD', date: '2026-01-05', pending: false },
        ],
        modified: [], removed: [{ transaction_id: 'existing' }], has_more: laggingPage, next_cursor: 'accepted',
      };
    };
    await withLedgerEdgeWorker({
      edge, readers, signal, provider, script: new URL('../scripts/local-plaid-permission-worker.mjs', import.meta.url),
      variables: { PLAID_CLIENT_ID: 'fictional-client', PLAID_SECRET_SANDBOX: 'fictional-provider-key' },
    }, async ({ address, bearer }) => {
      const event = (code, extra = {}) => JSON.stringify({
        webhook_type: 'ITEM', item_id: itemId, webhook_code: code, environment: 'sandbox', ...extra,
      });
      const send = async (body, { expected = 200, token = signer.token(body) } = {}) => {
        const response = await fetch(address + 'plaid-webhook', {
          method: 'POST', headers: { 'Content-Type': 'application/json', 'plaid-verification': token }, body, signal,
        });
        const raw = await response.text();
        assert.doesNotMatch(raw, /synthetic-access|withdrawn|synthetic-item|private provider|must-not-import/);
        assert.equal(response.status, expected, raw);
        return JSON.parse(raw);
      };
      const txEvent = event('SYNC_UPDATES_AVAILABLE', { webhook_type: 'TRANSACTIONS' });
      const revoke = event('USER_ACCOUNT_REVOKED', { account_id: 'withdrawn' });
      const change = event('CONSENT_UPDATED', { consent_expiration_time: expired }); // stale webhook payload
      const original = await state();
      await send(revoke, { expected: 401, token: signer.token(change) });
      await send(change, { expected: 401, token: signer.token(change, 600) });
      await send(event('CONSENT_UPDATED', { environment: 'production' }), { expected: 401 });
      assert.deepEqual(await state(), original);
      assert.deepEqual(calls.splice(0), ['/webhook_verification_key/get']);

      // A retry after a bad account snapshot must not create a gap.
      wrongBank = true;
      await send(revoke, { expected: 503 });
      assert.deepEqual(await scope(), { budget_ms: 0 });
      assert.equal((await send(txEvent)).refreshPaused, true);
      assert.deepEqual(calls.splice(0), ['/item/get', '/accounts/get']);
      wrongBank = false;
      await send(revoke);
      const duplicate = await send(revoke);
      assert.equal(duplicate.handled, 'USER_ACCOUNT_REVOKED');
      assert.deepEqual((await scope()).account_ids, ['keep']);
      assert.equal((await state()).status, 'good');
      assert.equal(Date.parse((await state()).consent_expires_at), Date.parse(early));

      const earlierRead = { started: Promise.withResolvers(), release: Promise.withResolvers() };
      delayed = earlierRead;
      const older = send(change);
      await Promise.race([earlierRead.started.promise, older.then(() => assert.fail('Expected Item verification'))]);
      try {
        assert.equal((await scope()).budget_ms, 0);
        currentItem = { ...currentItem, consent_expiration_time: later };
        await send(change);
      } finally { earlierRead.release.resolve(); }
      assert.equal((await older).ignored, true);
      assert.equal(Date.parse((await state()).consent_expires_at), Date.parse(later));
      assert.deepEqual((await scope()).account_ids, ['keep']);

      // A scope revision during pagination must stop page two. The commit
      // checks the revision too, including changes during a one-page reply.
      for (laggingPage of [false, true]) {
        const hold = { started: Promise.withResolvers(), release: Promise.withResolvers() };
        pauseTransaction = hold;
        const pending = send(txEvent);
        await Promise.race([hold.started.promise, pending.then(() => assert.fail('Expected transaction page'))]);
        try { await send(change); } finally { hold.release.resolve(); }
        assert.equal((await pending).refreshPaused, true);
        assert.equal((await state()).transactions_cursor, 'seed');
      }
      assert.equal(calls.filter(path => path === '/transactions/sync').length, 2);
      laggingPage = false;
      const completed = await send(txEvent);
      assert.equal(completed.added, 4);
      assert.equal(completed.removed, 0);
      assert.equal(completed.accountsUpdated, 1);
      const purchase = checked(await service.from('transactions').select('amount_cents,category_id,plaid_category')
        .eq('household_id', household_id).eq('plaid_transaction_id', 'permitted').single());
      const fallback = checked(await service.from('categories').select('id').eq('household_id', household_id)
        .eq('system_key', 'uncategorized').single());
      assert.deepEqual(purchase, { amount_cents: -125, category_id: fallback.id, plaid_category: null });
      assert.deepEqual(checked(await service.from('accounts').select('plaid_account_id,current_balance_cents')
        .eq('plaid_item_id', id).order('plaid_account_id')), [
        { plaid_account_id: 'keep', current_balance_cents: 1234 },
        { plaid_account_id: 'withdrawn', current_balance_cents: 200 },
      ]);
      assert.deepEqual(checked(await service.from('transactions').select('plaid_transaction_id,deleted_at')
        .eq('household_id', household_id).order('plaid_transaction_id')), [
        { plaid_transaction_id: 'existing', deleted_at: null }, { plaid_transaction_id: 'permitted', deleted_at: null },
        { plaid_transaction_id: 'redacted', deleted_at: null }, { plaid_transaction_id: 'safe-merchant', deleted_at: null },
        { plaid_transaction_id: 'safe-name', deleted_at: null },
      ]);
      const postings = checked(await client(owner).from('transactions')
        .select('description,original_description,merchant_id,amount_cents,needs_review')
        .eq('household_id', household_id).gte('date', '2026-01-02').order('date'));
      // Use comparisons only. Never print an unexpected provider label.
      assert.equal(postings.length, 4);
      assert.equal(postings[0].description === 'Lunch' && postings[0].amount_cents === -125, true);
      assert.equal(postings[1].description === 'Bank description withheld' && postings[1].original_description === null &&
        postings[1].amount_cents === -250 && postings[1].merchant_id === null && postings[1].needs_review, true);
      assert.equal(postings[2].description === 'Cedar shop' && postings[2].original_description === 'Cedar shop' &&
        postings[2].amount_cents === -375 && postings[2].merchant_id === null, true);
      assert.equal(postings[3].description === 'Books' && postings[3].original_description === null &&
        postings[3].amount_cents === -500 && postings[3].merchant_id === books.id, true);
      const merchants = checked(await service.from('merchants').select('id,name,logo_url').eq('household_id', household_id));
      assert.equal(merchants.some(row => row.id === postings[0].merchant_id && row.name === 'Lunch' && row.logo_url === null), true);
      assert.equal(merchants.some(row => row.id === books.id && row.logo_url === oldLogo), true);
      assert.equal(merchants.some(row => row.name.includes(cardLabel) || row.name === 'Bank description withheld'), false);

      calls.length = 0;
      currentItem = { ...currentItem, consent_expiration_time: expired };
      assert.equal((await send(change)).refreshPaused, true);
      await send(event('LOGIN_REPAIRED', { consent_expiration_time: later }));
      assert.equal(Date.parse((await state()).consent_expires_at), Date.parse(expired));
      assert.equal((await send(txEvent)).refreshPaused, true);
      assert.deepEqual(calls, ['/item/get']);
      currentItem = { ...currentItem, consent_expiration_time: later };
      permissionIds = ['keep'];
      await send(change);
      assert.deepEqual((await scope()).account_ids, ['keep']);
      // A delayed repair or expiration notice cannot replace an active
      // login failure. Even a genuine repair alone cannot extend consent.
      await send(event('ERROR', { error: { error_code: 'ITEM_LOGIN_REQUIRED' } }));
      currentItem = { ...currentItem, error: { error_code: 'ITEM_LOGIN_REQUIRED', error_message: 'private provider text' } };
      await send(event('LOGIN_REPAIRED', { consent_expiration_time: null }));
      await send(event('PENDING_EXPIRATION', { consent_expiration_time: expired }));
      await send(event('PENDING_DISCONNECT'));
      await send(event('ERROR', { error: { error_code: 'INSTITUTION_DOWN' } }));
      assert.equal((await state()).status, 'login_required');
      assert.equal((await scope()).budget_ms, 0);
      assert.equal(Date.parse((await state()).consent_expires_at), Date.parse(later));
      currentItem = { ...currentItem, error: null, consent_expiration_time: null };
      await send(event('LOGIN_REPAIRED'));
      assert.equal((await state()).status, 'good');
      assert.equal(Date.parse((await state()).consent_expires_at), Date.parse(later));
      assert.deepEqual((await scope()).account_ids, ['keep']);
      await send(event('USER_PERMISSION_REVOKED'));
      await send(event('USER_PERMISSION_REVOKED'));
      await send(event('LOGIN_REPAIRED'));
      assert.equal((await send(change)).ignored, true);
      assert.equal((await state()).status, 'revoked');
      assert.equal((await scope()).budget_ms, 0);
      const repair = reader => fetch(address + 'plaid-sync', {
        method: 'POST', headers: { Authorization: bearer(reader), 'Content-Type': 'application/json' },
        body: JSON.stringify({ itemId: id, afterReconnect: true }), signal,
      });
      assert.equal((await repair(member)).status, 404);
      permissionIds = ['keep', 'withdrawn'];
      const repaired = await repair(owner);
      const receipt = await repaired.json();
      assert.equal(repaired.status, 200, JSON.stringify(receipt));
      assert.equal(receipt.reconnectVerified, true);
      assert.equal((await state()).status, 'good');
      assert.deepEqual((await scope()).account_ids, permissionIds);
      assert.ok(!calls.includes('/accounts/balance/get'));
      assert.ok(!calls.includes('/item/remove'));
    });
  }, signal, { serviceAccess: true, edgeAccess: true });
});

test('a signed permission change during repair of a revoked Item fences even a healthy late snapshot', fixtures, async () => {
  const signal = AbortSignal.timeout(110_000);
  await withLedgerFixture(async ({ service, client, edge, readers }) => {
    const { owner } = readers;
    const { household_id } = checked(await client(owner).from('profiles').select('household_id').eq('id', owner.id).single());
    const signer = fixtureSigner();
    let held;
    let reads = 0;
    const provider = async ({ url, body }) => {
      if (url.pathname === '/fixture/webhook_verification_key/get') return { key: signer.key };
      const { access_token } = JSON.parse(body);
      assert.equal(access_token, held.token);
      const item = { item_id: held.bank, consent_expiration_time: later, error: null, consented_products: ['transactions'] };
      if (url.pathname === '/fixture/item/get') return { item };
      if (url.pathname === '/fixture/accounts/get') {
        held.started.resolve();
        await held.release.promise;
        return { item, accounts: [snapshot('keep'), snapshot('withdrawn')] };
      }
      assert.equal(url.pathname, '/fixture/transactions/sync');
      reads++;
      return { added: [], modified: [], removed: [], next_cursor: 'late', has_more: false };
    };
    await withLedgerEdgeWorker({
      edge, readers, signal, provider, script: new URL('../scripts/local-plaid-permission-worker.mjs', import.meta.url),
      variables: { PLAID_CLIENT_ID: 'fictional-client', PLAID_SECRET_SANDBOX: 'fictional-provider-key' },
    }, async ({ address, bearer }) => {
      for (const code of ['USER_ACCOUNT_REVOKED', 'CONSENT_UPDATED']) {
        held = { bank: randomUUID(), token: randomUUID(), started: Promise.withResolvers(), release: Promise.withResolvers() };
        const { id } = checked(await service.from('plaid_items').insert({
          household_id, owner_user_id: owner.id, plaid_item_id: held.bank, plaid_environment: 'sandbox',
        }).select('id').single());
        checked(await service.from('plaid_item_secrets').insert({ item_id: id, access_token: held.token }));
        checked(await service.from('plaid_items').update({ status: 'revoked' }).eq('id', id));
        const repair = fetch(address + 'plaid-sync', {
          method: 'POST', headers: { Authorization: bearer(owner), 'Content-Type': 'application/json' },
          body: JSON.stringify({ itemId: id, afterReconnect: true }), signal,
        });
        try {
          await Promise.race([held.started.promise, repair.then(() => assert.fail('Expected owner repair snapshot'))]);
          const body = JSON.stringify({ webhook_type: 'ITEM', webhook_code: code, item_id: held.bank, environment: 'sandbox',
            ...(code === 'USER_ACCOUNT_REVOKED' ? { account_id: 'withdrawn' } : {}) });
          const notification = await fetch(address + 'plaid-webhook', {
            method: 'POST', headers: { 'Content-Type': 'application/json', 'plaid-verification': signer.token(body) },
            body, signal,
          });
          assert.equal(notification.status, 200);
          await notification.json();
        } finally {
          held.release.resolve();
        }
        const result = await (await repair).json();
        assert.equal(result.reconnectVerified, false, code);
        assert.equal(reads, 0);
        assert.deepEqual(checked(await service.from('plaid_items').select('status,transactions_cursor').eq('id', id).single()),
          { status: 'revoked', transactions_cursor: null });
        assert.deepEqual(checked(await service.rpc('read_plaid_permission_dispatch', {
          p_item_id: id, p_household_id: household_id, p_kind: 'transactions', p_claim_id: null,
          p_observation_at: null, p_expires_at: null,
        })), { budget_ms: 0 });
      }
    });
  }, signal, { serviceAccess: true, edgeAccess: true });
});
