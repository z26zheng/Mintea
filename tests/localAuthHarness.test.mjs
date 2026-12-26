import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

test('the optional local auth harness loads the current provider and its module bindings offline', () => {
  const file = fileURLToPath(new URL('../scripts/test-local-auth.mjs', import.meta.url));
  const result = spawnSync(process.execPath, ['--experimental-strip-types', file, '--check-harness-bindings'], {
    encoding: 'utf8',
    env: {},
    timeout: 10_000,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
});
