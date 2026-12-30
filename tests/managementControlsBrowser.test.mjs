import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { canonicalMinteaOrigin as origin } from '../apps/mintea/lib/siteUrl.js';
import { directory, verifyBrowserExport } from './support/isolatedWebExport.mjs';
import { clock, household, installSignedInWebExport } from './support/signedInWebExport.mjs';

const groups = [
  { name: 'Spending', type: 'expense' },
  { name: 'Home improvements and repairs', type: 'expense' },
  { name: 'Work', type: 'income' },
].map((group, i) => ({
  ...group, id: '77000000-0000-4000-8000-00000000012' + i, household_id: household, display_order: i,
}));
const tag = { id: '77000000-0000-4000-8000-000000000130', household_id: household, name: 'Trip', color: '#CA8A04' };
const otherTags = Array.from({ length: 50 }, (_, i) => ({
  ...tag, id: '77000000-0000-4000-8000-0000000002' + String(i).padStart(2, '0'),
  name: i === 49 ? 'Winter' : 'Label ' + i,
}));

function readLabels({ endpoint, method, url, reply }) {
  // The data layer asks for another page even after a short first page.
  const page = (rows, key = 'id') => {
    const cursor = url.searchParams.get(key);
    return reply(cursor?.startsWith('gt.') ? rows.filter(row => row[key] > cursor.slice(3)) : rows);
  };
  if (method === 'POST' && endpoint === '/rest/v1/rpc/tag_usage_counts') {
    return page([tag, ...otherTags].map(({ id }) => ({
      tag_id: id, transaction_count: id === tag.id ? 2 : 0,
    })), 'tag_id');
  }
  if (method !== 'GET') return;
  if (endpoint === '/rest/v1/category_groups') return page(groups);
  if (endpoint === '/rest/v1/categories') return page([{
    id: '77000000-0000-4000-8000-000000000126', household_id: household,
    name: 'Groceries', icon: '🍏', group_id: groups[0].id, display_order: 1, is_system: false,
  }]);
  if (endpoint === '/rest/v1/tags') return page([tag, ...otherTags]);
  if (endpoint === '/rest/v1/accounts') return reply([]);
}

async function verifyName(page, field, duplicate, available) {
  await field.fill(duplicate);
  await page.getByRole('alert').filter({ hasText: 'already exists' }).waitFor();
  const described = await field.evaluate(input =>
    document.getElementById(input.getAttribute('aria-describedby'))?.textContent);
  assert.ok(described?.includes(duplicate));
  assert.equal(await field.getAttribute('aria-invalid'), 'true');
  await field.fill(available);
  assert.equal(await field.getAttribute('aria-describedby'), null);
  assert.equal(await field.getAttribute('aria-invalid'), null);
}

async function verifyRadios(group, expected) {
  const state = await group.getByRole('radio').evaluateAll(items => items.map(item => {
    const rect = item.getBoundingClientRect();
    return {
      fits: rect.width >= 44 && rect.height >= 44 && rect.left >= -1 && rect.right <= innerWidth + 1 &&
        item.scrollWidth <= item.clientWidth + 1 && item.scrollHeight <= item.clientHeight + 1,
      stop: item.tabIndex === 0, selected: item.getAttribute('aria-checked') === 'true',
      focused: item === document.activeElement, name: item.getAttribute('aria-label'),
    };
  }));
  assert.ok(state.length > 1 && state.every(item => item.fits), JSON.stringify(state));
  assert.equal(state.filter(item => item.stop).length, 1);
  assert.ok(state.some(item => item.stop && item.focused));
  assert.deepEqual(state.filter(item => item.selected).map(item => item.name), expected);
}

