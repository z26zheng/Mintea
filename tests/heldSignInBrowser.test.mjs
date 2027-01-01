import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { canonicalMinteaOrigin, legacyMinteaOrigin } from '../apps/mintea/lib/siteUrl.js';
import { directory, serveWebFile, verifyBrowserExport } from './support/isolatedWebExport.mjs';

const require = createRequire(import.meta.url);

// Navigation only. Prove that a returning user has a keyboard path to
// recovery in the same build that declares email-only access. Never request
// a password reset, send an email, or contact a real provider.
for (const engine of ['chromium', 'webkit']) {
  test(engine + ' preserves the returning Google user’s recovery route on both held sites', {
    skip: !directory || (engine === 'webkit' && process.env.MINTEA_EMAIL_WEBKIT_QA !== '1'),
    timeout: 120_000,
  }, async t => {
    verifyBrowserExport();
    const playwright = require(process.env.MINTEA_PRIVACY_PLAYWRIGHT_CORE || 'playwright-core');
    const browser = await playwright[engine].launch({
      headless: true, proxy: { server: 'http://127.0.0.1:9' },
      ...(engine === 'webkit' ? { executablePath: process.env.MINTEA_EMAIL_WEBKIT } : {
        executablePath: process.env.MINTEA_PRIVACY_CHROMIUM,
        args: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND'],
      }),
    });
    t.after(() => browser.close());
    for (const [origin, viewport] of [
      [canonicalMinteaOrigin, { width: 1280, height: 800 }],
      [legacyMinteaOrigin, { width: 320, height: 640 }],
    ]) {
      const context = await browser.newContext({ viewport, serviceWorkers: 'block' });
      const blocked = [];
      try {
        await context.route('**/*', async route => {
          const request = route.request();
          const url = new URL(request.url());
          if (url.origin !== origin || request.method() !== 'GET') {
            blocked.push(request.method());
            return route.abort();
          }
          return serveWebFile(route, url);
        });
        const page = await context.newPage();
        page.setDefaultTimeout(15_000);
        const button = name => page.getByRole('button', { name, exact: true });
        const heading = name => page.getByRole('heading', { name, exact: true }).waitFor({ state: 'visible' });
        // A return may have already replaced the address with Home. Following
        // another link to that document can skip startup altogether.
        for (const initial of ['/', '/?code=obsolete&provider_token=fixture']) {
          await page.goto(origin + initial, { waitUntil: 'domcontentloaded' });
          await page.waitForURL(origin + '/');
          await page.locator('[data-mintea-sign-in="mintea-email-only-v1"]').waitFor({ state: 'visible' });
          for (const field of ['provider_refresh_token', 'provider_token']) {
            assert.equal(await page.goto(origin + '/#' + field + '=fixture'), null);
            await page.waitForFunction(() => !location.hash);
            assert.equal(page.url(), origin + '/');
          }
          assert.equal(await page.goto(origin + '/#features'), null);
          assert.equal(await page.evaluate(() => location.hash), '#features');
        }
        // Model history entries left behind by an older client. Traversal
        // must replace each entry, even if it has no fragment at all.
        await page.evaluate(() => {
          history.pushState(history.state, '', '/?provider_refresh_token=fixture');
          history.pushState(history.state, '', '/?provider_token=fixture#features');
          history.pushState(history.state, '', '/#pricing');
          history.back();
        });
        await page.waitForURL(origin + '/#features');
        await page.evaluate(() => history.back());
        await page.waitForURL(origin + '/');
        await page.evaluate(() => history.forward());
        await page.waitForURL(origin + '/#features');
        await page.evaluate(() => history.forward());
        await page.waitForURL(origin + '/#pricing');
        await page.goto(origin + '/sign-in', { waitUntil: 'domcontentloaded' });
        await heading('Sign in to Mintea');
        assert.equal(await button('Continue with Google').count(), 0);
        await button('Previously used Google?').press('Enter');
        await heading('Set a Mintea password');
        assert.equal(new URL(page.url()).pathname, '/forgot-password');
        await page.getByText('Your Google password stays the same.', { exact: false }).waitFor({ state: 'visible' });
        await page.getByRole('textbox', { name: 'Email address', exact: true }).waitFor({ state: 'visible' });
        await button('Send reset link').waitFor({ state: 'visible' });
        await button('Back to sign in').press('Enter');
        await heading('Sign in to Mintea');
        await button('Forgot your password?').press('Enter');
        await heading('Reset your password');
        await page.getByText('If you used Apple’s Hide My Email, enter the relay address Apple shared with Mintea.', {
          exact: false,
        }).waitFor({ state: 'visible' });
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
        await button('Send reset link').waitFor({ state: 'visible' });
        assert.deepEqual(blocked, [], 'Recovery navigation must not make any offsite request or submission');
      } finally {
        await context.close();
      }
    }
  });
}
