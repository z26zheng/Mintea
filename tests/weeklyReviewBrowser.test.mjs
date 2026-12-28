import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { canonicalMinteaOrigin as origin } from '../apps/mintea/lib/siteUrl.js';
import { withLedgerFixture } from '../scripts/local-ledger-fixture.mjs';
import { enableWeeklyReviewEmail } from './support/alertChoices.mjs';
import { authOrigin, directory, serveWebFile, verifyBrowserExport } from './support/isolatedWebExport.mjs';

const enabled = directory && process.env.MINTEA_EMAIL_WEBKIT_QA === '1' && process.env.MINTEA_LOCAL_LEDGER_QA === '1';
const acknowledge = '/rest/v1/rpc/acknowledge_weekly_review';
const preferenceSave = '/rest/v1/rpc/set_alert_email_preference';
const preferenceRpcs = [preferenceSave, ...['initialize_reporting_timezone', 'refresh_my_weekly_review_notification',
  'get_visible_bank_connections_with_environment', 'current_account_alert_details'].map(name => '/rest/v1/rpc/' + name)];
const schedules = '/rest/v1/recurring_bill_plans';
const data = result => {
  assert.ifError(result.error);
  return result.data;
};

async function createReview({ readers: { owner }, client, service, edge }) {
  const actor = client(owner);
  const { household_id: home } = data(await actor.from('profiles').select('household_id').eq('id', owner.id).single());
  const now = new Date();
  // The pending reminder must be in a week that has passed Monday 09:00.
  const timezone = now.getUTCDay() === 1 && now.getUTCHours() < 9 ? 'Etc/GMT+12' : 'UTC';
  data(await service.from('households').update({ timezone }).eq('id', home));
  data(await service.from('accounts').insert({
    household_id: home, owner_user_id: owner.id, name: 'Fictional savings', type: 'depository',
    is_asset: true, is_manual: true, visibility: 'private',
  }));
  await enableWeeklyReviewEmail(actor, owner.id, home);
  assert.equal(data(await service.rpc('refresh_weekly_review_notification', {
    p_household_id: home, p_recipient_user_id: owner.id,
  })), 1);
  const user = {
    id: owner.id, aud: 'authenticated', role: 'authenticated', email: owner.email, factors: [],
    app_metadata: { provider: 'email', providers: ['email'] }, user_metadata: {},
    created_at: now.toISOString(), email_confirmed_at: now.toISOString(),
  };
  return {
    session: {
      user, access_token: edge.token(owner), token_type: 'bearer', refresh_token: 'fictional-refresh',
      expires_in: 600, expires_at: Math.floor(now.getTime() / 1000) + 600,
    },
    delivery: async () => data(await service.from('notification_deliveries').select('status,attempts')
      .eq('recipient_user_id', owner.id).single()),
    states: async () => data(await actor.from('notification_states').select('notification_key,read_at')
      .eq('user_id', owner.id).like('notification_key', 'weekly-review:%')),
    markUnread: async key => data(await actor.from('notification_states').update({ read_at: null })
      .eq('user_id', owner.id).eq('notification_key', key)),
  };
}