for (const [engine, enabled, executablePath] of [
  ['webkit', process.env.MINTEA_EMAIL_WEBKIT_QA === '1', process.env.MINTEA_EMAIL_WEBKIT],
  ['chromium', Boolean(process.env.MINTEA_PRIVACY_CHROMIUM), process.env.MINTEA_PRIVACY_CHROMIUM],
]) {
  test(engine + ' keeps the category destination unselected until chosen and explains conflicting names at 200%', {
    skip: !directory || !enabled, timeout: 70_000,
  }, async t => {
    verifyBrowserExport();
    const playwright = createRequire(import.meta.url)(process.env.MINTEA_PRIVACY_PLAYWRIGHT_CORE || 'playwright-core');
    const browser = await playwright[engine].launch({
      headless: true, executablePath, proxy: { server: 'http://127.0.0.1:9' },
    });
    t.after(() => browser.close());
    const context = await browser.newContext({
      viewport: { width: 320, height: 640 }, serviceWorkers: 'block', timezoneId: 'UTC',
      reducedMotion: 'reduce', colorScheme: engine === 'webkit' ? 'dark' : 'light',
    });
    const api = await installSignedInWebExport(context, readLabels);
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.name));
    page.setDefaultTimeout(10_000);
    await page.clock.setFixedTime(clock);
    const button = name => page.getByRole('button', { name, exact: true });
    const group = name => page.getByRole('radiogroup', { name, exact: true });
    const visit = async path => {
      await page.goto(origin + path, { waitUntil: 'domcontentloaded' });
      await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
    };

    await visit('/categories');
    const categorySearch = page.getByRole('searchbox', { name: 'Search categories and groups' });
    await categorySearch.focus();
    await page.keyboard.type('Groceries');
    assert.equal(await categorySearch.inputValue(), 'Groceries');
    await button('Clear category search').press('Enter');
    assert.ok(await categorySearch.evaluate(input => input === document.activeElement));
    await button('New group').click();
    await verifyName(page, page.getByRole('textbox', { name: 'New group name' }), 'Work', 'Benefits');
    await page.keyboard.press('Tab');
    const types = group('New group reporting type');
    await verifyRadios(types, ['Spending']);
    await page.keyboard.press('ArrowRight');
    await verifyRadios(types, ['Income']);
    await button('Cancel').click();
    await button('Edit group Spending').click();
    await button('Delete Spending').click();
    const move = group('Destination group');
    await move.getByRole('radio').first().focus();
    await verifyRadios(move, []);
    assert.ok(await button('Delete group').isDisabled());
    await page.keyboard.press('Space');
    await verifyRadios(move, ['Home improvements and repairs · Spending']);
    assert.ok(await button('Delete group').isEnabled());
    await page.keyboard.press('Escape');
    await move.waitFor({ state: 'hidden' });

    await visit('/tags');
    await button('Edit Trip').waitFor();
    await verifyName(page, page.getByRole('textbox', { name: 'New tag name' }), 'Trip', 'Tax');
    await page.keyboard.press('Tab');
    await verifyRadios(group('Tag colour'), ['Slate']);
    await page.keyboard.press('End');
    await verifyRadios(group('Tag colour'), ['Amber']);
    const search = page.getByRole('searchbox', { name: 'Search tags' });
    await search.focus();
    await page.keyboard.type('Missing');
    assert.equal(await search.inputValue(), 'Missing');
    await page.getByText('No tags match your search.').waitFor();
    await button('Clear tag search').press('Enter');
    assert.equal(await search.inputValue(), '');
    assert.ok(await search.evaluate(input => input === document.activeElement));
    await button('Edit Trip').click();
    const edit = group('Colour for Trip');
    await edit.getByRole('radio', { name: 'Amber' }).focus();
    await verifyRadios(edit, ['Amber']);
    assert.equal(await group('Tag colour').count(), 1);
    await button('Cancel').click();
    assert.equal(await button('Edit Winter').count(), 0);
    await search.fill('Winter');
    await button('Edit Winter').click();
    const draft = page.getByRole('textbox', { name: 'Rename Winter' });
    await draft.fill('Snow');
    await button('Clear tag search').click();
    assert.equal(await draft.inputValue(), 'Snow');
    assert.equal(await button('Show more tags').count(), 0);
    await button('Cancel').click();
    await button('Show more tags').waitFor();
    assert.deepEqual(errors, []);
    assert.deepEqual(api.rejected, [], 'Only read requests are permitted. No label should change.');
  });
}
