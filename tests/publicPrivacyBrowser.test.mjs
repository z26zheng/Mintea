import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { extname, isAbsolute, join } from 'node:path';
import test from 'node:test';
import { checkBuiltWebRevision, checkClientExport } from '../scripts/check-client-export.mjs';
import { canonicalMinteaOrigin, legacyMinteaOrigin } from '../apps/mintea/lib/siteUrl.js';
import vercel from '../vercel.json' with { type: 'json' };

const require = createRequire(import.meta.url);
const directory = process.env.MINTEA_PRIVACY_WEB_DIST;
const revision = process.env.MINTEA_PRIVACY_WEB_REVISION;
const authOrigin = 'https://mintea-privacy-fixture.test';
const publisher = 'Mintea Privacy Fixture';
const mailbox = 'privacy-fixture@example.test';
const signupPath = '/sign-in?mode=sign-up';
const reviewPath = '/security/delete-account';
const registrationPath = '/rest/v1/rpc/mintea_registration_available';
const rewrites = vercel.rewrites.map(({ source, destination }) => [new RegExp(`^(?:${source})$`), destination]);
const resources = {
  '/privacy': {
    title: 'Privacy policy',
    homeLink: 'Privacy policy',
    sections: [
      ['Where does Mintea keep my information?', 'Mintea uses Supabase for sign-in and to store your profile'],
      ['How does Mintea use Plaid and bank data?', 'Mintea keeps an access token on its server to sync the connection.'],
    ],
    contact: 'Privacy contact',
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
    sections: [['How do I get back into my account?', 'If you use a Mintea password, choose Forgot your password?']],
    contact: 'Account support',
  },
};
const mime = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json',
  '.ico': 'image/x-icon', '.png': 'image/png', '.webp': 'image/webp', '.svg': 'image/svg+xml',
  '.ttf': 'font/ttf', '.woff': 'font/woff', '.woff2': 'font/woff2', '.glb': 'model/gltf-binary',
};

function webFile(pathname) {
  const rewritten = rewrites.find(([match]) => match.test(pathname))?.[1] ?? pathname;
  const parts = decodeURIComponent(rewritten).split('/').slice(1);
  if (!parts.length || parts.some(part => !/^[a-zA-Z0-9_.@+\[\]-]+$/.test(part) || part === '..' || part === '.')) return null;
  return join(directory, ...parts);
}

async function withPage(browser, { origin, viewport, javaScriptEnabled, fault }, exercise) {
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
      if (url.origin === authOrigin && url.pathname === registrationPath && ['OPTIONS', 'POST'].includes(method)) {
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
        registrationReads += 1;
        return route.fulfill({ json: true, headers });
      }
      if (method !== 'GET' && method !== 'HEAD') {
        disallowedWrites.push(method);
        return route.abort();
      }
      if (url.origin !== origin) return route.abort();
      if (fault && url.pathname === '/privacy') {
        const script = fault === 'redirect' ? 'location.replace("/")' : `
          document.querySelector('#root').append(Object.assign(document.createElement('h1'),
            { textContent: 'Your money, in focus.' }))`;
        return route.fulfill({ status: 200, contentType: mime['.html'],
          body: `<!doctype html><title>Mintea</title><div id="root"></div><script>${script}</script>` });
      }
      const file = webFile(url.pathname);
      if (!file) return route.fulfill({ status: 404 });
      try {
        const body = await readFile(file);
        return route.fulfill({ status: 200, contentType: mime[extname(file)] ?? 'application/octet-stream', body });
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        return route.fulfill({ status: 404 });
      }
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
  const scope = javaScriptEnabled ? page.locator('#root') : page.locator(`main[data-mintea-resource="${path.slice(1)}"]`);
  const heading = scope.getByRole('heading', { level: 1 }).first();
  await heading.waitFor({ state: 'visible' });
  assert.equal(page.url(), origin + path, 'Public route changed address after loading.');
  assert.equal((await heading.innerText()).replace(/\s+/g, ' ').trim(), expected.title,
    'The browser rendered the wrong public page.');
  if (expected.body) await scope.getByText(expected.body, { exact: false }).first().waitFor({ state: 'visible' });
  if (answers) {
    for (const [label, answer] of expected.sections ?? []) {
      if (javaScriptEnabled) {
        const question = scope.getByRole('button', { name: label, exact: true });
        await question.focus();
        await question.press('Enter');
        assert.equal(await question.getAttribute('aria-expanded'), 'true');
      }
      await scope.getByText(answer, { exact: false }).first().waitFor({ state: 'visible' });
    }
  }
  await scope.getByRole('heading', { name: expected.contact, exact: true }).waitFor({ state: 'visible' });
  await scope.getByText(`Published by ${publisher}`, { exact: true }).waitFor({ state: 'visible' });
  const support = scope.getByRole('link', { name: mailbox, exact: true });
  await support.waitFor({ state: 'visible' });
  assert.equal(await support.getAttribute('href'), `mailto:${mailbox}`);
  if (path === '/delete-account') {
    const review = scope.getByRole('link', { name: /open (?:the signed-in )?deletion review/i });
    await review.waitFor({ state: 'visible' });
    assert.equal(await review.getAttribute('href'), reviewPath);
  }
}

async function open(page, target) {
  const response = await page.goto(target, { waitUntil: 'domcontentloaded' });
  assert.equal(response?.status(), 200, 'The local fixture did not serve the requested document.');
}

test('public privacy routes deliver distinct, accessible content in isolated Chromium', {
  skip: !directory, timeout: 240_000,
}, async t => {
  assert.ok(isAbsolute(directory), 'Supply an absolute fixture export directory.');
  const environment = {
    EXPO_PUBLIC_SUPABASE_URL: authOrigin,
    EXPO_PUBLIC_SUPABASE_ANON_KEY: 'sb_publishable_privacy_fixture',
    EXPO_PUBLIC_MINTEA_SITE_URL: canonicalMinteaOrigin,
    EXPO_PUBLIC_MINTEA_PUBLISHER_NAME: publisher,
    EXPO_PUBLIC_MINTEA_SUPPORT_EMAIL: mailbox,
    EXPO_PUBLIC_MINTEA_WEB_GOOGLE_SIGN_IN: 'true',
    VERCEL_GIT_COMMIT_SHA: revision,
  };
  checkClientExport('web', directory, environment, { productionWeb: true });
  checkBuiltWebRevision(directory, environment);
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
        const signup = page.locator(`main a[href="${signupPath}"]`).first();
        await signup.waitFor({ state: 'visible' });
        assert.equal(await page.locator('#root').getByText(/no credential storage/i).count(), 0);
        await signup.press('Enter');
        await page.waitForURL(origin + signupPath);
        await page.getByRole('heading', { name: 'Create your account', exact: true }).waitFor({ state: 'visible' });
        assert.equal(registrationReads(), 1);
        const policy = page.getByRole('link', { name: 'Privacy policy', exact: true });
        await policy.focus();
        await policy.press('Enter');
        await page.waitForURL(origin + '/privacy');
        await assertResource(page, origin, '/privacy', { javaScriptEnabled });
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
