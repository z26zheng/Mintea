import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { canonicalMinteaOrigin, legacyMinteaOrigin } from '../apps/mintea/lib/siteUrl.js';
import { authOrigin, directory, mailbox, publisher, serveWebFile, verifyBrowserExport } from './support/isolatedWebExport.mjs';

const require = createRequire(import.meta.url);
const signupPath = '/sign-in?mode=sign-up';
const reviewPath = '/security/delete-account';
const registrationPath = '/rest/v1/rpc/mintea_signup_open';
const resources = {
  '/privacy': {
    title: 'Privacy policy',
    homeLink: 'Privacy policy',
    sections: [
      ['How will I know if this policy changes?', 'Before a material change to how Mintea collects, uses or shares personal information takes effect'],
      ['Where does Mintea keep my information?', 'Leave those rows out before Preview.', 'Mintea uses Supabase for sign-in and to store your profile',
        'ImprovMX keeps delivery logs for seven days.', 'Messages can stay in mailboxes longer.',
        'When Mintea uses Resend for a support reply', 'any quoted messages and delivery information.',
        'including original statement text', 'Import sends the included rows again with your choices',
        'Check for imported rows sends those details again', 'Skipping a row after preview does not undo sending it for matching.',
        'Skip rows with possible card numbers', 'Older versions may send the text before the server refuses a new entry.',
        'use a narrower export or remove the entry from a copy of your CSV.'],
      ['Can service providers handle my information outside Canada?', 'courts or government agencies',
        'Use Privacy policy → Privacy contact to email the Privacy and Security Lead', 'You don’t need an account or any financial details to ask.'],
      ['What does Mintea use site storage and service data for?', 'Clearing Mintea’s site data in your browser can remove your saved sign-in and preferences there.',
        'Supabase checks the previous label', 'When you search by amount, it uses your filters', 'Service logs can include the URL used for a request.',
        'Earlier versions could put a tag name, group name or amount in that URL.'],
      ['How does Mintea use Plaid and bank data?', 'Enter any bank username, password or verification code only in the Plaid or bank sign-in flow.',
        'Plaid can send spending categories along with transaction descriptions.',
        'Mintea keeps an access token on its server to sync the connection.'],
      ['How do I correct data, withdraw permission or make a privacy request?', 'You can ask about a Family invitation even if you never joined Mintea.'],
      ['How long does Mintea keep my records?', 'The 30-day window for eligible manual accounts only limits how long you can restore them.',
        'The fingerprint also covers rows you skipped after preview.'],
    ],
    contact: 'Privacy contact',
  },
  '/terms': {
    title: 'Mintea Connect terms',
    homeLink: 'Connect terms',
    body: 'Proposed U.S. pricing per household',
    contact: 'Connect support',
  },
  '/delete-account': {
    title: 'Delete your Mintea account',
    homeLink: 'Delete account',
    body: 'deletion removes your sign-in and household records',
    contact: 'Request account deletion by email',
  },
  '/help': {
    title: 'Mintea support',
    homeLink: 'Help',
    sections: [
      ['How do I get back into my account?', 'If you use a Mintea password, choose Forgot your password?',
        'If you used Hide My Email, look for Mintea under Sign in with Apple'],
      ['Where did my manual account go?', 'After 30 days the account leaves Recently removed.'],
      ['How do I bring in a statement?', 'Preview sends the selected account details and currency',
        'hidden, transfer or card payment flags', 'Only transactions you approve are added to Activity.',
        'This check adds no transactions.', 'open Activity instead.',
        'Skip rows with possible card numbers', 'It cannot override the card warning.',
        'Skip flagged rows when offered', 'deselect individual entries before previewing.'],
    ],
    contact: 'Account support',
  },
};
async function withPage(browser, { origin, viewport, javaScriptEnabled, fault, registrationResults = [true] }, exercise) {
  const context = await browser.newContext({ viewport, javaScriptEnabled, serviceWorkers: 'block' });
  const disallowedWrites = [];
  let registrationReads = 0;
  try {
    // Documents run with their real origin names. Every response stays inside
    // the browser fixture, including the signed-out registration availability read.
    await context.route('**/*', async route => {
      const request = route.request();
      const url = new URL(request.url());
      const method = request.method();
      if (url.origin === authOrigin && url.pathname === registrationPath && !url.search && ['OPTIONS', 'POST'].includes(method)) {
        const headers = {
          'access-control-allow-origin': origin,
          'access-control-allow-headers': 'apikey, authorization, content-type',
          'access-control-allow-methods': 'OPTIONS, POST',
        };
        if (method === 'OPTIONS') return route.fulfill({ status: 204, headers });
        if (request.postData() !== '{}') {
          disallowedWrites.push(method);
          return route.abort();
        }
        const result = registrationResults[Math.min(registrationReads++, registrationResults.length - 1)];
        return result === 503 ? route.fulfill({ status: 503, headers }) : route.fulfill({ json: result, headers });
      }
      if (url.origin === authOrigin || (method !== 'GET' && method !== 'HEAD')) {
        disallowedWrites.push(method);
        return route.abort();
      }
      if (url.origin !== origin) return route.abort();
      if (fault && url.pathname === '/privacy') {
        const script = fault === 'redirect' ? 'location.replace("/")' : `
          document.querySelector('#root').append(Object.assign(document.createElement('h1'),
            { textContent: 'Your money, in focus.' }))`;
        return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8',
          body: `<!doctype html><title>Mintea</title><div id="root"></div><script>${script}</script>` });
      }
      return serveWebFile(route, url);
    });
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    await exercise(page, () => registrationReads);
    assert.deepEqual(disallowedWrites, [], 'The public rehearsal attempted a submission.');
  } finally {
    await context.close();
  }
}

