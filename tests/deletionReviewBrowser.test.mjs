import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { canonicalMinteaOrigin as origin } from '../apps/mintea/lib/siteUrl.js';
import { withLedgerFixture } from '../scripts/local-ledger-fixture.mjs';
import { authOrigin, directory, serveWebFile, verifyBrowserExport } from './support/isolatedWebExport.mjs';

const enabled = directory && process.env.MINTEA_LOCAL_LEDGER_QA === '1';
const key = 'sb-' + new URL(authOrigin).hostname.split('.')[0] + '-auth-token';

// Use a fictional login and the actual local ledger preview. The browser can
// read its household and ask for a preview. No confirmation can reach a worker.
async function installReview(context, edge, reader, review) {
  const now = new Date();
  const user = {
    id: reader.id, aud: 'authenticated', role: 'authenticated', email: reader.email, factors: [],
    app_metadata: { provider: 'email', providers: ['email'] }, user_metadata: {},
    created_at: now.toISOString(), email_confirmed_at: now.toISOString(),
  };
  const session = {
    user, access_token: edge.token(reader), token_type: 'bearer', refresh_token: 'fictional-refresh',
    expires_in: 600, expires_at: Math.floor(now.getTime() / 1000) + 600,
  };
  const activity = { blocked: 0, previews: 0 };
  await context.addInitScript(({ origin, key, session }) => {
    if (location.origin === origin) localStorage.setItem(key, JSON.stringify(session));
  }, { origin, key, session });
  await context.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    const method = request.method();
    const deny = () => { activity.blocked++; return route.abort(); };
    if (url.origin === origin && method === 'GET') return serveWebFile(route, url);
    if (url.origin !== authOrigin) return deny();
    const headers = {
      'access-control-allow-origin': origin,
      'access-control-allow-headers': request.headers()['access-control-request-headers'] ?? 'authorization, apikey, content-type',
      'access-control-allow-methods': 'GET, OPTIONS, POST',
    };
    if (method === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (request.headers().authorization !== 'Bearer ' + session.access_token) return deny();
    if (method === 'POST' && url.pathname === '/functions/v1/delete-account' && request.postData() === '{"preview":true}') {
      activity.previews++;
      return route.fulfill({ json: review, headers });
    }
    if (method !== 'GET') return deny();
    if (url.pathname === '/auth/v1/user') return route.fulfill({ json: user, headers });
    if (!['/rest/v1/household_members', '/rest/v1/accounts', '/rest/v1/profiles', '/rest/v1/households'].includes(url.pathname)) return deny();
    const allowed = ['authorization', 'accept', 'range', 'range-unit', 'accept-profile', 'prefer'];
    const response = await edge.transport(edge.origin + url.pathname + url.search, {
      method, headers: Object.fromEntries(Object.entries(request.headers()).filter(([name]) => allowed.includes(name))),
    });
    return route.fulfill({ status: response.status, headers: { ...headers, 'content-type': 'application/json' },
      body: Buffer.from(await response.arrayBuffer()) });
  });
  return activity;
}

for (const engine of ['chromium', 'webkit']) {
  test(engine + ' returns from retention to a fresh confirmation on new and interrupted deletions', {
    skip: !enabled || (engine === 'webkit' && process.env.MINTEA_EMAIL_WEBKIT_QA !== '1'), timeout: 120_000,
  }, async ({ signal }) => {
    verifyBrowserExport();
    const playwright = createRequire(import.meta.url)(process.env.MINTEA_PRIVACY_PLAYWRIGHT_CORE || 'playwright-core');
    await withLedgerFixture(async ({ readers, edge, service }) => {
      const rpc = async (name, args) => {
        const { data, error } = await service.rpc(name, args);
        assert.ifError(error);
        return data;
      };
      // Only the disposable Family member has already started deletion.
      const pending = { p_user_id: readers.member.id };
      const previous = await rpc('review_account_deletion', pending);
      const prepared = await rpc('prepare_reviewed_account_deletion', { ...pending, p_review_revision: previous.reviewRevision });
      assert.equal(prepared.blockedReason, null);
      const browser = await playwright[engine].launch({
        headless: true, proxy: { server: 'http://127.0.0.1:9' },
        executablePath: engine === 'webkit' ? process.env.MINTEA_EMAIL_WEBKIT : process.env.MINTEA_PRIVACY_CHROMIUM,
      });
      try {
        for (const resume of [false, true]) {
          const reader = resume ? readers.member : readers.outsider;
          const review = await rpc('review_account_deletion', { p_user_id: reader.id });
          assert.equal(review.blockedReason, null);
          assert.equal(review.inProgress, resume);
          assert.equal(review.outcome, resume ? 'left-household' : 'household-deleted');
          const context = await browser.newContext({
            viewport: resume ? { width: 320, height: 678 } : { width: 1280, height: 840 },
            serviceWorkers: 'block', colorScheme: resume ? 'dark' : 'light',
          });
          try {
            const activity = await installReview(context, edge, reader, review);
            const page = await context.newPage();
            page.setDefaultTimeout(12_000);
            const button = name => page.getByRole('button', { name, exact: true });
            const field = page.getByRole('textbox', { name: 'Type DELETE to confirm', exact: true });
            const entry = origin + '/security/delete-account' + (resume ? '?resume=1' : '');
            await page.goto(entry, { waitUntil: 'domcontentloaded' });
            await field.fill('DELETE');
            const action = resume ? 'Resume deletion' : 'Delete permanently';
            const confirm = button(action);
            assert.equal(await confirm.isEnabled(), true);
            const opener = button('What records can remain?');
            await opener.press('Enter');
            await page.waitForURL(origin + '/privacy?topic=retention');
            const question = button('How long does Mintea keep my records?');
            await question.and(page.locator(':focus')).waitFor();
            assert.equal(await question.getAttribute('aria-expanded'), 'true');
            const box = await question.boundingBox();
            assert.ok(box && box.y >= -1 && box.y + box.height <= page.viewportSize().height + 1);
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
            await button('Close privacy policy').press('Enter');
            await page.waitForURL(entry);
            await opener.and(page.locator(':focus')).waitFor();
            assert.equal(await field.inputValue(), '');
            assert.equal(await confirm.isDisabled(), true);
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
            // A narrow display with large text must still show all six
            // characters of the decision and wrap the action between words.
            await page.setViewportSize({ width: 320, height: 678 });
            await page.addStyleTag({ content: 'html { font-size: 200% !important }' });
            await page.evaluate(() => document.fonts.ready);
            await field.fill('DELETE');
            assert.equal(await field.evaluate(input =>
              parseFloat(getComputedStyle(input).fontSize) >= 32 &&
              input.scrollWidth <= input.clientWidth + 1 && Math.abs(input.scrollLeft) <= 1), true);
            const split = await page.getByText(action, { exact: true }).evaluate(el => {
              const text = el.firstChild;
              const range = document.createRange();
              return [...text.textContent.matchAll(/\S+/g)].some(word => {
                range.setStart(text, word.index);
                range.setEnd(text, word.index + word[0].length);
                return range.getClientRects().length > 1;
              });
            });
            assert.equal(split, false, action);
            assert.equal(await confirm.isEnabled(), true);
            assert.ok(activity.previews > 0);
            assert.equal(activity.blocked, 0, 'Unexpected submission or outside request');
          } finally {
            await context.close();
          }
        }
      } finally {
        await browser.close();
      }
    }, signal, { serviceAccess: true, edgeAccess: true });
  });
}
