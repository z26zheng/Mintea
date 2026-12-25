import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';

const file = new URL('../apps/mintea/app.config.js', import.meta.url);
const require = createRequire(file);
const evaluate = new Function('process', 'module', 'require', readFileSync(file, 'utf8'));
const { expo } = require('./app.json');
const projectId = '71a3f060-43d2-4cb5-8af2-ca25643bddb6';
const otherId = 'f7228bba-a3de-43f1-8fd9-f49248f50fc3';

function config(env, input = expo) {
  const module = {};
  evaluate({ env }, module, require);
  return module.exports({ config: input });
}

function notifications(result) {
  return result.plugins.find((plugin) => Array.isArray(plugin) && plugin[0] === 'expo-notifications');
}

test('binds the Expo project independently of native push', () => {
  const unbound = { ...expo, extra: { eas: { build: { fixture: true } } } };
  const result = config({ MINTEA_EAS_PROJECT_ID: projectId, MINTEA_STORE_BUILD: '1' }, unbound);
  assert.deepEqual(result.extra.eas, { build: { fixture: true }, projectId });
  assert.equal(notifications(result), undefined);
  assert.deepEqual(unbound.extra, { eas: { build: { fixture: true } } });
  assert.deepEqual(config({ MINTEA_EAS_PROJECT_ID: '' }), expo);

  const linked = { ...expo, extra: { eas: { projectId } } };
  assert.deepEqual(config({}, linked), linked);
  assert.deepEqual(config({ MINTEA_EAS_PROJECT_ID: projectId }, linked), linked);
});

test('rejects malformed EAS bindings and conflicts', () => {
  for (const malformed of ['project-fixture', projectId + '\n']) {
    assert.throws(() => config({ MINTEA_EAS_PROJECT_ID: malformed }),
      (error) => /EAS project UUID/.test(error.message) && !error.message.includes(malformed));
  }
  assert.throws(() => config({}, { ...expo, extra: { eas: { projectId: 'malformed' } } }), /EAS project UUID/);
  assert.throws(() => config({ MINTEA_EAS_PROJECT_ID: projectId }, { ...expo, extra: { eas: { projectId: otherId } } }),
    /existing EAS project binding/);
});

test('retains the push-only legacy binding and requires enabled push to use the EAS project', () => {
  const push = { EXPO_PUBLIC_MINTEA_NATIVE_PUSH: 'true', EXPO_PUBLIC_MINTEA_PUSH_PROJECT_ID: projectId };
  for (const env of [push, { ...push, MINTEA_EAS_PROJECT_ID: projectId }]) {
    const result = config({ ...env, MINTEA_STORE_BUILD: '1' });
    assert.equal(result.extra.eas.projectId, projectId);
    assert.equal(notifications(result)[1].mode, 'production');
  }
  assert.throws(() => config({ ...push, MINTEA_EAS_PROJECT_ID: otherId }), /push project must match/);
  assert.throws(() => config(push, { ...expo, extra: { eas: { projectId: otherId } } }), /push project must match/);
  assert.equal(notifications(config({ ...push, MINTEA_EAS_PROJECT_ID: otherId, EXPO_PUBLIC_MINTEA_NATIVE_PUSH: 'false' })), undefined);
});