async function assertResource(page, origin, path, { javaScriptEnabled, answers = false }) {
  const expected = resources[path];
  const fallback = page.locator(`main[data-mintea-resource="${path.slice(1)}"]`);
  const heading = (javaScriptEnabled ? page.locator('#root') : fallback).getByRole('heading', { level: 1 }).first();
  await heading.waitFor({ state: 'visible' });
  assert.equal(page.url(), origin + path, 'Public route changed address after loading.');
  assert.equal((await heading.innerText()).replace(/\s+/g, ' ').trim(), expected.title,
    'The browser rendered the wrong public page.');
  const scope = javaScriptEnabled ? page.locator('#root main.mintea-detail-scene:not([inert])') : fallback;
  if (expected.body) await scope.getByText(expected.body, { exact: false }).first().waitFor({ state: 'visible' });
  if (answers) {
    for (const [label, ...answers] of expected.sections ?? []) {
      if (javaScriptEnabled) {
        const question = scope.getByRole('button', { name: label, exact: true });
        await question.focus();
        await question.press('Enter');
        assert.equal(await question.getAttribute('aria-expanded'), 'true');
      }
      for (const answer of answers) await scope.getByText(answer, { exact: false }).first().waitFor({ state: 'visible' });
    }
  }
  await scope.getByRole('heading', { name: expected.contact, exact: true }).waitFor({ state: 'visible' });
  await scope.getByText(`Published by ${publisher}`, { exact: true }).waitFor({ state: 'visible' });
  const support = scope.getByRole('link', { name: mailbox, exact: true });
  await support.waitFor({ state: 'visible' });
  assert.equal(await support.getAttribute('href'), `mailto:${mailbox}`);
  await scope.getByText(/Service providers outside Canada.*Privacy and Security Lead.*written policies and practices.*Use a general subject line because email providers can log it/)
    .waitFor({ state: 'visible' });
  await scope.getByText('Keep passwords, verification codes and financial details out of email.', { exact: true })
    .waitFor({ state: 'visible' });
  if (path !== '/terms') {
    await scope.getByText('Never send sign-in or reset links.', { exact: false }).waitFor({ state: 'visible' });
  }
  if (path === '/privacy') {
    await scope.getByText('Policy revision December 30, 2026', { exact: true }).waitFor({ state: 'visible' });
    if (!javaScriptEnabled) assert.equal(await scope.locator('time').getAttribute('datetime'), '2026-12-30');
  }
  if (path === '/delete-account') {
    await scope.getByText('even after the 30-day restore window ends.', { exact: false }).first().waitFor({ state: 'visible' });
    await scope.getByText('If forwarding fails, you can request deletion by email without signing in.', { exact: false })
      .first().waitFor({ state: 'visible' });
    const review = scope.getByRole('link', { name: /open (?:the signed-in )?deletion review/i });
    await review.waitFor({ state: 'visible' });
    assert.equal(await review.getAttribute('href'), reviewPath);
  }
}

async function open(page, target) {
  const response = await page.goto(target, { waitUntil: 'domcontentloaded' });
  assert.equal(response?.status(), 200, 'The local fixture did not serve the requested document.');
}

async function follow(page, link, target) {
  await link.focus();
  await link.press('Enter');
  await page.waitForURL(target);
}

async function assertNoSignupFields(page, heading) {
  const title = page.getByRole('heading', { name: heading, exact: true });
  await title.waitFor({ state: 'visible' });
  const active = page.getByRole('main').filter({ has: title });
  await active.getByRole('button', { name: 'Sign in', exact: true }).waitFor({ state: 'visible' });
  assert.equal(await active.getByRole('textbox', { name: 'Email address', exact: true }).count(), 0);
  assert.equal(await active.locator('input[type="password"]').count(), 0);
  assert.equal(await active.getByRole('button', { name: /continue with google|sign in with apple/i }).count(), 0);
  return active;
}

