import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const config = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'));

function headersFor(path) {
  const url = new URL(path, 'https://mintea.example');
  return Object.fromEntries(config.headers
    .filter(rule => new RegExp(`^${rule.source}$`).test(url.pathname) &&
      (rule.has ?? []).every(condition => condition.type === 'query' && url.searchParams.has(condition.key)))
    .flatMap(rule => rule.headers.map(({ key, value }) => [key, value])));
}

const privateReturn = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' };
const attempt = '11d44141-aa3c-4c8a-af72-b457da95a707';

test('Vercel applies return privacy headers to auth, Family and legacy Home callbacks', () => {
  for (const path of [
    `/auth/callback?flow=signup&attempt=mail.${attempt}&code=fixture`,
    `/auth/callback?flow=oauth&attempt=${attempt}&code=fixture`,
    `/reset-password?flow=recovery&attempt=mail.${attempt}&code=fixture`,
    `/reset-password?flow=recovery&attempt=signed-in.${attempt}&code=fixture`,
    '/auth/email-change?code=fixture',
    '/family/accept?token=fixture',
    '/family/accept#token=fixture',
    '/sign-in?invite=fixture',
    '/verify-mfa?invite=fixture',
    '/?code=fixture',
    '/?access_token=fixture',
    '/?refresh_token=fixture',
    '/?provider_token=fixture',
    '/?provider_refresh_token=fixture',
    '/?access_token=fixture&refresh_token=fixture',
    '/?error=access_denied',
    '/?error_code=otp_expired',
    '/?error_description=fixture',
    '/?error=access_denied&error_description=fixture',
  ]) assert.deepEqual(headersFor(path), privateReturn, new URL(path, 'https://mintea.example').pathname);
});

test('return privacy rules leave ordinary public pages and immutable assets alone', () => {
  for (const path of ['/', '/?utm_source=fixture', '/help', '/dashboard?code=fixture', '/auth/callback/extra']) {
    assert.deepEqual(headersFor(path), {}, path);
  }
  for (const path of ['/_expo/static/js/web/main.js', '/static/landing/leaf.glb']) {
    assert.deepEqual(headersFor(path), { 'Cache-Control': 'public, max-age=31536000, immutable' }, path);
  }
});
