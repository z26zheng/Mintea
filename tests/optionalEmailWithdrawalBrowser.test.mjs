import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import test from 'node:test';
import { optionalEmailWithdrawalHtml } from '../scripts/optional-email-withdrawal-page.mjs';

const enabled = process.env.MINTEA_WITHDRAWAL_BROWSER_QA === '1';
const site = 'https://accounts.example.com';
const project = process.env.MINTEA_WITHDRAWAL_BROWSER_PROJECT || 'https://mail-project.example.com';
const pagePath = '/static/email/withdrawal';
const endpointPath = '/functions/v1/notification-email-feedback/withdrawal';
const token = 'a0'.repeat(32);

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
