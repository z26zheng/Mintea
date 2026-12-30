import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import test from 'node:test';
import { verifyPrivateCheckIns } from './support/privateCheckInCalendar.mjs';
import { canonicalMinteaOrigin as origin } from '../apps/mintea/lib/siteUrl.js';
import { directory, verifyBrowserExport } from './support/isolatedWebExport.mjs';
import { authStorageKey, clock, installSignedInWebExport, viewer } from './support/signedInWebExport.mjs';

const enabled = Boolean(directory) && process.env.MINTEA_CARD_EXPORT_QA === '1';
const authLock = 'mintea:auth-storage:v1';

function installRoutes(context) {
  return installSignedInWebExport(context, ({ endpoint, method, request, reply }) => {
    if (method === 'GET' && endpoint === '/rest/v1/accounts') return reply([]);
    if (method !== 'POST') return;
    const body = request.postDataJSON();
    if (endpoint === '/rest/v1/rpc/read_credit_journal' && body.p_viewer === viewer && Object.keys(body).length === 1) {
      return reply({ code: 'PGRST000', message: 'Fictional journal outage' }, 503);
    }
    if (endpoint === '/functions/v1/credit-report' && body.viewer === viewer && body.action === 'status' && Object.keys(body).length === 2) {
      return reply({ status: { phase: 'off', mode: null, id: null } });
    }
  });
}

async function calendarFile(page, action) {
  const [download] = await Promise.all([page.waitForEvent('download'), action.press('Enter')]);
  try {
    assert.equal(download.suggestedFilename(), 'mintea-personal-check-ins.ics');
    return await readFile(await download.path(), 'utf8');
  } finally {
    await download.delete();
  }
}

for (const engine of ['chromium', 'webkit']) {
  test(engine + ' release export downloads free card check-ins and requires the current sign-in', {
    skip: !enabled, timeout: 75_000,
  }, async () => {
    verifyBrowserExport();
    const playwright = createRequire(import.meta.url)(process.env.MINTEA_CARD_PLAYWRIGHT_CORE || 'playwright-core');
    const executablePath = engine === 'chromium' ? process.env.MINTEA_CARD_CHROMIUM : process.env.MINTEA_CARD_WEBKIT;
    // The proxy is a network-denied fallback. The fixture fulfills each permitted request.
    const browser = await playwright[engine].launch({
      headless: true, executablePath, proxy: { server: 'http://127.0.0.1:9' },
    });
    try {
      const context = await browser.newContext({
        viewport: engine === 'chromium' ? { width: 320, height: 680 } : { width: 1024, height: 768 },
        serviceWorkers: 'block', timezoneId: 'UTC', acceptDownloads: true, reducedMotion: 'reduce',
      });
      const api = await installRoutes(context);
      const page = await context.newPage();
      const downloads = [];
      page.on('download', download => downloads.push(download.suggestedFilename()));
      page.setDefaultTimeout(12_000);
      await page.clock.setFixedTime(clock);
      const credit = origin + '/credit';
      const open = () => page.getByRole('button', { name: 'Plan free reminders', exact: true });
      const download = page.getByRole('button', { name: 'Download reminders', exact: true });
      const response = await page.goto(credit, { waitUntil: 'domcontentloaded' });
      assert.equal(response?.status(), 200);
      await page.getByText('Your score history couldn’t load.', { exact: false }).waitFor();
      await open().press('Enter');
      const heading = page.getByRole('heading', { name: 'Choose your check-ins', exact: true });
      await heading.waitFor();
      await page.waitForFunction(() => document.activeElement?.textContent === 'Choose your check-ins');
      await page.keyboard.press('Tab');
      const quarterly = page.getByRole('radio', { name: 'Every 3 months', exact: true });
      assert.equal(await quarterly.evaluate(node => node === document.activeElement), true);
      await page.keyboard.press('ArrowLeft');
      const monthly = page.getByRole('radio', { name: 'Monthly', exact: true });
      assert.equal(await monthly.getAttribute('aria-checked'), 'true');
      assert.equal(await monthly.evaluate(node => node === document.activeElement), true);
      await page.getByRole('textbox', { name: 'First reminder, year month day', exact: true }).fill('2028-01-31');
      await page.getByText('12 calendar events over one year', { exact: true }).waitFor();
      assert.equal(await page.getByLabel('February 29, 2028', { exact: true }).textContent(), 'Feb 29');
      assert.equal(await page.getByLabel('March 31, 2028', { exact: true }).textContent(), 'Mar 31');
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);

      // Count the synchronous anchor clicks as well as browser download events.
      // A reload after the access check must not hide a late file handoff.
      await page.evaluate(() => {
        window.calendarFileHandoffs = 0;
        document.addEventListener('click', event => {
          if (event.target instanceof HTMLAnchorElement && event.target.download === 'mintea-personal-check-ins.ics') {
            window.calendarFileHandoffs++;
          }
        }, true);
      });
      const content = await calendarFile(page, download);
      verifyPrivateCheckIns(content, ['20280131', '20280229', '20280331', '20280430', '20280531', '20280630',
        '20280731', '20280831', '20280930', '20281031', '20281130', '20281231']);
      await page.getByRole('status').filter({ hasText: 'Download started.' }).waitFor();
      assert.equal(await calendarFile(page, download), content);
      await download.press('Escape');
      await open().waitFor();
      await page.waitForFunction(() => document.activeElement?.textContent === 'Plan free reminders');
      await open().press('Enter');

      // Delay the browser click behind the same lock used by credential changes.
      await page.evaluate(async name => {
        const acquired = Promise.withResolvers();
        const release = Promise.withResolvers();
        window.releaseCalendarAuthLock = release.resolve;
        void navigator.locks.request(name, async () => { acquired.resolve(); await release.promise; });
        await acquired.promise;
      }, authLock);
      await download.press('Enter');
      await page.waitForFunction(async name => (await navigator.locks.query()).pending.some(lock => lock.name === name), authLock);
      assert.equal(downloads.length, 2);
      await page.evaluate(key => {
        localStorage.removeItem(key);
        window.releaseCalendarAuthLock();
      }, authStorageKey);
      await page.waitForFunction(async name => {
        const locks = await navigator.locks.query();
        return ![...locks.pending, ...locks.held].some(lock => lock.name === name);
      }, authLock);
      await page.waitForFunction(() =>
        !document.querySelector('[aria-label="Download reminders"][aria-busy="true"]'));
      assert.equal(await page.evaluate(() => window.calendarFileHandoffs), 2);
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForURL(url => url.pathname === '/sign-in');
      assert.equal(await open().count(), 0);
      assert.equal(downloads.length, 2);
      assert.equal(api.requests.some(([, path]) => path === '/rest/v1/rpc/read_credit_journal'), true);
      assert.deepEqual(api.rejected, [], 'The fixture refuses unrecognized requests, sends, and network access.');
    } finally {
      await browser.close();
    }
  });
}
