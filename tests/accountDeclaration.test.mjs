import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import * as deadline from '../apps/mintea/lib/requestDeadline.ts';

const source = readFileSync(new URL('../apps/mintea/lib/accountDeclaration.ts', import.meta.url), 'utf8');
const api = {};
new Function('require', 'exports', ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText)(name => {
  assert.equal(name, './requestDeadline');
  return deadline;
}, api);

function fixture({ saved = 'US', loseReply = false, refused = false, switchOn, current = true } = {}) {
  const calls = [];
  return {
    calls, isCurrentSession: () => current,
    client: { rpc(name, ...parameters) {
      assert.deepEqual(parameters, [], 'Never send a user ID, birth date or a replacement address');
      return { async abortSignal(signal) {
        assert.ok(signal instanceof AbortSignal);
        calls.push(name);
        if (switchOn === name) current = false;
        if (name === 'read_mintea_declaration') return { data: saved, error: null };
        assert.equal(name, 'withdraw_mintea_declaration');
        if (refused) return { error: { code: '42501' } };
        if (saved !== 'none') saved = 'withdrawn';
        if (loseReply) throw new Error('Connection closed');
        return { error: null };
      } };
    } },
  };
}
const read = reader => api.readSignupDeclaration(reader, new AbortController().signal);
const write = api.withdrawSignupDeclaration;

test('signup review distinguishes a legacy account, withdrawal and both eligible regions', async () => {
  for (const saved of ['US', 'CA-excluding-QC', 'withdrawn', 'none']) assert.equal(await read(fixture({ saved })), saved);
  for (const saved of [null, 'QC', ['US'], 'active', 'US ']) await assert.rejects(read(fixture({ saved })), /check the signup/);
  const canceled = AbortSignal.abort();
  const reader = fixture();
  await assert.rejects(api.readSignupDeclaration(reader, canceled));
  assert.deepEqual(reader.calls, []);
});

test('a lost reply is reconciled once, without a second write or a false withdrawal on a legacy account', async () => {
  for (const loseReply of [false, true]) {
    const reader = fixture({ loseReply });
    await write(reader);
    assert.deepEqual(reader.calls, ['withdraw_mintea_declaration', 'read_mintea_declaration']);
    assert.equal(await read(reader), 'withdrawn');
  }
  for (const options of [{ saved: 'none' }, { refused: true }]) {
    await assert.rejects(write(fixture(options)), /confirm the withdrawal/);
  }
});

test('a session change stops verification and prevents the next user inheriting a result', async () => {
  const stale = fixture({ current: false });
  await assert.rejects(write(stale));
  await assert.rejects(read(stale));
  assert.deepEqual(stale.calls, []);
  const changed = fixture({ switchOn: 'withdraw_mintea_declaration' });
  await assert.rejects(write(changed));
  assert.deepEqual(changed.calls, ['withdraw_mintea_declaration']);
  await assert.rejects(write(fixture({ switchOn: 'read_mintea_declaration' })));
});
