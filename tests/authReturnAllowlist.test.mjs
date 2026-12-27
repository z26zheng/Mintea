import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';

import app from '../apps/mintea/app.json' with { type: 'json' };
import { authReturnPath, browserAuthReturnUrl, SIGNED_IN_RESET_PREFIX } from '../apps/mintea/lib/authFlow.ts';
import { NATIVE_OAUTH_CALLBACK } from '../apps/mintea/lib/nativeAuth.ts';
import { signInEmailChangeRedirect } from '../apps/mintea/lib/signInEmailChange.ts';

const origin = 'https://mintea.example.com';
const attempt = '00112233-4455-4677-8899-aabbccddeeff';

function nativeLinking() {
  const require = createRequire(import.meta.url);
  const linkage = new URL('src/createURL.ts', pathToFileURL(require.resolve('expo-linking/package.json')));
  const { outputText } = ts.transpileModule(readFileSync(linkage, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS },
  });
  const exports = {};
  const modules = {
    'expo-constants': { default: { expoConfig: { scheme: app.expo.scheme } } },
    './Schemes': { hasCustomScheme: () => true, resolveScheme: () => app.expo.scheme },
    './validateURL': {},
  };
  new Function('require', 'exports', outputText)((name) => {
    assert.ok(Object.hasOwn(modules, name), name);
    return modules[name];
  }, exports);
  return exports;
}

// Compile just the Supabase glob syntax used in the release guide.
function documentedPattern(rule) {
  const escaped = (literal) => literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = rule.replace(/\[\?\]|\?|\[[0-9a-f]+\]|./gu, (token) => {
    if (token === '?') return '[^./]';
    if (token === '[?]') return '[?]';
    if (token.startsWith('[')) return token;
    return escaped(token);
  });
  return new RegExp(`^${pattern}$`, 'u');
}

test('the release rules cover generated web and signed native Auth return URLs', () => {
  const release = readFileSync(new URL('../docs/RELEASE.md', import.meta.url), 'utf8');
  const allowlist = /^### Auth return allowlist\n([\s\S]*?)^## /m.exec(release)[1];
  const rules = [...allowlist.matchAll(/^```text\n([\s\S]+?)\n```/gm)].flatMap(([, lines]) => lines.split('\n'));
  assert.doesNotMatch(allowlist, /\\/, 'Supabase URL Configuration rejects backslashes');
  assert.equal(rules.filter((rule) => rule.includes('[?]flow=')).length, 8);
  const flows = [
    ['signup', `mail.${attempt}`],
    ['recovery', `mail.${attempt}`],
    ['recovery', `${SIGNED_IN_RESET_PREFIX}${attempt}`],
    ['oauth', attempt],
  ];
  const emailChange = { authUrl: 'https://fictional.supabase.co', hostedVerified: true, localTest: false, siteUrl: origin };
  const { createURL } = nativeLinking();
  const web = flows.map(([flow, id]) => browserAuthReturnUrl(flow, id, origin, { siteUrl: origin }));
  web.push(signInEmailChangeRedirect({ ...emailChange, webOrigin: origin }));
  const native = flows.slice(0, 3).map(([flow, id]) => {
    const [route, search] = authReturnPath(flow, id).split('?');
    return createURL(route, { queryParams: Object.fromEntries(new URLSearchParams(search)) });
  });
  native.push(`${NATIVE_OAUTH_CALLBACK}?flow=oauth&attempt=${attempt}`, signInEmailChangeRedirect(emailChange));
  assert.deepEqual(native, [
    `mintea:///auth/callback?flow=signup&attempt=mail.${attempt}`,
    `mintea:///reset-password?flow=recovery&attempt=mail.${attempt}`,
    `mintea:///reset-password?flow=recovery&attempt=signed-in.${attempt}`,
    `mintea://auth/native-callback?flow=oauth&attempt=${attempt}`,
    'mintea://auth/email-change',
  ]);
  assert.equal(createURL('/auth/callback', { queryParams: { flow: 'signup' } }), 'mintea:///auth/callback?flow=signup');
  assert.equal(createURL('/reset-password'), 'mintea:///reset-password');
  assert.equal(createURL('/'), 'mintea:///');
  assert.equal(rules.length, web.length + native.length);
  const patterns = rules.map(documentedPattern);
  for (const [index, url] of [...web, ...native].entries()) {
    assert.deepEqual(patterns.flatMap((pattern, rule) => pattern.test(url) ? [rule] : []), [index]);
    const rejected = [url + '/other', url + '&extra=1', url.replace('://', '://other.')];
    if (url.includes('?flow=')) {
      for (const separator of ['/', '.', 'x', '&', '%3F']) rejected.push(url.replace('?flow=', separator + 'flow='));
      rejected.push(url.replace(attempt, ''), url.replace(attempt, attempt.replace('-4677-', '-3677-')));
    }
    for (const candidate of rejected) assert.ok(!patterns.some((pattern) => pattern.test(candidate)), candidate);
  }
});
