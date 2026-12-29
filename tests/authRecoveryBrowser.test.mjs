import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { canonicalMinteaOrigin as origin } from '../apps/mintea/lib/siteUrl.js';
import { authOrigin, directory, serveWebFile, verifyBrowserExport } from './support/isolatedWebExport.mjs';

const { MINTEA_EMAIL_WEBKIT_QA, MINTEA_EMAIL_WEBKIT, MINTEA_PRIVACY_CHROMIUM } = process.env;
const first = 'reader@example.test';
const second = 'second@example.test';
const headers = {
  'access-control-allow-origin': origin,
  'access-control-allow-methods': 'OPTIONS, POST',
  'access-control-allow-headers': 'authorization, apikey, content-type, x-client-info, x-supabase-api-version',
};

for (const [engine, enabled, executablePath] of [
  ['webkit', MINTEA_EMAIL_WEBKIT_QA === '1', MINTEA_EMAIL_WEBKIT],
  ['chromium', Boolean(MINTEA_PRIVACY_CHROMIUM), MINTEA_PRIVACY_CHROMIUM],
]) {
  test(engine + ' keeps the original reset after a reload and distinguishes a local wait from a server limit',
    { skip: !directory || !enabled, timeout: 60_000 }, async t => {
      verifyBrowserExport();
      const playwright = createRequire(import.meta.url)(process.env.MINTEA_EMAIL_PLAYWRIGHT_CORE ||
        process.env.MINTEA_PRIVACY_PLAYWRIGHT_CORE || 'playwright-core');
      const browser = await playwright[engine].launch({
        executablePath, headless: true, proxy: { server: 'http://127.0.0.1:9' },
      });
      t.after(() => browser.close());
      t.signal.addEventListener('abort', () => { void browser.close().catch(() => {}); }, { once: true });
      const context = await browser.newContext({
        serviceWorkers: 'block', colorScheme: engine === 'webkit' ? 'dark' : 'light', viewport: { width: 320, height: 640 },
      });
      context.setDefaultTimeout(10_000);
      const requests = [];
      let unexpected = 0;
      // Serve the built client and every Auth reply locally. No network fallback.
      await context.route('**/*', async route => {
        const request = route.request();
        const url = new URL(request.url());
        const method = request.method();
        if (url.origin === origin && method === 'GET') return serveWebFile(route, url);
        if (url.origin === authOrigin && url.pathname === '/auth/v1/recover') {
          if (method === 'OPTIONS') return route.fulfill({ status: 204, headers });
          if (method === 'POST') {
            const body = request.postDataJSON();
            const target = url.searchParams.get('redirect_to') ?? '';
            requests.push({
              email: body.email, pkce: body.code_challenge_method === 's256' && /^[\w-]{43}$/.test(body.code_challenge),
              recovery: target.startsWith(origin + '/reset-password?flow=recovery&attempt=mail.'),
            });
            if (requests.length === 1) return route.fulfill({ headers, json: {} });
            return route.fulfill({ status: 429, headers, json: { code: 'over_email_send_rate_limit', message: 'limited' } });
          }
        }
        unexpected++;
        return route.abort();
      });

      const fields = page => ({
        address: page.getByRole('textbox', { name: 'Email address' }),
        submit: page.getByRole('button', { name: 'Send reset link' }),
        wait: page.getByRole('button', { name: /^Try again in \d+s$/ }),
      });
      const page = await context.newPage();
      // The fixed Preferences task survives a sign-in reload and either
      // route to a reset. It stays local and out of the recovery URL.
      await page.goto(origin + '/notifications?pane=preferences');
      const prompt = page.getByText('Sign in to open Alerts preferences.', { exact: true });
      await prompt.waitFor();
      await page.getByRole('heading', { name: 'Sign in to Mintea', exact: true }).and(page.locator(':focus')).waitFor();
      const setup = engine === 'webkit';
      const helpLabel = setup ? 'Previously used Google?' : 'Forgot your password?';
      // A keyboard user can reach a control before the screen's first
      // animation frame. Reproduce that ordering on reload in both engines.
      await page.addInitScript(label => {
        if (location.pathname !== '/sign-in') return;
        const observer = new MutationObserver(() => {
          const help = Array.from(document.querySelectorAll('[role="button"], button'))
            .find(button => button.textContent === label);
          if (!help) return;
          observer.disconnect();
          help.focus();
        });
        observer.observe(document, { childList: true, subtree: true });
      }, helpLabel);
      await page.reload();
      await prompt.waitFor();
      const entry = new URL(page.url()).searchParams.get('task');
      assert.ok(entry);
      const help = page.getByRole('button', { name: helpLabel, exact: true });
      await help.waitFor();
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      assert.equal(await help.evaluate(button => button === document.activeElement), true,
        'The sign-in heading must not take focus back from the selected recovery action.');
      await page.keyboard.press('Enter');
      await page.getByRole('heading', { name: setup ? 'Set a Mintea password' : 'Reset your password' }).waitFor();
      assert.deepEqual(Object.fromEntries(new URL(page.url()).searchParams),
        { task: entry, ...(setup ? { setup: 'google' } : {}) });
      const form = fields(page);
      await form.address.fill(first);
      await form.address.press('Enter');
      await page.getByRole('heading', { name: 'Check your inbox' }).waitFor();
      await page.getByText('Open the newest link in this browser. If it doesn’t arrive, check spam or use Help for account support.', {
        exact: false,
      }).waitFor();
      assert.equal(await page.getByRole('button', { name: /^Resend in \d+s$/ }).isDisabled(), true);
      assert.deepEqual(requests, [{ email: first, pkce: true, recovery: true }]);
      assert.deepEqual(await page.evaluate(() => ({
        pending: sessionStorage.getItem('mintea.web-sign-in-task') !== null,
        task: JSON.parse(sessionStorage.getItem('mintea.auth-task') || 'null')?.path,
      })), { pending: false, task: { kind: 'alert-preferences' } });

      // A fresh tab and a reload share only the local proof. Both keyboard and
      // button paths must honor the original deadline for the same address.
      const tab = await context.newPage();
      await tab.goto(origin + '/forgot-password');
      await page.reload();
      for (const current of [page, tab]) {
        const here = fields(current);
        await here.address.fill(first.toUpperCase());
        if (current === page) await here.submit.click();
        else await here.address.press('Enter');
        await current.getByText(/A reset link was requested recently/).waitFor();
        assert.equal(await here.wait.isDisabled(), true);
        assert.equal(requests.length, 1);
        assert.equal(await current.getByRole('heading', { name: 'Check your inbox' }).count(), 0);
      }
      await page.bringToFront();
      await form.address.fill(second);
      await form.submit.press('Enter');
      await page.getByText(/Too many attempts to send email/).waitFor();
      await form.address.fill('different@example.test');
      assert.equal(await form.wait.isDisabled(), true, 'Editing an address cannot lift a provider throttle.');
      await form.address.press('Enter');
      assert.equal(await page.getByRole('heading', { name: 'Check your inbox' }).count(), 0);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      assert.deepEqual(requests, [first, second].map(email => ({ email, pkce: true, recovery: true })));
      assert.equal(unexpected, 0);
    });
}
