import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import test from 'node:test';
import { canonicalMinteaOrigin, legacyMinteaOrigin } from '../apps/mintea/lib/siteUrl.js';
import { authActionFile, authActionHtml, authActionPath, authActionUrl, readAuthAction, verificationEndpoint } from '../scripts/auth-email-action.mjs';
import vercel from '../vercel.json' with { type: 'json' };
import { actionHeaders } from './support/authActionFixture.mjs';

const sites = [canonicalMinteaOrigin, legacyMinteaOrigin];
const token = 'a'.repeat(56);
const attempt = '00000000-0000-4000-8000-000000000000';
const signup = 'auth/callback?flow=signup&attempt=mail.' + attempt;
const recovery = 'reset-password?flow=recovery&attempt=mail.' + attempt;
const signedIn = recovery.replace('mail.', 'signed-in.');
const change = 'auth/email-change';
const first = sites[0] + '/' + signup;
const fragment = url => '#' + encodeURIComponent(url);
const action = (type = 'signup', target = first, value = type === 'invite' ? token : 'pkce_' + token) =>
  verificationEndpoint + '?' + new URLSearchParams({ token: value, type, redirect_to: target });
const read = value => readAuthAction(value, verificationEndpoint, sites);
const tasks = [
  ['signup', signup, 'Confirm email'], ['recovery', recovery, 'Continue to Mintea'],
  ['recovery', signedIn, 'Continue to Mintea'], ['email_change', change, 'Confirm email change'],
];

test('scoped Auth actions retain the issuing login attempt across web and native destinations', () => {
  for (const prefix of [...sites.map(site => site + '/'), 'mintea://']) {
    for (const [type, path] of tasks) {
      const url = action(type, prefix + path);
      assert.deepEqual(read(fragment(url)), { type, native: prefix === 'mintea://', url });
    }
  }
  for (const target of [sites[0], sites[0] + '/']) {
    const url = action('invite', target);
    assert.deepEqual(read(fragment(url)), { type: 'invite', native: false, url });
  }
});

test('an earlier direct redirect cannot stand in for a fresh protected email from a supported build', () => {
  for (const prefix of [...sites.map(site => site + '/'), 'mintea:///']) {
    for (const [type, path] of [
      ['signup', ''], ['signup', 'auth/callback?flow=signup'], ['signup', signup.replace('mail.', '')],
      ['recovery', 'reset-password'], ['recovery', recovery.replace('mail.', '')],
    ]) {
      assert.equal(read(fragment(action(type, prefix + path))), null);
    }
  }
  for (const [type, path] of tasks) {
    assert.equal(read(fragment(action(type, 'mintea:///' + path))), null);
  }
});

test('malformed or unrelated actions cannot turn the confirmation page into a redirect', () => {
  const original = action();
  for (const raw of [
    original.replace('https:', 'http:'), original.replace('https://', 'https://other@'),
    original.replace('.co/', '.co.example.test/'), original.replace('/verify?', '/verify/../verify?'),
    original.replace('/verify?', '/verify/?'), original + '&extra=yes', original + '&token=second',
    original + '&redirect_to=' + encodeURIComponent(first), original + '#fragment',
    original.replace('pkce_', ''), original.replace('pkce_', 'PKCE_'), original.replace('token=', 'other='),
    action('signup', first, 'pkce_' + token + '0'), action('signup', first, ''), action('signup', first, token),
    action('signup', first, 'pkce_' + token + '\n'), action('email_change', first), action('recovery', first),
    action('invite', first), action('invite', sites[0], 'pkce_' + token), action('magiclink', first),
    action('email_change', 'mintea://auth/email-change?next=https://outside.test'),
    action('recovery', 'mintea://reset-password?flow=recovery&attempt=signed-in.fake'),
    ...['https://outside.test', sites[0], sites[0] + '/', sites[0] + '/auth/callback',
      first.replace('mail.', 'signed-in.'), first.replace('4000', '3000'), first.replace('8000', '6000'),
      first + '#fragment', first + '&next=other', first + '&attempt=mail.' + attempt,
      first.replace('.app/', '.app.example.test/'), first.replace('.app/', '.app@outside.test/'),
      first.replace('.app/', '.app:443/'), first.replace('/auth', '/other/../auth'),
      'mintea:///' + signup, 'mintea://other@' + signup, 'mintea://auth/../' + signup,
    ].map(target => action('signup', target)),
  ]) assert.equal(read(fragment(raw)), null);
  for (const input of [null, '', '#%', original, fragment(fragment(original)), '#' + 'x'.repeat(2048)]) {
    assert.equal(read(input), null);
  }
});

