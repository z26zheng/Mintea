import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import * as callback from '../apps/mintea/lib/plaidWebCallback.ts';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const compile = (fileName) => ts.transpileModule(read(fileName), {
  fileName,
  compilerOptions: { module: ts.ModuleKind.CommonJS },
}).outputText;
const startup = compile('apps/mintea/lib/plaidWebStartup.ts');
const entry = compile('apps/mintea/index.js');
const origin = 'https://fixture.example.com';
const path = '/link/oauth';
const clean = `${origin}${path}`;
const valid = `${clean}?oauth_state_id=fixture-oauth-state`;

function start(href, { scrub = 'success', native = false } = {}) {
  const location = href ? new URL(href) : undefined;
  const state = { key: 'current-page' };
  const historyWrites = [];
  const moduleLoads = [];
  const fallback = [];
  const browser = !location && !native ? undefined : {
    location,
    get localStorage() { assert.fail('Startup must not access local storage'); },
    get sessionStorage() { assert.fail('Startup must not access session storage'); },
    history: {
      state,
      replaceState(previousState, title, path) {
        historyWrites.push([previousState, title, path]);
        if (scrub === 'throws') throw new Error('Private fixture browser error');
        if (scrub === 'success') location.href = new URL(path, location).href;
      },
    },
  };
  const page = {
    createElement(tag) {
      if (tag === 'main') return { tag, append(...children) { this.children = children; } };
      return { tag };
    },
    body: { replaceChildren(...children) { fallback.push(...children); } },
  };
  const startupExports = {};
  const runStartup = new Function('require', 'exports', 'window', 'document', startup);
  const runEntry = new Function('require', 'exports', entry);
  runEntry((specifier) => {
    if (specifier === './lib/plaidWebStartup') {
      runStartup((name) => {
        assert.equal(name, './plaidWebCallback');
        return callback;
      }, startupExports, browser, native ? undefined : page);
      return startupExports;
    }
    moduleLoads.push([specifier, location?.href]);
    return {};
  }, {});
  return { historyWrites, moduleLoads, location, state, fallback, ...startupExports };
}

test('captures one callback in memory and scrubs it before the entry loads Expo or auth', () => {
  const result = start(valid);
  assert.deepEqual(result.historyWrites, [[result.state, '', path]]);
  assert.deepEqual(result.moduleLoads, [
    ['@expo/metro-runtime', clean],
    ['./lib/webAuthStartup', clean],
    ['expo-router/entry', clean],
  ]);
  assert.equal(result.location.href, clean);
  assert.equal(result.takeInitialPlaidWebReturn(), valid);
  assert.equal(result.takeInitialPlaidWebReturn(), null);
  assert.deepEqual(result.fallback, []);
});

test('scrubs invalid query strings, fragments and bare delimiters on the exact callback path', () => {
  for (const suffix of [
    '?', '#', '?code=fixture-value#access_token=fixture-value', '?oauth_state_id=',
    '?oauth_state_id=fixture-value#other', '?oauth_state_id=duplicate&oauth_state_id=duplicate',
    '?oauth_state_id=%61', '#oauth_state_id=fragment',
  ]) {
    const result = start(`${clean}${suffix}`);
    assert.deepEqual(result.historyWrites, [[result.state, '', path]]);
    assert.equal(result.location.href, clean);
    assert.equal(result.takeInitialPlaidWebReturn(), null);
    assert.ok(result.moduleLoads.every(([, href]) => href === clean));
  }
});

test('scrubs an insecure callback without releasing a return URI', () => {
  const result = start(valid.replace('https:', 'http:'));
  assert.equal(result.location.href, clean.replace('https:', 'http:'));
  assert.equal(result.takeInitialPlaidWebReturn(), null);
});

test('a missed iOS universal link reaches clean recovery before Expo and never starts web Link', () => {
  for (const suffix of ['', '?oauth_state_id=fixture-value', '?code=fixture#access_token=fixture', '#value']) {
    const href = origin + '/link/ios' + suffix;
    const result = start(href);
    assert.deepEqual(result.historyWrites, [[result.state, '', path]]);
    assert.equal(result.location.href, clean);
    assert.ok(result.moduleLoads.every(([, address]) => address === clean));
    assert.equal(result.takeInitialPlaidWebReturn(), null);
    const blocked = start(href, { scrub: 'no-op' });
    assert.equal(blocked.canStartAfterPlaidReturn, false);
    assert.deepEqual(blocked.moduleLoads, []);
    assert.doesNotMatch(JSON.stringify(blocked.fallback), /fixture|access_token|oauth_state_id/);
  }
});

test('leaves other URLs and native startup alone', () => {
  for (const href of [
    clean,
    `${clean}/?oauth_state_id=fixture`,
    `${origin}/link/ios-old?state=fixture`,
    `${origin}/auth/callback?code=fixture`,
    `${origin}/app#fixture`,
  ]) {
    const result = start(href);
    assert.deepEqual(result.historyWrites, []);
    assert.equal(result.location?.href, href);
    assert.equal(result.takeInitialPlaidWebReturn(), null);
    assert.equal(result.moduleLoads.length, 3);
  }

  const native = start(valid, { native: true });
  assert.deepEqual(native.historyWrites, []);
  assert.equal(native.takeInitialPlaidWebReturn(), null);
  assert.equal(native.moduleLoads.length, 3);
  assert.equal(start().moduleLoads.length, 3);
});

test('blocks the app and offers a clean no-referrer link when the address cannot be cleared', () => {
  for (const scrub of ['throws', 'no-op']) {
    const result = start(valid, { scrub });
    assert.equal(result.location.href, valid);
    assert.deepEqual(result.moduleLoads, []);
    assert.equal(result.takeInitialPlaidWebReturn(), null);
    assert.equal(result.fallback.length, 1);
    const [notice] = result.fallback;
    assert.equal(notice.tag, 'main');
    assert.deepEqual(notice.children, [
      {
        tag: 'p',
        textContent: 'Mintea couldn’t open this bank connection. Open Mintea and start the connection again.',
      },
      { tag: 'a', href: '/', referrerPolicy: 'no-referrer', rel: 'noreferrer', textContent: 'Open Mintea' },
    ]);
  }
});

test('Vercel serves both exact callback paths with no-store and no-referrer headers', () => {
  const vercel = JSON.parse(read('vercel.json'));
  for (const route of [path, '/link/ios']) {
    const matching = vercel.headers.filter((rule) => new RegExp(`^${rule.source}$`).test(route));
    assert.deepEqual(matching, [{
      source: route,
      headers: [
        { key: 'Cache-Control', value: 'no-store' },
        { key: 'Referrer-Policy', value: 'no-referrer' },
      ],
    }]);
    assert.equal(vercel.rewrites.find((rule) => new RegExp(`^${rule.source}$`).test(route)).destination, '/index.html');
  }
});
