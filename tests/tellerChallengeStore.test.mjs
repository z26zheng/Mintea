import assert from 'node:assert/strict';
import { createHash, createSecretKey, generateKeyPairSync, sign } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { createTellerPostgresChallengeStore } from '../scripts/bank-feed/teller-challenge-store.ts';
import { createTellerSandboxEnrollment } from '../scripts/bank-feed/teller-enrollment.ts';

const table = 'mintea_teller_sandbox.challenges';
const storeRole = 'mintea_teller_challenge_store';
const bindingKey = createSecretKey(Buffer.alloc(32, 4));
const alternateKey = createSecretKey(Buffer.alloc(32, 5));

function challenge(seed, extras = {}) {
  return {
    nonce: Buffer.alloc(32, seed).toString('base64url'), ownerId: 'fictional-owner',
    sessionId: 'fictional.session-secret', accountId: 'acc_fixture', institutionId: 'fixture_bank',
    expiresAt: Date.now() + 60_000, ...extras,
  };
}

test('the Teller challenge store uses private durable rows and consumes a fresh scoped nonce once', async (context) => {
  const db = new PGlite();
  async function asRole(role, operation) {
    await db.exec(`set role ${role}`);
    try { return await operation(); } finally { await db.exec('reset role'); }
  }

  const queries = [];
  function store(key = bindingKey) {
    return createTellerPostgresChallengeStore((statement, parameters) => {
      queries.push({ statement, parameters });
      return db.query(statement, parameters);
    }, key);
  }

  try {
    await db.exec('create role anon; create role authenticated; create role service_role bypassrls;');
    const setup = new URL('../scripts/bank-feed/teller-challenge-store.sql', import.meta.url);
    await db.exec(await readFile(setup, 'utf8'));

    await context.test('private schema and least-privilege runtime role', async () => {
      for (const role of ['anon', 'authenticated', 'service_role']) {
        await asRole(role, () => assert.rejects(db.query(`select * from ${table}`), { code: '42501' }));
      }
      await asRole(storeRole, () => assert.rejects(db.query(`update ${table} set account_id = 'acc_other'`), { code: '42501' }));
      const { rows } = await db.query(`select relpersistence from pg_class where oid = to_regclass($1)`, [table]);
      assert.deepEqual(rows, [{ relpersistence: 'p' }]);
      assert.throws(() => store(createSecretKey(Buffer.alloc(16))), /binding key is required/);
    });

    await context.test('digests are persisted, and a different owner, session or key cannot consume', async () => {
      const expected = challenge(1);
      await asRole(storeRole, () => store().insert(expected));
      const { rows: [row] } = await db.query(`select encode(nonce_digest, 'hex') as nonce_digest,
        encode(scope_digest, 'hex') as scope_digest, account_id, institution_id from ${table}`);
      assert.deepEqual(Object.keys(row).sort(), ['account_id', 'institution_id', 'nonce_digest', 'scope_digest']);
      assert.match(row.nonce_digest, /^[0-9a-f]{64}$/);
      assert.match(row.scope_digest, /^[0-9a-f]{64}$/);
      for (const raw of [expected.nonce, expected.ownerId, expected.sessionId]) {
        assert.equal(JSON.stringify(row).includes(raw), false);
        assert.equal(JSON.stringify(queries).includes(raw), false);
      }

      await asRole(storeRole, async () => {
        const nextServer = store();
        assert.equal(await nextServer.consume({ ...expected, ownerId: 'other-owner' }), null);
        assert.equal(await nextServer.consume({ ...expected, sessionId: 'other-session' }), null);
        assert.equal(await store(alternateKey).consume(expected), null);
        assert.deepEqual(await nextServer.consume(expected), expected);
        assert.equal(await nextServer.consume(expected), null);
      });
    });

    await context.test('simultaneous issuers retain one active challenge and only one consumer receives it', async () => {
      const candidates = [challenge(2), challenge(3)];
      await asRole(storeRole, async () => {
        const instances = [store(), store()];
        const issues = await Promise.allSettled(instances.map((instance, index) => instance.insert(candidates[index])));
        assert.equal(issues.filter(({ status }) => status === 'fulfilled').length, 1);
        const rejected = issues.find(({ status }) => status === 'rejected');
        assert.equal(rejected.reason.message, 'Could not store the Teller challenge.');
        const winner = candidates[issues.findIndex(({ status }) => status === 'fulfilled')];
        await assert.rejects(store().insert(winner), /Could not store the Teller challenge/);
        const outcomes = await Promise.all(instances.map((instance) => instance.consume(winner)));
        assert.deepEqual(outcomes.filter(Boolean), [winner]);
        assert.equal(outcomes.filter((value) => value === null).length, 1);
      });
    });

    await context.test('invalid lifetimes are rejected and the database deletes an expired nonce without returning it', async () => {
      const expected = challenge(4);
      await asRole(storeRole, async () => {
        const adapter = store();
        for (const expiresAt of [Date.now() - 1, Date.now() + 600_000]) {
          await assert.rejects(adapter.insert({ ...expected, expiresAt }), /Could not store the Teller challenge/);
        }
        await adapter.insert(expected);
      });
      await db.query(`update ${table} set expires_at_ms = 1`);
      await asRole(storeRole, () => store().consume(expected).then((result) => assert.equal(result, null)));
      const { rows } = await db.query(`select account_id from ${table}`);
      assert.deepEqual(rows, []);
    });

    await context.test('bounded cleanup keeps current rows and permits fresh issuance for an expired session', async () => {
      const previous = challenge(5);
      await asRole(storeRole, () => store().insert(previous));
      await db.query(`update ${table} set expires_at_ms = 2`);
      await db.query(`insert into ${table} (nonce_digest, scope_digest, account_id, institution_id, expires_at_ms)
        select decode(lpad(n::text, 64, '0'), 'hex'), decode(lpad((n + 1000)::text, 64, '0'), 'hex'),
          'acc_stale', 'fixture_bank', 1 from generate_series(1, 257) n`);

      const expected = challenge(6);
      await asRole(storeRole, async () => {
        const adapter = store();
        assert.equal(await adapter.pruneExpired(), 128);
        await adapter.insert(expected);
        assert.equal(await adapter.pruneExpired(), 1);
        assert.equal(await adapter.pruneExpired(), 0);
        assert.equal(await adapter.consume(previous), null);
        assert.deepEqual(await adapter.consume(expected), expected);
      });
    });

    await context.test('the enrollment handoff consumes the SQL record before reading the reviewed account', async () => {
      const key = generateKeyPairSync('ed25519');
      const target = { accountId: 'acc_review', institutionId: 'fixture_bank' };
      const scope = { ownerId: 'fictional_owner', sessionId: 'same-fictional-session' };
      const callback = { accessToken: 'fictional-access-token', user: { id: 'fixture_user' }, enrollment: { id: 'enr_fixture' } };
      let reads = 0;
      const enrollment = () => createTellerSandboxEnrollment({
        signingKey: key.publicKey, store: store(),
        transportForToken(token) {
          assert.equal(token, callback.accessToken);
          return async (url) => {
            reads++;
            assert.equal(url.href, 'https://api.teller.io/accounts/acc_review');
            return Response.json({
              id: target.accountId, institution: { id: target.institutionId }, currency: 'USD', enrollment_id: callback.enrollment.id,
              status: 'open', type: 'depository', subtype: 'checking', links: { transactions: `${url.href}/transactions` },
            });
          };
        },
      });
      await asRole(storeRole, async () => {
        const nonce = await enrollment().begin(scope, target);
        const digest = createHash('sha256').update(`${nonce}.fictional-access-token.fixture_user.enr_fixture.sandbox`).digest();
        const signatures = [sign(null, digest, key.privateKey)];
        assert.equal(await enrollment().complete(scope, nonce, callback, signatures), true);
        assert.equal(await enrollment().complete(scope, nonce, callback, signatures), false);
        assert.equal(reads, 1);
        assert.equal(JSON.stringify(queries).includes(callback.accessToken), false);
      });
    });
  } finally {
    await db.close();
  }
});