test('Vercel routes the action away from Expo and the document pins its only script and stylesheet', () => {
  const rewrite = vercel.rewrites.find(({ source }) => new RegExp('^' + source + '$').test(authActionPath));
  assert.equal(rewrite.destination, '/' + authActionFile);
  const headers = Object.fromEntries(vercel.headers.find(h => h.source === authActionPath).headers.map(h => [h.key, h.value]));
  assert.deepEqual({ 'Content-Type': actionHeaders['Content-Type'], ...headers }, actionHeaders);
  const html = authActionHtml();
  for (const [tag, name] of [['script', 'script'], ['style', 'style']]) {
    const matches = Array.from(html.matchAll(new RegExp('<' + tag + '>([\\s\\S]*?)</' + tag + '>', 'g')));
    assert.equal(matches.length, 1);
    const hash = createHash('sha256').update(matches[0][1]).digest('base64');
    assert.ok(html.includes(name + "-src 'sha256-" + hash + "'"));
  }
  assert.match(html, /default-src 'none'; base-uri 'none'; form-action 'none'/);
  assert.doesNotMatch(html, /<form|<iframe|<img|<link |src=|localStorage|sessionStorage|\.cookie|console\./i);
});

const webkit = process.env.MINTEA_EMAIL_WEBKIT_QA === '1';
const chromium = Boolean(process.env.MINTEA_PRIVACY_CHROMIUM);
for (const [name, enabled, executablePath] of [
  ['webkit', webkit, process.env.MINTEA_EMAIL_WEBKIT],
  ['chromium', chromium, process.env.MINTEA_PRIVACY_CHROMIUM],
]) {
  test(name + ' previews cannot consume the action and deliberate confirmation makes one private request',
    { skip: !enabled, timeout: 60_000 }, async ({ signal }) => {
      const playwright = createRequire(import.meta.url)(process.env.MINTEA_EMAIL_PLAYWRIGHT_CORE ||
        process.env.MINTEA_PRIVACY_PLAYWRIGHT_CORE || 'playwright-core');
      // WebKit blocks even intercepted requests in offline mode. All routes
      // are fulfilled locally, with a closed loopback proxy as a backstop.
      const browser = await playwright[name].launch({ headless: true, executablePath, proxy: { server: 'http://127.0.0.1:9' } });
      signal.addEventListener('abort', () => { void browser.close().catch(() => {}); }, { once: true });
      try {
        const context = await browser.newContext({ serviceWorkers: 'block', colorScheme: 'dark',
          viewport: { width: 280, height: 700 } });
        context.setDefaultTimeout(10_000);
        let loaded = 0;
        const sent = [];
        await context.route('**/*', route => {
          const request = route.request();
          if (request.url() === authActionUrl && request.method() === 'GET') {
            loaded++;
            return route.fulfill({ headers: actionHeaders, body: authActionHtml() });
          }
          sent.push({ url: request.url(), referer: request.headers().referer });
          return route.fulfill({ contentType: 'text/html', body: '<title>Fixture only</title>' });
        });
        const page = await context.newPage();
        const reader = await context.newPage();
        for (const [type, path, label] of [...tasks, ['invite', '', 'Accept invitation']]) {
          const url = action(type, sites[0] + '/' + path);
          const button = page.getByRole('button', { name: label, exact: true });
          const before = sent.length;
          await page.goto(authActionUrl + fragment(url));
          assert.equal(page.url(), authActionUrl);
          assert.ok(await button.isVisible());
          if (type === 'signup' || type === 'recovery') {
            assert.match(await page.locator('#message').innerText(), /same browser profile or private window/);
          }
          if (type === 'invite') {
            assert.match(await page.locator('#message').innerText(), /Set a Mintea password.*Forgot your password\?/);
            assert.match(await page.locator('footer').innerText(), /weren’t expecting this email/);
          }
          if (type === 'signup') {
            assert.match(await page.locator('#message').innerText(), /where you requested this confirmation email.*Resend confirmation/);
          }
          assert.ok(!(await page.content()).includes(token));
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
          await button.evaluate(el => el.click());
          assert.equal(await button.isEnabled(), true);
          await page.reload();
          assert.equal(await page.locator('button').isHidden(), true);
          assert.equal(sent.length, before);
          await page.goto('about:blank');
          // The same link is still usable after the preview.
          await reader.goto(authActionUrl + fragment(url));
          const confirm = reader.getByRole('button', { name: label, exact: true });
          await confirm.focus();
          const opened = reader.waitForURL(url);
          await reader.keyboard.press('Enter');
          await opened;
          assert.deepEqual(sent.slice(before), [{ url, referer: undefined }]);
          await reader.goto('about:blank');
        }
        assert.equal(loaded, 15);
        await page.goto(authActionUrl + fragment(action('signup', 'https://other.example.test')));
        assert.equal(page.url(), authActionUrl);
        assert.equal(await page.locator('button').isHidden(), true);
        assert.equal(sent.length, 5);

        const openHash = async (url) => {
          await page.goto(authActionUrl + fragment(url));
          await page.waitForFunction(expected => location.href === expected, authActionUrl);
        };
        const secondToken = 'b'.repeat(56);
        const replacement = action('recovery', sites[0] + '/' + recovery, 'pkce_' + secondToken);
        const requests = sent.length;

        for (const [type, path] of tasks.slice(0, 3)) {
          await openHash(action(type, 'mintea://' + path));
          await page.locator('button').waitFor();
          const instruction = await page.locator('#message').innerText();
          assert.match(instruction, /device where you .*Mintea app/);
          if (type === 'signup') assert.match(instruction, /requested this confirmation email.*Resend confirmation/);
          assert.doesNotMatch(instruction, /browser profile/);
          assert.equal(sent.length, requests);
        }

        await openHash(action());
        const previous = await page.getByRole('button', { name: 'Confirm email', exact: true }).elementHandle();
        await previous.focus();
        const firstDocument = loaded;
        await openHash(replacement);
        const next = page.getByRole('button', { name: 'Continue to Mintea', exact: true });
        await next.waitFor();
        assert.equal(loaded, firstDocument, 'a pasted link can reuse the scrubbed document');
        assert.equal(await previous.evaluate(button => button.isConnected), false);
        assert.equal(await next.evaluate(button => button === document.activeElement), false);
        assert.ok(!(await page.content()).includes(secondToken));
        await page.keyboard.press('Enter');
        assert.equal(sent.length, requests, 'focus on the removed button cannot confirm a replacement');

        await page.goBack();
        await page.locator('button').waitFor({ state: 'hidden' });
        await page.goForward();
        await page.locator('button').waitFor({ state: 'hidden' });
        assert.equal(sent.length, requests, 'scrubbed history cannot rearm an older action');

        await openHash(replacement);
        await next.waitFor();
        await openHash(action('recovery', 'https://other.example.test'));
        await page.locator('button').waitFor({ state: 'hidden' });
        assert.equal(sent.length, requests, 'an invalid replacement disarms the previous link');

        await openHash(replacement);
        await next.focus();
        const opened = page.waitForURL(replacement);
        await page.keyboard.press('Enter');
        await opened;
        assert.deepEqual(sent.slice(requests), [{ url: replacement, referer: undefined }]);
        await page.goBack();
        await page.locator('button').waitFor({ state: 'hidden' });
        assert.equal(page.url(), authActionUrl);
        assert.equal(sent.length, requests + 1, 'returning from verification cannot replay it');

        await page.addInitScript(() => Object.defineProperty(window, 'navigation', { configurable: true, value: undefined }));
        await page.reload();
        assert.equal(await page.evaluate(() => typeof window.navigation), 'undefined');
        await openHash(replacement);
        await next.waitFor();
        await page.evaluate(([oldHash, newHash]) => {
          location.hash = oldHash;
          location.hash = newHash;
        }, [fragment(action()), fragment(replacement)]);
        await page.waitForFunction(expected => location.href === expected, authActionUrl);
        await page.locator('button').waitFor({ state: 'hidden' });
        await page.goBack();
        await page.waitForFunction(expected => location.href === expected, authActionUrl);
        await page.locator('button').waitFor({ state: 'hidden' });
        assert.equal(sent.length, requests + 1, 'Back cannot revive an overlapped fragment');
      } finally {
        await browser.close();
      }
    });
}
