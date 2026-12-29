import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import test from 'node:test';
import { canonicalMinteaOrigin, legacyMinteaOrigin } from '../apps/mintea/lib/siteUrl.js';
import { authActionUrl, verificationEndpoint } from '../scripts/auth-email-action.mjs';
import { rehearseProviderClient } from '../scripts/test-local-auth-email.mjs';
import { authOrigin, directory, serveWebFile, verifyBrowserExport } from './support/isolatedWebExport.mjs';

const enabled = directory && process.env.MINTEA_LOCAL_AUTH_EMAIL_QA === '1';
const require = createRequire(import.meta.url);

// The browser visits a local export on a simulated host. Route only the
// required Auth requests to the disposable GoTrue gateway. No network fallback.
async function recover(browser, origin, fixture, stage) {
  const { address, localOrigin, requestLocal, followRecovery, readLedger, user, household } = fixture;
  const password = 'Fixture-' + randomUUID();
  const checked = new Set();
  let target, action, signedIn, recovery, changes = 0, requests = 0, exchanges = 0, confirmed = false, unexpected = false;
  const routeBrowser = async route => {
    const request = route.request();
    const url = new URL(request.url());
    const method = request.method();
    if (method === 'GET' && (url.origin === origin || url.href === authActionUrl)) return serveWebFile(route, url);
    if (method === 'GET' && action && url.href === action && !confirmed && !request.headers().referer) {
      confirmed = true;
      return route.fulfill({ contentType: 'text/html', body: '<title>Local confirmation</title>' });
    }
    const headers = {
      'access-control-allow-origin': origin,
      'access-control-allow-headers': request.headers()['access-control-request-headers'] ?? 'authorization, apikey, content-type',
      'access-control-allow-methods': 'GET, OPTIONS, POST, PUT',
      'content-type': 'application/json',
    };
    if (url.origin !== authOrigin) {
      unexpected = true;
      return route.abort();
    }
    if (method === 'OPTIONS') return route.fulfill({ status: 204, headers });
    try {
      const path = url.pathname;
      const authorization = request.headers().authorization;
      // Allow the app's own access, profile and reporting-zone reads. No
      // write, provider call or unrelated widget goes to a backend.
      if (method === 'GET' && ['/rest/v1/household_members', '/rest/v1/profiles', '/rest/v1/households', '/rest/v1/accounts'].includes(path)) {
        const session = signedIn ?? recovery;
        assert.ok(session && authorization === 'Bearer ' + session);
        const allowed = ['authorization', 'accept', 'range', 'range-unit', 'accept-profile', 'prefer'];
        const result = await readLedger(url, Object.fromEntries(
          Object.entries(request.headers()).filter(([name]) => allowed.includes(name))));
        assert.ok(result.ok);
        const data = await result.json();
        const rows = Array.isArray(data) ? data : [data];
        if (path === '/rest/v1/profiles') {
          assert.ok(rows.length === 1 && rows[0].id === user && rows[0].household_id === household);
        } else if (path === '/rest/v1/household_members') {
          assert.ok(rows.length === 1 && rows[0].user_id === user && rows[0].household_id === household && rows[0].role === 'owner');
        } else if (path === '/rest/v1/households') {
          assert.ok(rows.length === 1 && rows[0].timezone && url.searchParams.get('id') === 'eq.' + household);
        } else assert.equal(rows.length, 0);
        const range = result.headers.get('content-range');
        if (range) {
          headers['access-control-expose-headers'] = 'content-range';
          headers['content-range'] = range;
        }
        checked.add(path);
        return await route.fulfill({ headers, status: result.status, json: data });
      }
      if (path.startsWith('/rest/v1/') || path.startsWith('/functions/v1/')) {
        return route.fulfill({ status: 503, headers, json: { message: 'Offline for this rehearsal' } });
      }
      const body = request.postData() ? request.postDataJSON() : undefined;
      if (method === 'POST' && path === '/auth/v1/recover') {
        assert.ok(++requests === 1 && body.email === address && body.code_challenge_method === 's256');
        const redirect = new URL(url.searchParams.get('redirect_to'));
        assert.ok(redirect.origin === origin && redirect.pathname === '/reset-password' &&
          redirect.searchParams.get('flow') === 'recovery' && redirect.searchParams.get('attempt')?.startsWith('mail.'));
        target = redirect.pathname + redirect.search;
        url.searchParams.set('redirect_to', localOrigin + target);
      } else if (method === 'POST' && path === '/auth/v1/token') {
        if (url.searchParams.get('grant_type') === 'pkce') assert.ok(++exchanges === 1 && body.code_verifier);
        else assert.ok(url.searchParams.get('grant_type') === 'password' && body.email === address && body.password === password);
      } else if (method === 'PUT' && path === '/auth/v1/user') {
        assert.ok(++changes === 1 && body.password === password && recovery && authorization === 'Bearer ' + recovery);
      } else {
        assert.ok(method === 'GET' && path === '/auth/v1/user');
      }
      const token = authorization?.startsWith('Bearer ') && authorization !== 'Bearer sb_publishable_privacy_fixture'
        ? authorization.slice(7) : undefined;
      const response = await requestLocal(path.slice('/auth/v1/'.length) + url.search, { method, token, body });
      assert.ok(response.ok);
      const json = await response.json();
      if (path === '/auth/v1/token') {
        assert.ok(json.user?.id === user && json.access_token && json.refresh_token);
        if (url.searchParams.get('grant_type') === 'password') {
          assert.ok(recovery && !signedIn && json.access_token !== recovery);
          signedIn = json.access_token;
        } else recovery = json.access_token;
      }
      return await route.fulfill({ headers, status: response.status, json });
    } catch {
      unexpected = true;
      await route.abort().catch(() => {});
    }
  };

  const onSignIn = async next => {
    const context = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 360, height: 720 } });
    try {
      context.setDefaultTimeout(12_000);
      await context.route('**/*', routeBrowser);
      const page = await context.newPage();
      const button = name => page.getByRole('button', { name, exact: true });
      const heading = name => page.getByRole('heading', { name, exact: true }).waitFor();
      await page.goto(origin + '/sign-in', { waitUntil: 'domcontentloaded' });
      await heading('Sign in to Mintea');
      assert.equal(await button('Continue with Google').count(), 0);
      checked.clear();
      await next(page, button, heading);
      stage('reading the original household on the ' + (signedIn ? 'new sign-in' : 'recovery') + ' dashboard');
      await page.waitForURL(origin + '/dashboard');
      await heading('Overview');
      await page.getByTestId('overview-account-setup').waitFor();
      assert.equal(checked.size, 4);
    } finally {
      await context.close();
    }
  };
  stage('provider recovery entry');
  await onSignIn(async (page, button, heading) => {
    await button('Previously used Google?').press('Enter');
    await heading('Set a Mintea password');
    stage('requesting the recovery link');
    await page.getByRole('textbox', { name: 'Email address' }).fill(address);
    await button('Send reset link').press('Enter');
    await heading('Check your inbox');
    stage('confirming the protected link in the requesting browser');
    // The exported confirmation page expects the official verification URL.
    // Give it a dummy value only. Intercept its exact request, then redeem
    // the corresponding captured message solely through the loopback fixture.
    assert.ok(target);
    action = verificationEndpoint + '?' + new URLSearchParams({
      token: 'pkce_' + 'a'.repeat(56), type: 'recovery', redirect_to: origin + target,
    });
    await page.goto(authActionUrl + '#' + encodeURIComponent(action));
    await heading('Choose a Mintea password');
    assert.ok(page.url() === authActionUrl && !confirmed);
    await Promise.all([page.waitForURL(action), button('Continue to Mintea').press('Enter')]);
    assert.ok(confirmed && exchanges === 0);
    stage('redeeming the captured link in the requesting browser');
    const landing = await followRecovery();
    assert.ok(landing.origin === localOrigin && landing.searchParams.get('flow') === 'recovery' &&
      landing.searchParams.get('attempt') === new URL(target, origin).searchParams.get('attempt'));
    await page.goto(origin + landing.pathname + landing.search, { waitUntil: 'domcontentloaded' });
    await heading('Choose a new password');
    stage('saving the first password');
    await page.getByLabel('New password', { exact: true }).fill(password);
    await page.getByLabel('Confirm new password', { exact: true }).fill(password);
    const saved = page.waitForResponse(response => response.request().method() === 'PUT' &&
      response.url().startsWith(authOrigin + '/auth/v1/user') && response.ok());
    await Promise.all([saved, button('Save password').press('Enter')]);
  });
  stage('returning from a clean browser with the new password');
  await onSignIn(async (page, button) => {
    await page.getByRole('textbox', { name: 'Email address' }).fill(address);
    await page.getByLabel('Password', { exact: true }).fill(password);
    await button('Sign in').press('Enter');
  });
  assert.ok(!unexpected && signedIn && changes === 1 && requests === 1 && exchanges === 1);
  stage('matching the original provider identity, household and two captured messages');
  return signedIn;
}

for (const engine of ['chromium', 'webkit']) {
  test(engine + ' restores an existing provider-only user through the email-only web client on both sites', {
    skip: !enabled || (engine === 'webkit' && process.env.MINTEA_EMAIL_WEBKIT_QA !== '1'), timeout: 300_000,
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
    for (const origin of [canonicalMinteaOrigin, legacyMinteaOrigin]) {
      let step = 'creating the disposable provider identity';
      try {
        const messages = await rehearseProviderClient(t.signal, fixture =>
          recover(browser, origin, fixture, name => { step = name; }));
        assert.equal(messages, 2);
      } catch {
        // Browser errors can include a credential or action URL.
        throw new Error('Provider-only rehearsal failed on ' + origin + ' while ' + step + '.');
      }
    }
  });
}
