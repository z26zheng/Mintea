import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { optionalEmailWithdrawalHtml } from '../scripts/optional-email-withdrawal-page.mjs';

const enabled = process.env.MINTEA_WITHDRAWAL_BROWSER_QA === '1';
const site = 'https://accounts.example.com';
const project = process.env.MINTEA_WITHDRAWAL_BROWSER_PROJECT || 'https://mail-project.example.com';
const pagePath = '/static/email/withdrawal';
const endpointPath = '/functions/v1/notification-email-feedback/withdrawal';
const token = 'a0'.repeat(32);

test('withdrawal offers a free signed-out stop and a fixed sign-in fallback in static HTML', () => {
  for (const options of [{}, { projectUrl: project }]) {
    const html = optionalEmailWithdrawalHtml(options);
    assert.match(html, /for free without signing in/);
    assert.match(html, /while the receiving address is your sign-in address/);
    assert.match(html, /For an older link, a new address or a later email choice, <a href="\/notifications\?pane=preferences">sign in to manage email preferences<\/a>/);
    assert.match(html, /<a href="\/help">Get help with email preferences<\/a>/);
  }
});

test('signed-out withdrawal times out and retries in a browser without AbortSignal.timeout', async () => {
  const html = optionalEmailWithdrawalHtml({ projectUrl: project });
  let click, expire, focused;
  const button = {
    hidden: true, disabled: false, focus: () => { focused = 'button'; },
    addEventListener(name, handler) { assert.equal(name, 'click'); click = handler; },
  };
  const status = { focus: () => { focused = 'status'; } };
  const requests = [];
  runInNewContext(html.match(/<script>([\s\S]+?)<\/script>/)[1], {
    location: { pathname: pagePath, hash: '#token=' + token },
    history: { replaceState: (_state, _title, path) => assert.equal(path, pagePath) },
    document: { getElementById: id => id === 'withdraw' ? button : status },
    URLSearchParams, AbortController,
    setTimeout(callback, ms) { assert.equal(ms, 15000); expire = callback; return 42; },
    clearTimeout(handle) { assert.equal(handle, 42); expire = undefined; },
    fetch(url, request) {
      requests.push({ url, request });
      return requests.length === 1
        ? new Promise((_resolve, reject) => request.signal.addEventListener('abort', () => reject(new Error())))
        : Promise.resolve({ status: 200 });
    },
  });
  assert.equal(button.hidden, false);
  assert.equal(requests.length, 0);
  const first = click({ isTrusted: true });
  await click({ isTrusted: true });
  assert.equal(requests.length, 1, 'do not submit twice while waiting');
  expire();
  await first;
  assert.equal(expire, undefined);
  assert.equal(button.disabled, false);
  assert.equal(focused, 'button');
  assert.match(status.textContent, /Try again/);
  await click({ isTrusted: true });
  assert.equal(expire, undefined);
  assert.equal(focused, 'status');
  assert.equal(button.hidden, true);
  assert.match(status.textContent, /^Request received\. If this email link is still valid,/);
  assert.equal(requests.length, 2);
  for (const { url, request } of requests) {
    assert.equal(url, project + endpointPath);
    assert.equal(request.method, 'POST');
    assert.equal(request.body.toString(), 'token=' + token);
    assert.equal(request.credentials, 'omit');
    assert.equal(request.referrerPolicy, 'no-referrer');
  }
  assert.equal(requests[0].request.signal.aborted, true);
  assert.equal(requests[1].request.signal.aborted, false);
});

async function browser() {
  const require = createRequire(import.meta.url);
  const { chromium } = require(process.env.MINTEA_WITHDRAWAL_PLAYWRIGHT || 'playwright-core');
  return chromium.launch({
    executablePath: process.env.MINTEA_WITHDRAWAL_CHROMIUM, headless: true,
    args: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND'],
  });
}

