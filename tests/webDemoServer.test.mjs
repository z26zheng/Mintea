import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { authActionFile, authActionHtml, authActionPath } from '../scripts/auth-email-action.mjs';
import { serveWebDemo } from '../scripts/serve-web-demo.mjs';
import { optionalEmailWithdrawalHtml } from '../scripts/optional-email-withdrawal-page.mjs';
import { emailWithdrawalPageFile, emailWithdrawalPagePath } from '../supabase/functions/_shared/emailOrigin.ts';

const demoMarker = '<meta name="mintea-build-mode" content="demo" />';
const previewConfirmation = authActionHtml({ preview: true });

async function demoFixture(t) {
  const fixture = await mkdtemp(join(tmpdir(), 'mintea-web-demo-'));
  t.after(() => rm(fixture, { recursive: true, force: true }));
  const directory = join(fixture, 'web-dist');
  const write = async (name, text) => {
    const filename = join(directory, name);
    await mkdir(dirname(filename), { recursive: true });
    await writeFile(filename, text);
  };
  const page = (title) => `<!doctype html><head>${demoMarker}</head><h1>${title}</h1>`;
  await Promise.all([
    write('index.html', page('Expo entry')),
    write('static/resources/home.html', page('Home')),
    write('static/resources/help.html', page('Help')),
    write('static/resources/privacy.html', page('Privacy')),
    write('static/resources/terms.html', page('Connect terms')),
    write('static/resources/delete-account.html', page('Delete account')),
    write(authActionFile, previewConfirmation),
    write(emailWithdrawalPageFile, optionalEmailWithdrawalHtml()),
    write('_expo/static/js/web/entry.js', 'console.log("demo");'),
    write('_expo/static/css/style.css', 'h1 { color: green; }'),
    write('static/landing/leaf.glb', 'model'),
    write('favicon.ico', 'icon'),
    write('og.png', 'image'),
  ]);
  return { directory, fixture, write };
}

async function start(t, directory) {
  const server = await serveWebDemo(directory);
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const { address, port } = server.address();
  assert.equal(address, '127.0.0.1');
  return new URL(`http://${address}:${port}`);
}

test('the local demo rewrites public and SPA routes and delivers the exported assets', async (t) => {
  const { directory } = await demoFixture(t);
  const origin = await start(t, directory);
  for (const [path, title] of [
    ['/', 'Home'], ['/help', 'Help'], ['/privacy', 'Privacy'], ['/terms', 'Connect terms'], ['/delete-account', 'Delete account'],
    ['/preview', 'Expo entry'], ['/preview?section=budget', 'Expo entry'], ['/auth/callback', 'Expo entry'],
  ]) {
    const response = await fetch(new URL(path, origin));
    assert.equal(response.status, 200, path);
    assert.match(response.headers.get('content-type'), /^text\/html\b/, path);
    assert.match(await response.text(), new RegExp(`<h1>${title}</h1>`), path);
  }
  const confirmation = await fetch(new URL(authActionPath, origin), { redirect: 'manual' });
  assert.equal(confirmation.status, 200);
  assert.match(confirmation.headers.get('content-type'), /^text\/html\b/);
  assert.equal(confirmation.headers.get('cache-control'), 'no-store');
  assert.equal(confirmation.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(await confirmation.text(), previewConfirmation);
  const withdrawal = await fetch(new URL(emailWithdrawalPagePath, origin), { redirect: 'manual' });
  assert.equal(withdrawal.status, 200);
  assert.equal(withdrawal.headers.get('cache-control'), 'no-store');
  assert.equal(withdrawal.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(await withdrawal.text(), optionalEmailWithdrawalHtml());
  for (const [path, type, body] of [
    ['/_expo/static/js/web/entry.js', 'text/javascript; charset=utf-8', 'console.log("demo");'],
    ['/_expo/static/css/style.css', 'text/css; charset=utf-8', 'h1 { color: green; }'],
    ['/static/landing/leaf.glb', 'model/gltf-binary', 'model'],
    ['/favicon.ico', 'image/x-icon', 'icon'], ['/og.png', 'image/png', 'image'],
  ]) {
    const response = await fetch(new URL(path, origin));
    assert.equal(response.status, 200, path);
    assert.equal(response.headers.get('content-type'), type, path);
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff', path);
    assert.equal(await response.text(), body, path);
  }
  const head = await fetch(new URL('/?code=fictional', origin), { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get('cache-control'), 'no-store');
  assert.equal(head.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(await head.text(), '');
});

test('the demo server handles only local read requests and returns missing assets as 404', async (t) => {
  const { directory, fixture } = await demoFixture(t);
  const origin = await start(t, directory);
  const outside = join(fixture, 'outside.txt');
  await writeFile(outside, 'Outside the artifact');
  await symlink(outside, join(directory, 'static', 'linked.txt'));
  for (const path of ['/_expo/missing.js', '/assets/missing.png', '/static/', '/static/linked.txt', '/.well-known/apple-app-site-association']) {
    const response = await fetch(new URL(path, origin));
    assert.equal(response.status, 404, path);
  }
  for (const path of ['/static/%ZZ', '/static/%2Ehidden.txt']) {
    const response = await fetch(new URL(path, origin));
    assert.equal(response.status, 400, path);
  }
  const post = await fetch(origin, { method: 'POST' });
  assert.equal(post.status, 405);
  assert.equal(post.headers.get('allow'), 'GET, HEAD');
  const alternateHost = await new Promise((resolve, reject) => {
    const outgoing = request(origin, { headers: { Host: 'example.test' } }, (response) => {
      response.resume();
      response.once('end', () => resolve(response.statusCode));
    });
    outgoing.once('error', reject);
    outgoing.end();
  });
  assert.equal(alternateHost, 421);
});

test('the demo server refuses configured exports, provider settings and symbolic links before listening', async (t) => {
  const { directory, write } = await demoFixture(t);
  await write('static/resources/help.html', '<h1>Configured page</h1>');
  await assert.rejects(serveWebDemo(directory), /Use an extracted web-dist demo/);
  await write('static/resources/help.html', demoMarker);

  const asset = '_expo/static/js/web/lazy.js';
  await write(asset, 'const key = "sb_publishable_fictional";');
  await assert.rejects(serveWebDemo(directory), /contains a provider credential/);
  await rm(join(directory, asset));

  await symlink(join(directory, 'index.html'), join(directory, 'static', 'linked.html'));
  await assert.rejects(serveWebDemo(directory), /must not contain symbolic links/);
});

test('the demo server requires the generated inert confirmation page before listening', async (t) => {
  const { directory, write } = await demoFixture(t);
  await write(authActionFile, authActionHtml());
  await assert.rejects(serveWebDemo(directory), /contains a provider credential|inert confirmation page/);

  await write(authActionFile, `${demoMarker}<h1>Unexpected confirmation page</h1>`);
  await assert.rejects(serveWebDemo(directory), /inert confirmation page/);

  await rm(join(directory, authActionFile));
  await assert.rejects(serveWebDemo(directory), { code: 'ENOENT' });
});

test('the demo refuses an active email withdrawal destination or a rewritten app entry', async (t) => {
  const { directory, write } = await demoFixture(t);
  for (const content of [optionalEmailWithdrawalHtml({ projectUrl: 'https://mail.example.com' }), demoMarker]) {
    await write(emailWithdrawalPageFile, content);
    await assert.rejects(serveWebDemo(directory), /inert email withdrawal page/);
  }
});
