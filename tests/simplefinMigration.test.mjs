import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { scenario, rows, owner, member, outsider, home, otherHome } from './support/household.mjs';

const denied = (error) => error.code === '42501';
const changed = (error) => error.code === '40001';
const envelope = 'v1:' + 'a'.repeat(16) + ':' + 'b'.repeat(64);
const empty = { eligible: true, connectionId: null, refreshAfter: null };

test('SimpleFIN checks a live owner, serializes provider requests, and removes access with membership', () =>
  scenario(async (db) => {
    const session = randomUUID();
    const sibling = randomUUID();
    await db.query("insert into auth.sessions values ($1,$2,'aal1'), ($3,$4,'aal1')", [session, owner, sibling, member]);
    async function asRole(role, run) {
      await db.exec('set role ' + role);
      try { return await run(); } finally { await db.exec('reset role'); }
    }
    const call = (action, { actor = owner, family = home, device = session, assurance = 'aal1',
      id = null, vault = null, zone = null, role = 'service_role' } = {}) => asRole(role, async () => (
      await rows(db, 'select public.simplefin_connection_action($1,$2,$3,$4,$5,$6,$7,$8) as answer',
        [action, actor, family, device, assurance, id, vault, zone]))[0].answer);
    for (const role of ['anon', 'authenticated', 'service_role']) {
      await assert.rejects(asRole(role, () => db.exec('select * from mintea_bridge.connections')), denied);
      if (role !== 'service_role') await assert.rejects(call('status', { role }), denied);
    }
    assert.deepEqual(await call('status'), empty);
    for (const mismatch of [{ device: sibling }, { device: randomUUID() }, { family: otherHome },
      { actor: outsider }, { actor: member }, { assurance: 'aal2' }]) {
      await assert.rejects(call('begin', mismatch), denied);
    }
    const { connectionId: expired } = await call('begin');
    await assert.rejects(call('begin'), changed);
    assert.deepEqual(await call('status'), { ...empty, claimState: 'pending' });
    assert.deepEqual(await call('status', { actor: member, device: sibling }), empty);
    await db.exec("update mintea_bridge.connections set claiming_until = now() - interval '1 second'");
    await assert.rejects(call('finish', { id: expired, vault: envelope }), changed);
    assert.deepEqual(await call('status'), { ...empty, claimState: 'unconfirmed' });
    const { connectionId: id } = await call('begin');
    assert.notEqual(id, expired);
    await assert.rejects(call('finish', { id: expired, vault: envelope }), changed);
    await assert.rejects(call('finish', { id, vault: 'unsealed' }), (error) => error.code === '23514');
    const linked = { ...empty, connectionId: id };
    assert.deepEqual(await call('finish', { id, vault: envelope }), linked);
    await assert.rejects(call('finish', { id, vault: envelope }), changed);
    await assert.rejects(call('begin'), changed);
    assert.deepEqual(await call('status'), linked);
    assert.deepEqual(await call('status', { actor: member, device: sibling }), empty);
    for (const action of ['forget','read']) {
      await assert.rejects(call(action, { actor: member, device: sibling, id }), changed);
    }
    const { calendar, envelope: sealed } = await call('read', { id });
    assert.equal(calendar, 'Etc/GMT+12');
    assert.equal(sealed, envelope);
    await assert.rejects(call('read', { id }), (error) => error.code === '54000');
    const limited = await call('status');
    assert.deepEqual({ ...limited, refreshAfter: null }, linked);
    assert.ok(Number.isFinite(Date.parse(limited.refreshAfter)));
    assert.deepEqual(await call('verify', { id, zone: calendar }), limited);
    await assert.rejects(call('verify', { id, zone: 'UTC' }), changed);
    await db.query("insert into auth.mfa_factors values ($1,'verified')", [owner]);
    await assert.rejects(call('verify', { id, zone: calendar }), denied);
    await db.query("update auth.sessions set aal = 'aal2' where id=$1", [session]);
    await assert.rejects(call('forget', { id }), denied);
    assert.deepEqual(await call('forget', { id, assurance: 'aal2' }), empty);
    await assert.rejects(call('verify', { id, zone: calendar, assurance: 'aal2' }), changed);
    await db.exec('delete from auth.mfa_factors');
    const next = (await call('begin')).connectionId;
    await call('finish', { id: next, vault: envelope });
    await assert.rejects(call('forget', { id }), changed);
    await db.query('delete from auth.sessions where id=$1', [session]);
    await assert.rejects(call('read', { id: next }), denied);
    const count = async () => (await rows(db, 'select count(*)::int as n from mintea_bridge.connections'))[0].n;
    assert.equal(await count(), 1);
    for (const statement of [
      'delete from public.household_members where user_id=$1',
      'delete from public.profiles where id=$1',
    ]) {
      await db.exec('begin');
      try {
        await db.query(statement, [owner]);
        assert.equal(await count(), 0);
      } finally {
        await db.exec('rollback');
      }
    }
    await db.query('update public.profiles set household_id=$2 where id=$1', [owner, otherHome]);
    assert.equal(await count(), 0);
    assert.equal((await rows(db, 'select count(*)::int as n from public.transactions'))[0].n, 0);
  }));
