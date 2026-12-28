import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setImmediate as settle } from 'node:timers/promises';
import test from 'node:test';
import { QueryClient } from '@tanstack/react-query';
import ts from 'typescript';

const file = new URL('../apps/mintea/lib/useAdoptDeviceTimezone.ts', import.meta.url);
const code = ts.transpileModule(readFileSync(file, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS },
}).outputText;

test('one initial reporting zone update refreshes mounted data only once across concurrent and later visits', async t => {
  const cache = new QueryClient();
  t.after(() => cache.clear());
  const result = Promise.withResolvers();
  const changes = [];
  const refreshes = [];
  let userId = 'first';
  const invalidate = cache.invalidateQueries.bind(cache);
  cache.invalidateQueries = filters => { refreshes.push(filters); return invalidate(filters); };
  const dependencies = {
    react: { useEffect: run => run() },
    '@tanstack/react-query': { useQueryClient: () => cache },
    './auth': { useAuth: () => ({ client: {}, session: { user: { id: userId } } }) },
    '@mintea/core': {
      getDeviceTimeZone: () => 'America/Los_Angeles',
      adoptDeviceTimezoneForNewHousehold: (_client, zone) => {
        changes.push([userId, zone]);
        return userId === 'first' ? result.promise : Promise.resolve(false);
      },
    },
  };
  const hook = {};
  new Function('require', 'exports', code)(name => dependencies[name], hook);
  const key = ['notifications', 'preferences', userId];
  cache.setQueryData(key, []);
  hook.useAdoptDeviceTimezone();
  hook.useAdoptDeviceTimezone();
  result.resolve(true);
  await settle();
  assert.ok(cache.getQueryState(key).isInvalidated);
  assert.equal(cache.getQueryState(['initial-reporting-zone', userId]).isInvalidated, false);
  cache.setQueryData(key, []);
  hook.useAdoptDeviceTimezone();
  await settle();
  assert.equal(cache.getQueryState(key).isInvalidated, false, 'returning to Preferences must not replay the old change');
  userId = 'second';
  hook.useAdoptDeviceTimezone();
  await settle();
  assert.deepEqual(changes, [['first', 'America/Los_Angeles'], ['second', 'America/Los_Angeles']]);
  assert.equal(refreshes.length, 1);
});
