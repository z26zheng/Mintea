import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { createRequire, stripTypeScriptTypes } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const require = createRequire(import.meta.url);
const { expo } = require('../apps/mintea/app.json');
const plugin = './plugins/withStatementRequests.cjs';
const config = require('../apps/mintea/plugins/withStatementRequests.cjs')({});
const source = await readFile(new URL('../apps/mintea/plugins/MinteaStatementRequests.java', import.meta.url), 'utf8');
const startup = `package com.mintea.app
class MainApplication : Application(), ReactApplication {
  override fun onCreate() {
    super.onCreate()
    loadReactNative(this)
    ApplicationLifecycleDispatcher.onApplicationCreate(this)
  }
}`;

async function prepare(directory, contents, { language = 'kt', introspect = false } = {}) {
  return (await config.mods.android.mainApplication({
    ...config, modRequest: { introspect },
    modResults: { path: join(directory, 'MainApplication.kt'), language, contents },
  })).modResults.contents;
}

test('Android prebuild installs the statement interceptor once before either fetch client starts', async t => {
  assert.equal(expo.plugins.filter(entry => entry === plugin).length, 1);
  const folder = await mkdtemp(join(tmpdir(), 'mintea-android-requests-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const inspect = await prepare(folder, startup, { introspect: true });
  assert.deepEqual(await readdir(folder), []);
  const actual = await prepare(folder, startup);
  assert.equal(inspect, actual);
  assert.equal(await prepare(folder, actual), actual);
  assert.equal(await readFile(join(folder, 'MinteaStatementRequests.java'), 'utf8'), source);
  assert.match(actual, /super\.onCreate\(\)[\s\S]*setOkHttpClientFactory[\s\S]*createClientBuilder\(\)\s*\.addInterceptor\(MinteaStatementRequests\(\)\)\s*\.build\(\)[\s\S]*loadReactNative\(this\)/);
  assert.doesNotMatch(actual, /retryOnConnectionFailure|addNetworkInterceptor|\.cache\(/);
});

test('Android prebuild calls for review on a new package, another factory or a changed startup order', async () => {
  const inspect = { introspect: true };
  const error = /Review Android startup/;
  await assert.rejects(prepare('', startup, { ...inspect, language: 'java' }), error);
  for (const changed of [
    startup.replace('com.mintea.app', 'com.example'),
    startup.replace('super.onCreate()', ''),
    startup.replace('super.onCreate()', 'super.onCreate()\n    super.onCreate()'),
    startup.replace('loadReactNative(this)', 'startReactNative(this)'),
    'loadReactNative(this)\n' + startup,
    startup.replace('super.onCreate()', 'super.onCreate()\n    provider.setOkHttpClientFactory { other() }'),
  ]) await assert.rejects(prepare('', changed, inspect), error);
});

test('one-shot requests cover only statement matchers and initial calendar setup', async () => {
  const client = await readFile(new URL('../packages/core/src/db/import.ts', import.meta.url), 'utf8');
  const session = await readFile(new URL('../packages/core/src/db/session.ts', import.meta.url), 'utf8');
  // The shared result type refers to the v3 schema. Count only names that
  // remain in the shipped JavaScript, including calls chosen by format.
  const runtime = stripTypeScriptTypes(client);
  const matchers = [...new Set([...runtime.matchAll(/['"`](import_reviewed_[a-z0-9_]+)['"`]/g)].map(m => m[1]))];
  const paths = [...source.matchAll(/case "([^"]+)":/g)].map(m => m[1]);
  assert.equal(matchers.length, 4);
  assert.match(stripTypeScriptTypes(session), /client\.rpc\('initialize_reporting_timezone',/);
  const protectedRpcs = [...matchers, 'initialize_reporting_timezone'];
  assert.deepEqual(paths.sort(), protectedRpcs.map(rpc => '/rest/v1/rpc/' + rpc).sort());
  assert.match(source, /boolean isOneShot\(\) \{ return true; \}/);
  assert.doesNotMatch(source, /check_simplefin_import_receipt|set_reviewed_reporting_timezone/);
});