async function render(context, html, responses = []) {
  const requests = [];
  const unexpected = [];
  await context.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === site && url.pathname === pagePath) {
      assert.deepEqual([url.search, url.hash], ['', '']);
      return route.fulfill({
        status: 200, headers: {
          'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
          'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': "frame-ancestors 'none'",
        }, body: html,
      });
    }
    if (url.origin === project && url.pathname === endpointPath) {
      requests.push({ url, body: request.postData(), method: request.method(), headers: await request.allHeaders() });
      return route.fulfill({ status: responses.shift() ?? 200, headers: { 'Access-Control-Allow-Origin': site, Vary: 'Origin' } });
    }
    unexpected.push(url.origin + url.pathname);
    await route.abort();
  });
  const page = await context.newPage();
  return { page, requests, unexpected };
}

test('the signed-out email page confirms with the keyboard, omits credentials and retries without changing URLs', {
  skip: !enabled,
}, async () => {
  const instance = await browser();
  try {
    const context = await instance.newContext({ viewport: { width: 320, height: 650 }, serviceWorkers: 'block' });
    await context.addInitScript(() => Object.defineProperty(AbortSignal, 'timeout', { value: undefined }));
    await context.addCookies([{ name: 'fictional', value: 'never-send', domain: new URL(project).hostname, path: '/' }]);
    const dir = process.env.MINTEA_WITHDRAWAL_BROWSER_DIST;
    const html = dir ? await readFile(join(dir, pagePath.slice(1) + '.html'), 'utf8')
      : optionalEmailWithdrawalHtml({ projectUrl: project, supportEmail: 'fixture-support@example.test' });
    const { page, requests, unexpected } = await render(context, html, [503, 200]);
    await page.goto(site + pagePath + '#token=' + token);
    await page.getByRole('heading', { name: 'Stop optional alert emails' }).waitFor();
    const stop = page.getByRole('button', { name: 'Turn off optional alert emails' });
    await stop.waitFor();
    assert.equal(page.url(), site + pagePath);
    assert.equal(requests.length, 0, 'a GET and JS load cannot withdraw consent');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= 320), true);
    await stop.dispatchEvent('click');
    assert.equal(requests.length, 0, 'a synthetic click cannot submit');
    await page.keyboard.press('Tab');
    assert.equal(await stop.evaluate(node => node === document.activeElement), true);
    await page.keyboard.press('Enter');
    await page.getByText('We couldn’t confirm your request. Try again or get help below.').waitFor();
    assert.equal(await stop.evaluate(node => node === document.activeElement), true);
    await page.keyboard.press('Enter');
    const status = page.getByRole('status');
    await page.getByText(/^Request received\./).waitFor();
    assert.equal(await status.evaluate(node => node === document.activeElement), true);
    assert.equal(await stop.isVisible(), false);
    assert.deepEqual(requests.map(({ body, method }) => [body, method]), Array.from({ length: 2 }, () => ['token=' + token, 'POST']));
    assert.ok(requests.every(({ url, headers }) => !url.search && !url.hash && !headers.cookie && !headers.authorization && !headers.referer));
    assert.deepEqual(unexpected, []);
  } finally {
    await instance.close();
  }
});

test('a malformed fragment, demo export, or JavaScript-disabled browser can still reach signed-out Help', {
  skip: !enabled,
}, async () => {
  const instance = await browser();
  try {
    for (const [js, configured, fragment] of [
      [true, true, '#token=malformed'], [true, false, '#token=' + token], [false, true, '#token=' + token],
    ]) {
      const context = await instance.newContext({ javaScriptEnabled: js, serviceWorkers: 'block' });
      const html = optionalEmailWithdrawalHtml({ projectUrl: configured ? project : undefined });
      const { page, requests, unexpected } = await render(context, html);
      await page.goto(site + pagePath + fragment);
      await page.getByRole('heading', { name: 'Stop optional alert emails' }).waitFor();
      assert.equal(await page.getByRole('button', { name: 'Turn off optional alert emails' }).isVisible(), false);
      assert.equal(await page.getByRole('link', { name: 'Get help with email preferences' }).getAttribute('href'), '/help');
      if (js) assert.equal(page.url(), site + pagePath);
      else await page.getByText(/^Enable JavaScript to use this page/).waitFor();
      assert.deepEqual(requests, []);
      assert.deepEqual(unexpected, []);
      await context.close();
    }
  } finally {
    await instance.close();
  }
});