// Only Auth's identity check is simulated. All reporting and inbox reads,
// including the acknowledgement, use the signed-in role through a Unix socket.
async function installRoutes(context, edge, session, { preferences = false } = {}) {
  const accepted = [];
  const saves = [];
  let blocked = 0;
  let failBills = true;
  const resumeBills = Promise.withResolvers();
  const key = 'sb-' + new URL(authOrigin).hostname.split('.')[0] + '-auth-token';
  await context.addInitScript(({ origin, key, session }) => {
    if (location.origin === origin) localStorage.setItem(key, JSON.stringify(session));
  }, { origin, key, session });
  await context.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    const method = request.method();
    const deny = () => { blocked++; return route.abort(); };
    if (url.origin === origin && method === 'GET') return serveWebFile(route, url);
    if (url.origin !== authOrigin) return deny();
    const headers = {
      'access-control-allow-origin': origin,
      'access-control-allow-headers': request.headers()['access-control-request-headers'] ?? 'authorization, apikey, content-type',
      'access-control-allow-methods': 'GET, HEAD, OPTIONS, POST',
      'access-control-expose-headers': 'Content-Range',
    };
    if (method === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (request.headers().authorization !== 'Bearer ' + session.access_token) return deny();
    if (url.pathname === '/auth/v1/user' && method === 'GET') return route.fulfill({ json: session.user, headers });
    const reading = ['GET', 'HEAD'].includes(method) && /^\/rest\/v1\/[a-z_]+$/.test(url.pathname);
    const allowed = preferences ? preferenceRpcs.includes(url.pathname) : url.pathname === acknowledge;
    if (!reading && !(method === 'POST' && allowed)) return deny();
    if (!preferences && url.pathname === schedules) {
      if (failBills) return route.fulfill({ status: 403, json: { code: '42501', message: 'Fixture pause' }, headers });
      await resumeBills.promise;
    }
    const forwarded = ['authorization', 'accept', 'accept-profile', 'content-profile', 'content-type',
      'prefer', 'range', 'range-unit', 'x-client-info'];
    const response = await edge.transport(edge.origin + url.pathname + url.search, {
      method, body: request.postDataBuffer() ?? undefined,
      headers: Object.fromEntries(Object.entries(request.headers()).filter(([key]) => forwarded.includes(key))),
    });
    const body = Buffer.from(await response.arrayBuffer());
    if (url.pathname === preferenceSave) {
      const { p_kind, p_enabled } = request.postDataJSON();
      saves.push([p_kind, p_enabled, response.ok]);
      // Lose the response after PostgreSQL commits. Only a readback can confirm the change.
      return route.abort('failed');
    }
    if (url.pathname === acknowledge) accepted.push(response.ok ? body.toString() : 'failed');
    for (const key of ['content-type', 'content-range']) if (response.headers.has(key)) headers[key] = response.headers.get(key);
    return route.fulfill({ status: response.status, headers, body });
  });
  return { accepted, saves, blocked: () => blocked, allowBills: () => { failBills = false; },
    resume: resumeBills.resolve };
}

