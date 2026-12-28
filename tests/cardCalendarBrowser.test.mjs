import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import test from 'node:test';
import { canonicalMinteaOrigin as origin } from '../apps/mintea/lib/siteUrl.js';
import { authOrigin, directory, serveWebFile, verifyBrowserExport } from './support/isolatedWebExport.mjs';

const enabled = Boolean(directory) && process.env.MINTEA_CARD_EXPORT_QA === '1';
const authStorageKey = 'sb-' + new URL(authOrigin).hostname.split('.')[0] + '-auth-token';
const authLock = 'mintea:auth-storage:v1';
const clock = new Date('2028-01-24T18:00:00Z');
const viewer = '77000000-0000-4000-8000-000000000001';
const household = '77000000-0000-4000-8000-000000000002';

function session() {
  const metadata = { provider: 'email', providers: ['email'] };
  const now = Math.floor(clock.getTime() / 1000);
  const expires = now + 3600;
  const user = {
    id: viewer, role: 'authenticated', aud: 'authenticated', email: 'calendar-reader@example.test',
    email_confirmed_at: clock.toISOString(), created_at: clock.toISOString(), app_metadata: metadata,
    user_metadata: {}, factors: [],
  };
  const encode = data => Buffer.from(JSON.stringify(data)).toString('base64url');
  const header = encode({ alg: 'HS256', typ: 'JWT' });
  const payload = encode({
    iss: authOrigin + '/auth/v1', aud: user.aud, sub: viewer, email: user.email, role: user.role,
    app_metadata: metadata, aal: 'aal1', amr: [{ method: 'password', timestamp: now }],
    session_id: '77000000-0000-4000-8000-000000000003', iat: now, exp: expires,
  });
  const signature = createHmac('sha256', 'fictional-calendar-export-only').update(header + '.' + payload).digest('base64url');
  return {
    user, token_type: 'bearer', access_token: [header, payload, signature].join('.'),
    refresh_token: 'fictional-calendar-refresh', expires_at: expires, expires_in: 3600,
  };
}

async function installRoutes(context) {
  const saved = session();
  const rejected = [];
  const requests = [];
  await context.addInitScript(({ origin, key, saved }) => {
    if (location.origin !== origin || sessionStorage.getItem('calendar-fixture-loaded')) return;
    localStorage.setItem(key, JSON.stringify(saved));
    sessionStorage.setItem('calendar-fixture-loaded', '1');
  }, { origin, key: authStorageKey, saved });
  await context.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    const method = request.method();
    if (url.origin === origin && ['GET', 'HEAD'].includes(method)) return serveWebFile(route, url);
    const reject = () => { rejected.push([method, url.origin, url.pathname]); return route.abort(); };
    if (url.origin !== authOrigin) return reject();
    const headers = {
      'access-control-allow-origin': origin,
      'access-control-allow-headers': request.headers()['access-control-request-headers'] ??
        'authorization, apikey, content-type, x-client-info, accept-profile, content-profile, range',
      'access-control-allow-methods': 'GET, HEAD, OPTIONS, POST',
    };
    if (method === 'OPTIONS') return route.fulfill({ status: 204, headers });
    const reply = (json, status = 200) => route.fulfill({ json, status, headers });
    const endpoint = url.pathname;
    requests.push([method, endpoint]);
    if (method === 'POST' && endpoint === '/rest/v1/rpc/mintea_signup_open' && request.postData() === '{}') return reply(false);
    if (request.headers().authorization !== 'Bearer ' + saved.access_token) return reject();
    if (method === 'GET') {
      switch (endpoint) {
        case '/auth/v1/user': return reply(saved.user);
        case '/rest/v1/household_members': return reply([{ household_id: household, user_id: viewer, role: 'owner' }]);
        case '/rest/v1/accounts': return reply([]);
        case '/rest/v1/profiles':
          return reply({ id: viewer, household_id: household, display_name: 'Fictional calendar reader', timezone: 'UTC' });
        case '/rest/v1/households': return reply({ timezone: 'UTC' });
        default: return reject();
      }
    }
    if (method !== 'POST') return reject();
    const body = request.postDataJSON();
    if (endpoint === '/rest/v1/rpc/read_credit_journal' && body.p_viewer === viewer && Object.keys(body).length === 1) {
      return reply({ code: 'PGRST000', message: 'Fictional journal outage' }, 503);
    }
    if (endpoint === '/functions/v1/credit-report' && body.viewer === viewer && body.action === 'status' && Object.keys(body).length === 2) {
      return reply({ status: { phase: 'off', mode: null, id: null } });
    }
    return reject();
  });
  return { rejected, requests };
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

function verifyCalendar(text) {
  const lines = text.split('\r\n');
  assert.deepEqual(lines.slice(0, 4), ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Mintea//Calendar//EN', 'CALSCALE:GREGORIAN']);
  assert.deepEqual(lines.slice(-2), ['END:VCALENDAR', '']);
  assert.equal(lines.length, 12 * 8 + 6);
  const dates = ['20280131', '20280229', '20280331', '20280430', '20280531', '20280630',
    '20280731', '20280831', '20280930', '20281031', '20281130', '20281231'];
  const uids = new Set();
  for (const [index, day] of dates.entries()) {
    const start = 4 + 8 * index;
    const event = lines.slice(start, start + 8);
    assert.match(event[1], /^UID:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i);
    assert.match(event[2], /^DTSTAMP:\d{8}T\d{6}Z$/);
    assert.deepEqual(event, [
      'BEGIN:VEVENT', event[1], event[2], 'DTSTART;VALUE=DATE:' + day,
      'SUMMARY:Personal check-in', 'CLASS:PRIVATE', 'TRANSP:TRANSPARENT', 'END:VEVENT',
    ]);
    uids.add(event[1]);
  }
  assert.equal(uids.size, dates.length);
  assert.doesNotMatch(text, /VALARM|mailto:|https:|calendar-reader|fictional|payment|charge|autopay/i);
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
      verifyCalendar(content);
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