async function assertSignupHeld(page, heading) {
  const active = await assertNoSignupFields(page, heading);
  assert.equal(await active.getByRole('radio').count(), 0);
  assert.equal(await active.getByRole('checkbox').count(), 0);
  await active.getByRole('link', { name: 'Delete account', exact: true }).waitFor({ state: 'visible' });
}

test('public privacy routes deliver distinct, accessible content in isolated Chromium', {
  skip: !directory, timeout: 240_000,
}, async t => {
  verifyBrowserExport();
  const { chromium } = require(process.env.MINTEA_PRIVACY_PLAYWRIGHT_CORE || 'playwright-core');
  const executablePath = process.env.MINTEA_PRIVACY_CHROMIUM;
  const browser = await chromium.launch({
    headless: true, executablePath,
    args: [
      '--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND',
      '--proxy-server=http://127.0.0.1:9', '--proxy-bypass-list=<-loopback>',
    ],
  });
  t.after(() => browser.close());

  const surfaces = [
    { origin: canonicalMinteaOrigin, viewport: { width: 1280, height: 900 } },
    { origin: legacyMinteaOrigin, viewport: { width: 390, height: 844 } },
  ];
  for (const surface of surfaces) {
    const { origin } = surface;
    await t.test(`${new URL(origin).host} signed out with JavaScript`, async () => {
      const javaScriptEnabled = true;
      await withPage(browser, { ...surface, javaScriptEnabled }, async (page, registrationReads) => {
        for (const [path, expected] of Object.entries(resources)) {
          await open(page, origin + path);
          await assertResource(page, origin, path, { javaScriptEnabled, answers: true });
          await open(page, origin + '/');
          const link = page.getByRole('navigation', { name: 'Footer', exact: true }).getByRole('link', { name: expected.homeLink, exact: true });
          await link.focus();
          await link.press('Enter');
          await page.waitForURL(origin + path);
          await assertResource(page, origin, path, { javaScriptEnabled });
        }
        await open(page, origin + '/');
        await page.locator('#about').getByText(/Service providers outside Canada.*Privacy and Security Lead.*written policies and practices/)
          .waitFor({ state: 'visible' });
        const signup = page.getByRole('link', { name: 'Check signup status', exact: true });
        await signup.waitFor({ state: 'visible' });
        assert.equal(await signup.getAttribute('href'), signupPath);
        assert.equal(registrationReads(), 0);
        assert.equal(await page.locator('#root').getByText(/no credential storage/i).count(), 0);
        await signup.press('Enter');
        await page.waitForURL(origin + signupPath);
        const choice = await assertNoSignupFields(page, 'Check your eligibility');
        await choice.getByText(/Service providers outside Canada.*written policies and practices.*Privacy and Security Lead.*Privacy policy → Privacy contact/)
          .waitFor({ state: 'visible' });
        assert.equal(await choice.getByRole('radio', { checked: true }).count(), 0);
        const adult = choice.getByRole('checkbox', { name: /legal adult where I live/ });
        assert.equal(await adult.isChecked(), false);
        const proceed = choice.getByRole('button', { name: 'Continue with email', exact: true });
        assert.equal(await proceed.isDisabled(), true);
        await choice.getByRole('radio', { name: 'Canada outside Québec' }).click();
        assert.equal(await proceed.isDisabled(), true);
        await adult.click();
        assert.equal(await proceed.isEnabled(), true);
        await choice.getByRole('radio', { name: /Somewhere else/ }).click();
        await choice.getByText(/can’t offer a new account/).waitFor({ state: 'visible' });
        assert.equal(await proceed.count(), 0);
        assert.equal(await adult.count(), 0);
        await assertNoSignupFields(page, 'Check your eligibility');
        await choice.getByRole('radio', { name: /United States/ }).click();
        assert.equal(await adult.isChecked(), false);
        assert.equal(await proceed.isDisabled(), true);
        assert.equal(registrationReads(), 1);
        const policy = page.getByRole('link', { name: 'Privacy policy', exact: true });
        await policy.focus();
        await policy.press('Enter');
        await page.waitForURL(origin + '/privacy');
        await assertResource(page, origin, '/privacy', { javaScriptEnabled });
        await open(page, origin + '/help');
        const help = page.locator('#root main.mintea-detail-scene:not([inert])');
        await help.getByRole('textbox', { name: 'Search help' }).fill('foreign service providers');
        const provider = help.getByRole('button', { name: 'Can service providers handle my information outside Canada?', exact: true });
        await provider.press('Enter');
        await help.getByText('Use Privacy policy → Privacy contact to email the Privacy and Security Lead', { exact: false })
          .waitFor({ state: 'visible' });
        await follow(page, help.getByRole('link', { name: 'Privacy policy', exact: true }), origin + '/privacy');
        await assertResource(page, origin, '/privacy', { javaScriptEnabled });
        await open(page, origin + '/privacy?topic=retention');
        const retention = page.getByRole('button', { name: 'How long does Mintea keep my records?', exact: true });
        await retention.waitFor({ state: 'visible' });
        assert.equal(await retention.getAttribute('aria-expanded'), 'true');
        await page.locator('#root').getByText('The fingerprint also covers rows you skipped after preview.', { exact: false })
          .waitFor({ state: 'visible' });
        assert.equal(registrationReads(), 1);
      });
    });
    await t.test(`${new URL(origin).host} initial signup outage keeps the public deletion route available`, async () => {
      const javaScriptEnabled = true;
      await withPage(browser, { ...surface, javaScriptEnabled, registrationResults: [503] }, async (page, registrationReads) => {
        await open(page, origin + signupPath);
        await assertSignupHeld(page, 'Check signup availability');
        assert.equal(registrationReads(), 1);
        await follow(page, page.getByRole('link', { name: 'Delete account', exact: true }), origin + '/delete-account');
        await assertResource(page, origin, '/delete-account', { javaScriptEnabled });
      });
    });
    await t.test(`${new URL(origin).host} without JavaScript`, async () => {
      const javaScriptEnabled = false;
      await withPage(browser, { ...surface, javaScriptEnabled }, async page => {
        for (const path of Object.keys(resources)) {
          await open(page, origin + path);
          await assertResource(page, origin, path, { javaScriptEnabled, answers: true });
          await open(page, origin + '/');
          const link = page.getByRole('navigation', { name: 'Mintea resources' }).locator(`a[href="${path}"]`);
          await link.focus();
          assert.equal(await page.locator('main.mintea-resource').getByText(/no credential storage/i).count(), 0);
          await link.press('Enter');
          await page.waitForURL(origin + path);
          await assertResource(page, origin, path, { javaScriptEnabled, answers: true });
        }
      });
    });
    await t.test(`${new URL(origin).host} privacy and recovery while signup is on hold`, async () => {
      const javaScriptEnabled = true;
      await withPage(browser, { ...surface, javaScriptEnabled, registrationResults: [false, 503, false] }, async (page, registrationReads) => {
        await open(page, origin + '/');
        await page.getByText('New accounts are paused.', { exact: false }).first().waitFor();
        assert.equal(registrationReads(), 0);
        await follow(page, page.getByRole('link', { name: 'Check signup status', exact: true }), origin + signupPath);
        await assertSignupHeld(page, 'New accounts are paused');
        await page.getByRole('button', { name: 'Check availability', exact: true }).press('Enter');
        await assertSignupHeld(page, 'Check signup availability');
        assert.equal(registrationReads(), 2);

        await follow(page, page.getByRole('link', { name: 'Privacy policy', exact: true }), origin + '/privacy');
        await assertResource(page, origin, '/privacy', { javaScriptEnabled });

        await open(page, origin + signupPath);
        await assertSignupHeld(page, 'New accounts are paused');
        await follow(page, page.getByRole('link', { name: 'Help', exact: true }), origin + '/help');
        await assertResource(page, origin, '/help', { javaScriptEnabled, answers: true });
        await follow(page, page.getByRole('link', { name: 'Delete account', exact: true }), origin + '/delete-account');
        await assertResource(page, origin, '/delete-account', { javaScriptEnabled });

        await page.getByRole('link', { name: 'Open deletion review', exact: true }).press('Enter');
        await page.getByRole('heading', { name: 'Sign in to Mintea', exact: true }).waitFor({ state: 'visible' });
        await page.getByRole('textbox', { name: 'Email address', exact: true }).waitFor({ state: 'visible' });
        assert.equal(await page.getByRole('button', { name: 'Delete permanently', exact: true }).count(), 0);
      });
    });
  }
  for (const fault of ['redirect', 'home-content']) {
    await t.test(`HTTP 200 with JavaScript ${fault} fails the public-page check`, async () => {
      const surface = surfaces[0];
      const target = surface.origin + '/privacy';
      await withPage(browser, { ...surface, javaScriptEnabled: true, fault }, async page => {
        const reply = page.waitForResponse(response => response.url() === target && response.request().isNavigationRequest());
        await page.goto(target, { waitUntil: 'domcontentloaded' }).catch(error => {
          if (fault !== 'redirect' || !error.message.includes('ERR_ABORTED')) throw error;
        });
        assert.equal((await reply).status(), 200);
        if (fault === 'redirect') await page.waitForURL(surface.origin + '/');
        else assert.equal(page.url(), target);
        await assert.rejects(assertResource(page, surface.origin, '/privacy', { javaScriptEnabled: true }),
          fault === 'redirect' ? /changed address/ : /wrong public page/);
      });
    });
  }
});