test('weekly email preferences reflow at double text size and confirm one opt-out after a lost reply', {
  skip: !enabled, timeout: 150_000,
}, async ({ signal }) => {
  verifyBrowserExport();
  const { webkit } = createRequire(import.meta.url)(process.env.MINTEA_EMAIL_PLAYWRIGHT_CORE || 'playwright-core');
  await withLedgerFixture(async fixture => {
    const review = await createReview(fixture);
    const browser = await webkit.launch({
      headless: true, executablePath: process.env.MINTEA_EMAIL_WEBKIT, proxy: { server: 'http://127.0.0.1:9' },
    });
    try {
      const context = await browser.newContext({ viewport: { width: 320, height: 690 }, serviceWorkers: 'block' });
      const api = await installRoutes(context, fixture.edge, review.session, { preferences: true });
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', error => errors.push(error.name));
      page.setDefaultTimeout(15_000);
      const byName = (role, name) => page.getByRole(role, { name, exact: true });
      await page.goto(origin + '/notifications?pane=preferences', { waitUntil: 'domcontentloaded' });
      await page.getByText('Weekly only', { exact: true }).waitFor();
      await byName('button', 'Set quiet hours').click();
      const start = byName('textbox', 'Start time');
      assert.equal(await start.inputValue(), '10:00 PM');
      await start.fill('10:37 PM');
      await page.addStyleTag({ content: 'html {font-size: 200% !important}' });
      await page.evaluate(() => document.fonts.ready);
      await page.waitForFunction(() => {
        const field = document.querySelector('input[aria-label="Start time"]');
        return field && parseFloat(getComputedStyle(field).fontSize) >= 32 && field.scrollWidth <= field.clientWidth + 1;
      }, null, { timeout: 5000 });
      assert.equal(await start.inputValue(), '10:37 PM');
      assert.equal(await byName('textbox', 'End time').evaluate(el => el.scrollWidth <= el.clientWidth + 1), true);
      for (const label of ['Alerts', 'Preferences', 'Quiet hours', 'Family access notices', 'Save quiet hours',
        'Turn off optional alert emails']) {
        const split = await page.getByText(label, { exact: true }).evaluate(el => {
          const node = el.firstChild;
          const range = document.createRange();
          return [...node.textContent.matchAll(/\S+/g)].some(word => {
            range.setStart(node, word.index);
            range.setEnd(node, word.index + word[0].length);
            return range.getClientRects().length > 1;
          });
        });
        assert.equal(split, false, label);
      }
      await byName('button', 'Turn off optional alert emails').press('Enter');
      await page.getByText('Optional alert emails are off.', { exact: true }).waitFor();
      await page.waitForFunction(() => document.activeElement.textContent === 'Optional alert emails are off.', null, { timeout: 5000 });
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.getByText('All topics off', { exact: true }).waitFor();
      assert.equal(await byName('switch', 'Weekly review reminder by email').isChecked(), false);
      assert.deepEqual(api.saves, [[null, false, true]]);
      assert.equal(api.blocked(), 0);
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  }, signal, { serviceAccess: true, edgeAccess: true });
});

test('a signed-in weekly review in WebKit suppresses pending mail only after the complete foreground view', {
  skip: !enabled, timeout: 150_000,
}, async ({ signal }) => {
  verifyBrowserExport();
  const { webkit } = createRequire(import.meta.url)(process.env.MINTEA_EMAIL_PLAYWRIGHT_CORE || 'playwright-core');
  await withLedgerFixture(async fixture => {
    const review = await createReview(fixture);
    assert.deepEqual(await review.delivery(), { status: 'pending', attempts: 0 });
    const browser = await webkit.launch({
      headless: true, executablePath: process.env.MINTEA_EMAIL_WEBKIT, proxy: { server: 'http://127.0.0.1:9' },
    });
    try {
      const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
      const api = await installRoutes(context, fixture.edge, review.session);
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', error => errors.push(error.name));
      page.setDefaultTimeout(15_000);
      const complete = () => page.getByText('Bills due in the next 7 days', { exact: true }).waitFor();
      const received = () => page.waitForResponse(reply => reply.url() === authOrigin + acknowledge &&
        reply.request().method() === 'POST');
      const frames = () => page.evaluate(() => new Promise(resolve =>
        requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))));
      const show = state => page.evaluate(state => {
        if (state === 'hidden') Object.defineProperty(document, 'visibilityState', { configurable: true, value: state });
        else delete document.visibilityState;
        document.dispatchEvent(new Event('visibilitychange'));
      }, state);

      await page.goto(origin + '/review', { waitUntil: 'domcontentloaded' });
      await page.getByRole('heading', { name: 'Weekly review', exact: true }).waitFor();
      await page.getByText('Could not check the next seven days of bills.', { exact: true }).waitFor();
      await frames();
      assert.deepEqual(api.accepted, [], 'no acknowledgement when bill schedules fail');
      assert.deepEqual(await review.states(), []);

      api.allowBills();
      const requested = page.waitForRequest(request => request.url().startsWith(authOrigin + schedules + '?') &&
        request.method() === 'GET');
      await page.getByRole('button', { name: 'Refresh weekly review' }).click();
      await requested;
      await show('hidden');
      api.resume();
      await frames();
      assert.deepEqual(api.accepted, [], 'a background tab cannot consume the pending reminder');
      assert.deepEqual(await review.delivery(), { status: 'pending', attempts: 0 });

      await Promise.all([received(), show('visible'), complete()]);
      await page.getByText('Net cash flow', { exact: true }).waitFor();
      await frames();
      assert.deepEqual(api.accepted, ['true']);
      assert.deepEqual(await review.delivery(), { status: 'suppressed', attempts: 0 });
      const [state] = await review.states();
      assert.ok(state.read_at);
      await review.markUnread(state.notification_key);
      await Promise.all([received(), page.reload({ waitUntil: 'domcontentloaded' })]);
      await complete();
      await frames();
      assert.deepEqual(api.accepted, ['true', 'false']);
      assert.deepEqual(await review.states(), [{ ...state, read_at: null }], 'the second visit preserves Mark unread');
      assert.deepEqual(await review.delivery(), { status: 'suppressed', attempts: 0 });
      assert.equal(api.blocked(), 0);
      assert.deepEqual(errors, []);
      await context.close();
    } finally {
      await browser.close();
    }
  }, signal, { serviceAccess: true, edgeAccess: true });
});
