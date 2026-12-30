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
    assert.match(html, /older link, a new email address or different alert settings\?/);
    assert.match(html, /<a href="\/notifications\?pane=preferences">Sign in to manage email preferences<\/a>/);
    assert.match(html, /<a href="\/help">Get help with email preferences<\/a>/);
  }
});

test('signed-out withdrawal times out and retries in a browser without AbortSignal.timeout', async () => {
  const html = optionalEmailWithdrawalHtml({ projectUrl: project });
  let click, expire, focused;
  let button = {
    hidden: true, disabled: false, focus: () => { focused = 'button'; },
    cloneNode() { return { ...this }; },
    replaceWith(next) { button = next; },
    addEventListener(name, handler) { assert.equal(name, 'click'); click = handler; },
  };
  const status = { focus: () => { focused = 'status'; } };
  const requests = [];
  const location = { origin: site, pathname: pagePath, hash: '#token=' + token, href: site + pagePath + '#token=' + token };
  runInNewContext(html.match(/<script>([\s\S]+?)<\/script>/)[1], {
    location, window: { addEventListener() {} },
    history: { replaceState: (_state, _title, path) => {
      assert.equal(path, pagePath);
      location.href = site + path;
      location.hash = '';
    } },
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

async function browser(engine = 'chromium') {
  const require = createRequire(import.meta.url);
  const playwright = require(process.env.MINTEA_WITHDRAWAL_PLAYWRIGHT || process.env.MINTEA_PRIVACY_PLAYWRIGHT_CORE || 'playwright-core');
  return playwright[engine].launch({
    headless: true, proxy: { server: 'http://127.0.0.1:9' },
    ...(engine === 'webkit' ? { executablePath: process.env.MINTEA_EMAIL_WEBKIT } : {
      executablePath: process.env.MINTEA_WITHDRAWAL_CHROMIUM,
      args: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND'],
    }),
  });
}

test('replacing an email link retires earlier clicks, replies and history entries', async () => {
  const html = optionalEmailWithdrawalHtml({ projectUrl: project });
  const original = site + pagePath;
  const location = { origin: site, pathname: pagePath, href: original, hash: '' };
  const status = { focus() { throw new Error('Earlier confirmation took focus'); } };
  let button = {
    cloneNode() { return { ...this, click: null }; },
    replaceWith(next) { button = next; },
    addEventListener(name, handler) { assert.equal(name, 'click'); this.click = handler; },
  };
  const listeners = {};
  const delivered = Promise.withResolvers();
  const requests = [];
  const replace = hash => {
    const oldURL = location.href;
    location.hash = hash;
    location.href = original + hash;
    listeners.hashchange({ isTrusted: true, oldURL, newURL: location.href });
  };
  runInNewContext(html.match(/<script>([\s\S]+?)<\/script>/)[1], {
    location, window: { addEventListener(name, callback) { listeners[name] = callback; } },
    history: { replaceState() { location.href = original; location.hash = ''; } },
    document: { getElementById: id => id === 'withdraw' ? button : status },
    URLSearchParams, AbortController, setTimeout, clearTimeout,
    fetch(_, options) { requests.push(options.body.get('token')); return delivered.promise; },
  });
  assert.equal(button.hidden, true);
  replace('#token=' + token);
  const first = button;
  const pending = first.click({ isTrusted: true });
  replace('#token=' + 'b'.repeat(64));
  const second = button;
  delivered.resolve({ status: 200 });
  await pending;
  assert.notEqual(first, second);
  assert.equal(button, second);
  assert.equal(button.hidden || button.disabled, false);
  assert.equal(status.textContent, '');
  listeners.popstate();
  assert.equal(button.hidden, true);
  await second.click({ isTrusted: true });
  assert.deepEqual(requests, [token]);
  replace('#token=' + token);
  assert.equal(button.hidden, false);
  listeners.pagehide();
  listeners.pageshow({ persisted: true });
  assert.equal(button.hidden, true);
  assert.equal(location.href, original);
});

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
      return route.fulfill({ status: await responses.shift() ?? 200, headers: { 'Access-Control-Allow-Origin': site, Vary: 'Origin' } });
    }
    unexpected.push(url.origin + url.pathname);
    await route.abort();
  });
  const page = await context.newPage();
  return { page, requests, unexpected };
}

const pageDocument = async () => process.env.MINTEA_WITHDRAWAL_BROWSER_DIST
  ? readFile(join(process.env.MINTEA_WITHDRAWAL_BROWSER_DIST, pagePath.slice(1) + '.html'), 'utf8')
  : optionalEmailWithdrawalHtml({ projectUrl: project, supportEmail: 'fixture-support@example.test' });

for (const engine of ['chromium', 'webkit']) {
  test(engine + ' gives each same-tab email link its own confirmation even if the last reply arrives late', {
    skip: !enabled || (engine === 'webkit' && process.env.MINTEA_EMAIL_WEBKIT_QA !== '1'),
  }, async t => {
    const instance = await browser(engine);
    const delayed = Promise.withResolvers();
    t.after(async () => {
      delayed.resolve(503);
      await instance.close();
    });
    const context = await instance.newContext({ serviceWorkers: 'block' });
    const { page, requests, unexpected } = await render(context, await pageDocument(), [delayed.promise, 200, 200]);
    page.setDefaultTimeout(6000);
    const address = site + pagePath;
    const stop = page.getByRole('button', { name: 'Turn off optional alert emails' });
    const status = page.getByRole('status');
    const open = async value => {
      await page.evaluate(value => { location.hash = 'token=' + value; }, value);
      await page.waitForFunction(address => location.href === address, address);
    };
    const second = 'b1'.repeat(32);
    const third = 'c2'.repeat(32);
    await page.goto(address + '#token=' + token);
    await stop.waitFor();
    const submitted = page.waitForRequest(project + endpointPath);
    await stop.press('Enter');
    await submitted;
    await open(second);
    assert.equal(await stop.isEnabled(), true);
    assert.equal(await stop.evaluate(node => node === document.activeElement), false);
    const settled = page.waitForResponse(project + endpointPath);
    delayed.resolve(503);
    await settled;
    assert.equal(await status.textContent(), '');
    await stop.press('Enter');
    await page.getByText(/^Request received\./).waitFor();
    await open(third);
    assert.equal(await stop.isVisible(), true);
    assert.doesNotMatch(await status.textContent(), /Request received|Try again/);
    await open('malformed');
    assert.equal(await stop.isVisible(), false);
    assert.match(await status.textContent(), /Open the link/);
    await open(third);
    await stop.press('Enter');
    await page.getByText(/^Request received\./).waitFor();
    assert.deepEqual(requests.map(({ body }) => body), [token, second, third].map(value => 'token=' + value));
    assert.deepEqual(unexpected, []);
  });
}

test('the signed-out email page confirms with the keyboard, omits credentials and retries without changing URLs', {
  skip: !enabled,
}, async () => {
  const instance = await browser();
  try {
    const context = await instance.newContext({ viewport: { width: 320, height: 650 }, serviceWorkers: 'block' });
    await context.addInitScript(() => Object.defineProperty(AbortSignal, 'timeout', { value: undefined }));
    await context.addCookies([{ name: 'fictional', value: 'never-send', domain: new URL(project).hostname, path: '/' }]);
    const html = await pageDocument();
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
