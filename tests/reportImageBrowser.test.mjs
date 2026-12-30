import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import test from 'node:test';
import { canonicalMinteaOrigin as origin } from '../apps/mintea/lib/siteUrl.js';
import { directory, verifyBrowserExport } from './support/isolatedWebExport.mjs';
import { clock, household, installSignedInWebExport, viewer } from './support/signedInWebExport.mjs';

const account = {
  id: '77000000-0000-4000-8000-000000000004', household_id: household, owner_user_id: viewer,
  name: 'Fictional checking', type: 'depository', currency: 'USD', visibility: 'private', is_manual: true,
};
const scenarios = [
  { width: 320, height: 570, colorScheme: 'dark', cents: [82590, -9442], net: /731\.48/, totals: /731\.48.*825\.90.*94\.42/ },
  { width: 1232, height: 860, colorScheme: 'light', cents: [52490, -13544], net: /389\.46/, totals: /389\.46.*524\.90.*135\.44/ },
];
const privateDetails = /\$|731\.48|825\.90|94\.42|389\.46|524\.90|135\.44|Private purchase|Fictional checking/;
const transactions = cents => cents.map((amount_cents, index) => ({
  id: '77000000-0000-4000-8000-00000000000' + (6 - index), household_id: household, account_id: account.id,
  date: '2028-01-18', description: 'Private purchase ' + index, currency: 'USD', amount_cents,
  category_id: null, is_hidden: false, is_pending: false, has_splits: false, transaction_tags: [],
}));

function reportRead(entries, { endpoint, method, url, reply }) {
  if (method === 'POST') {
    if (endpoint === '/rest/v1/rpc/read_report_currencies') return reply(['USD']);
    if (endpoint === '/rest/v1/rpc/initialize_reporting_timezone') return reply('UTC');
    if (['/rest/v1/rpc/get_visible_bank_connections_with_environment',
      '/rest/v1/rpc/current_account_alert_details'].includes(endpoint)) return reply([]);
  }
  if (method !== 'GET') return;
  if (endpoint === '/rest/v1/accounts') return reply([account]);
  if (endpoint === '/rest/v1/transactions') {
    // Only the first page of this month has any activity.
    const current = url.searchParams.getAll('date').includes('gte.2028-01-01');
    return reply(current && !url.searchParams.has('or') ? entries : []);
  }
  if (['categories', 'category_groups', 'tags', 'notification_preferences', 'notification_states',
    'notifications'].some(table => endpoint === '/rest/v1/' + table)) return reply([]);
}

async function downloadMaskedReport(browser, { width, height, colorScheme, cents, net, totals }) {
  const context = await browser.newContext({
    viewport: { width, height }, serviceWorkers: 'block', timezoneId: 'UTC', reducedMotion: 'reduce', colorScheme,
  });
  try {
    const entries = transactions(cents);
    const api = await installSignedInWebExport(context, request => reportRead(entries, request));
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.name));
    page.setDefaultTimeout(10_000);
    await page.clock.setFixedTime(clock);
    await page.goto(origin + '/reports', { waitUntil: 'domcontentloaded' });
    if (width === 320) await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
    const amount = page.getByRole('button', { name: /^Net cash flow / });
    await amount.waitFor();
    assert.match(await amount.getAttribute('aria-label'), net);
    const tools = page.getByRole('button', { name: 'Report tools', exact: true });
    if (await tools.count()) await tools.click();
    const open = page.getByRole('button', { name: /^Share (report )?image$/ });
    const dialog = page.getByRole('dialog', { name: 'Share report image' });
    const toggle = dialog.getByRole('switch', { name: 'Include exact amounts' });
    const image = dialog.getByRole('img');
    const download = dialog.getByRole('button', { name: 'Download PNG' });
    const root = page.locator('#root');
    let png;
    for (const showTotals of [true, false]) {
      const opener = await open.elementHandle();
      await open.press('Enter');
      await image.waitFor();
      assert.match(await image.getAttribute('aria-label'), /Amounts hidden/);
      assert.doesNotMatch(await image.textContent(), privateDetails);
      assert.equal(await toggle.isChecked(), false);
      assert.equal(await root.evaluate(node => node.inert), true);
      assert.equal(await root.getAttribute('aria-hidden'), 'true');
      assert.equal(await amount.count(), 0);
      assert.doesNotMatch(await page.locator('body').ariaSnapshot(), privateDetails);
      // A focus trap alone doesn't prevent programmatic focus or virtual
      // cursor navigation to the financial data behind the preview.
      assert.equal(await opener.evaluate(node => { node.focus(); return node === document.activeElement; }), false);
      await toggle.focus();
      await page.keyboard.press('Tab');
      assert.equal(await download.evaluate(node => node === document.activeElement), true);
      if (showTotals) {
        await toggle.click();
        assert.match(await image.getAttribute('aria-label'), totals);
        await page.keyboard.press('Escape');
      } else {
        const [file] = await Promise.all([page.waitForEvent('download'), download.press('Enter')]);
        try {
          assert.equal(file.suggestedFilename(), 'mintea-report.png');
          png = await readFile(await file.path());
          assert.equal(png.subarray(1, 4).toString(), 'PNG');
          assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1680, 1200]);
        } finally {
          await file.delete();
        }
        await dialog.getByRole('button', { name: 'Close', exact: true }).click();
      }
      await dialog.waitFor({ state: 'hidden' });
      await amount.waitFor();
      await page.waitForFunction(button => document.activeElement === button, opener);
      assert.equal(await root.evaluate(node => node.inert), false);
      assert.equal(await root.getAttribute('aria-hidden'), null);
      await opener.dispose();
    }
    assert.deepEqual(errors, []);
    assert.deepEqual(api.rejected, []);
    return png;
  } finally {
    await context.close();
  }
}

for (const [engine, enabled, executablePath] of [
  ['webkit', process.env.MINTEA_EMAIL_WEBKIT_QA === '1', process.env.MINTEA_EMAIL_WEBKIT],
  ['chromium', Boolean(process.env.MINTEA_PRIVACY_CHROMIUM), process.env.MINTEA_PRIVACY_CHROMIUM],
]) {
  test(engine + ' isolates report totals, restores focus and downloads the same masked PNG for different amounts', {
    skip: !directory || !enabled, timeout: 90_000,
  }, async t => {
    verifyBrowserExport();
    const playwright = createRequire(import.meta.url)(process.env.MINTEA_PRIVACY_PLAYWRIGHT_CORE || 'playwright-core');
    const browser = await playwright[engine].launch({
      headless: true, executablePath, proxy: { server: 'http://127.0.0.1:9' },
    });
    t.after(() => browser.close());
    // Same dates, currency, activity and direction, but every amount differs.
    // Compare actual files within one engine. Never dump their bytes into CI.
    const small = await downloadMaskedReport(browser, scenarios[0]);
    const large = await downloadMaskedReport(browser, scenarios[1]);
    assert.ok(small.equals(large), 'A hidden total or device appearance changed the shared file');
  });
}
