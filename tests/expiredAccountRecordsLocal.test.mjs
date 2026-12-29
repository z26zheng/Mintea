import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { withLedgerFixture } from '../scripts/local-ledger-fixture.mjs';

// Test-only bridge in the disposable database. The deployed operation has
// no web or service role grant. The bridge never returns row identifiers.
const fixtureSql = `
  insert into mintea_registration.pending_signup(digest,market,notice,declared_at)
    select sha256(convert_to(i::text,'UTF8')), 'US','fixture', '2000-01-01'::timestamptz + i*interval '1 day'
    from generate_series(1,2) i;
  insert into mintea_account_deletion.outcome_receipts(token_digest,expires_at,is_confirmed)
    select repeat(i::text,64), '2000-01-01'::timestamptz + i*interval '1 day', true
    from generate_series(1,2) i;
  create function public.qa_expired_batch(kind text, review text) returns jsonb
  language sql security definer set search_path = '' as $$
    select to_jsonb(b) from mintea_ephemeral_retention.prune(kind, '2000-02-01', 1, review) b;
  $$;
  create function public.qa_lock_earliest() returns void language plpgsql security definer set search_path = '' as $$
  begin
    perform 1 from mintea_registration.pending_signup order by declared_at limit 1 for update;
    perform 1 from mintea_account_deletion.outcome_receipts order by expires_at limit 1 for update;
    perform pg_advisory_xact_lock(112358);
    perform pg_sleep(2);
    -- Simulate an ordinary expiry prune superseding the reviewed batch.
    delete from mintea_registration.pending_signup where declared_at < '2000-01-03';
    delete from mintea_account_deletion.outcome_receipts where expires_at < '2000-01-03';
  end;
  $$;
  create function public.qa_expiry_busy() returns boolean language sql security definer set search_path = '' as $$
    select not pg_try_advisory_xact_lock(112358);
  $$;
  revoke all on function public.qa_expired_batch(text,text), public.qa_lock_earliest(), public.qa_expiry_busy()
    from public, anon, authenticated;
  grant execute on function public.qa_expired_batch(text,text), public.qa_lock_earliest(), public.qa_expiry_busy() to service_role;
`;
test('a concurrent expiry cannot substitute the next row for a reviewed signup or deletion receipt', {
  skip: process.env.MINTEA_LOCAL_ENROLLMENT_QA !== '1', timeout: 120000,
}, async t => {
  await withLedgerFixture(async ({ service, client, readers }) => {
    const reader = client(readers.owner);
    assert.equal((await reader.rpc('read_mintea_declaration')).data, 'US');
    assert.equal((await reader.rpc('withdraw_mintea_declaration')).error, null);
    assert.equal((await reader.rpc('read_mintea_declaration')).data, 'withdrawn');
    assert.equal((await client(readers.outsider).rpc('read_mintea_declaration')).data, 'US');
    const review = (kind, receipt = null) => service.rpc('qa_expired_batch', { kind, review: receipt });
    const receipts = new Map();
    for (const kind of ['signup', 'deletion']) {
      const { data, error } = await review(kind);
      assert.equal(error, null);
      assert.equal(data.eligible_count, 1);
      receipts.set(kind, data.review_digest);
    }
    const pending = Promise.resolve(service.rpc('qa_lock_earliest'));
    try {
      const deadline = Date.now() + 6000;
      while (!(await service.rpc('qa_expiry_busy')).data) {
        assert.ok(Date.now() < deadline, 'The competing transaction did not start.');
        await delay(20);
      }
      for (const [kind, digest] of receipts) {
        assert.equal((await review(kind, digest)).error?.code, '40001');
      }
      assert.equal((await service.rpc('qa_expiry_busy')).data, true, 'The lock should still be held.');
    } finally {
      assert.equal((await pending).error, null);
    }
    for (const [kind, digest] of receipts) {
      assert.equal((await review(kind, digest)).error?.code, '40001');
      const next = (await review(kind)).data;
      assert.equal(next.eligible_count, 1);
      assert.notEqual(next.review_digest, digest);
      assert.equal((await review(kind, next.review_digest)).data.applied_count, 1);
      assert.equal((await review(kind)).data.eligible_count, 0);
    }
  }, t.signal, { serviceAccess: true, fixtureSql });
});
