import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { featureCount, featureGuide, featureTopics } from '../apps/mintea/components/landing/featureGuide.ts';
import { canonicalMinteaOrigin } from '../apps/mintea/lib/siteUrl.js';
import { directory, serveWebFile, verifyBrowserExport } from './support/isolatedWebExport.mjs';

async function checkJournal(page, guide) {
  await page.setViewportSize({ width: 1280, height: 890 });
  const journal = guide.locator('.mt-journal');
  await journal.waitFor();
  const read = async (fraction, cover, leaf, pocket = false) => {
    await (pocket ? journal : guide).evaluate((node, { fraction, pocket }) => {
      const pane = node.closest('.mintea-landing');
      const bounds = node.getBoundingClientRect();
      const offset = bounds.top - pane.getBoundingClientRect().top;
      // Desktop tracks the whole list. On phones the little book itself
      // travels from the bottom of the viewport to the top.
      const distance = pocket ? (bounds.height + pane.clientHeight) * fraction - pane.clientHeight
        : (bounds.height - pane.clientHeight) * fraction;
      pane.scrollBy({ top: offset + distance, behavior: 'instant' });
    }, { fraction, pocket });
    await journal.locator('.mt-journal-' + cover).waitFor();
    await journal.locator('.mt-journal-' + leaf).waitFor();
    // On WebKit the inside pocket used to cover the monogram, and the
    // page of transactions could end up underneath the open cover.
    assert.deepEqual(await journal.locator('.mt-journal-cover > :visible, .mt-journal-leaf > :visible')
      .evaluateAll(nodes => nodes.map(node => node.className)), ['mt-journal-' + leaf, 'mt-journal-' + cover]);
    if (leaf === 'verso') {
      assert.ok(await journal.evaluate(node => {
        const layer = name => Number(getComputedStyle(node.querySelector('.mt-journal-' + name)).zIndex);
        return layer('leaf') > layer('cover');
      }));
    }
  };
  await read(.94, 'leather', 'paper');
  const scrollMotion = await page.evaluate(() => CSS.supports('animation-timeline: view()'));
  if (scrollMotion) {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await read(.94, 'lining', 'verso');
    await read(.47, 'lining', 'paper');
    await read(0, 'leather', 'paper');
    await page.emulateMedia({ reducedMotion: 'reduce' });
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await read(.82, 'leather', 'paper', true);
  if (scrollMotion) {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await read(.12, 'leather', 'paper', true);
    await read(.49, 'lining', 'paper', true);
    await read(.82, 'lining', 'verso', true);
  }
  await guide.evaluate(node => node.scrollIntoView({ block: 'start', behavior: 'instant' }));
  assert.ok(await journal.evaluate(node => {
    const section = node.closest('#feature-index');
    const title = section.querySelector('h2').getBoundingClientRect();
    const copy = section.querySelector('p').getBoundingClientRect();
    const cover = node.querySelector('.mt-journal-cover').getBoundingClientRect();
    return cover.left > title.right && cover.bottom < copy.top && cover.right < innerWidth;
  }), 'the notebook clears both the title and the instructions');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await journal.locator('.mt-journal-leather').waitFor();
}

test('the tour keeps a single example active and lets readers find a tool, return and pause motion', {
  skip: !directory || process.env.MINTEA_EMAIL_WEBKIT_QA !== '1',
  timeout: 90_000,
}, async t => {
  verifyBrowserExport();
  const { webkit } = createRequire(import.meta.url)(process.env.MINTEA_PRIVACY_PLAYWRIGHT_CORE || 'playwright-core');
  const browser = await webkit.launch({
    headless: true, executablePath: process.env.MINTEA_EMAIL_WEBKIT, proxy: { server: 'http://127.0.0.1:9' },
  });
  t.after(() => browser.close());
  const context = await browser.newContext({ reducedMotion: 'reduce', serviceWorkers: 'block' });
  const issues = [];
  await context.route('**/*', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === canonicalMinteaOrigin && request.method() === 'GET') return serveWebFile(route, url);
    issues.push(request.method());
    return route.abort();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  page.on('pageerror', error => issues.push(error.name));
  await page.goto(canonicalMinteaOrigin + '/#features');
  const tour = page.locator('#features');
  const card = tour.locator('#feature-example');
  const guide = page.locator('#feature-index');
  const button = (root, name) => root.getByRole('button', { name, exact: true });
  const choose = name => button(tour, name).click();
  const openExample = async (shortcut, expectedQuestion) => {
    // A check after the click misses a stale label at the instant of focus.
    const names = await tour.evaluateHandle(region => {
      const captured = [];
      region.addEventListener('focus', () => {
        const label = document.getElementById(region.getAttribute('aria-labelledby'));
        captured.push(label?.getAttribute('aria-label'));
      }, { once: true });
      return captured;
    });
    try {
      await shortcut.press('Enter');
      await page.waitForFunction(() => document.activeElement?.id === 'features');
      assert.deepEqual(await names.jsonValue(), [expectedQuestion]);
    } finally {
      await names.dispose();
    }
  };
  const selected = async name => {
    assert.equal(await button(tour, name).getAttribute('aria-pressed'), 'true');
    const heading = tour.getByRole('heading');
    assert.equal(await heading.count(), 1);
    const question = (await heading.textContent()).trim().replace(/\s+/g, ' ');
    assert.equal(await heading.getAttribute('aria-label'), question);
    assert.equal(await page.getByRole('region', { name: question, exact: true }).count(), 1);
    assert.equal(await tour.getByRole('link').count(), 1);
    assert.equal(await card.locator('.mt-example-page:visible').count(), 1);
  };
  await tour.waitFor();
  await page.evaluate(() => document.fonts.ready);
  await selected('Budget');
  await button(tour, 'Budget').press('ArrowLeft');
  await selected('Privacy');
  assert.doesNotMatch(await card.ariaSnapshot(), /\$|••/);
  await choose('Reveal sample balances');
  assert.match(await card.innerText(), /\$76,502\.68/);
  await choose('Hide sample balances');
  assert.doesNotMatch(await card.textContent(), /\$/);
  await button(tour, 'Privacy').press('Home');
  await selected('Budget');
  await choose('Add to Groceries');
  await choose('Next feature');
  await selected('Bills');
  await tour.getByRole('checkbox', { name: /Radio Wave/ }).press('Space');
  await choose('Goals');
  await selected('Goals');
  await choose('$800');
  assert.match(await card.innerText(), /2 months/);

  for (const [scene, option, result] of [
    ['Accounts', 'Debts', /\$10,074\.53/],
    ['Activity', 'Refunds', /\$26\.00/],
    ['Reports', 'Spent', /\$2,763\.10/],
    ['Investing', '1 year', /in 1 year/],
    ['Credit', 'April', /713/],
  ]) {
    await choose(scene);
    await selected(scene);
    await choose(option);
    assert.match(await card.innerText(), result);
    if (scene === 'Reports') {
      const { searchParams } = new URL(await tour.getByRole('link').getAttribute('href'), canonicalMinteaOrigin);
      assert.deepEqual(['section', 'basket', 'paid', 'monthly'].map(key => searchParams.get(key)),
        ['report', '1', 'music', '80000']);
    }
  }
  await choose('Previous feature');
  await selected('Investing');
  await choose('All ' + featureCount + ' features');
  assert.ok(await guide.evaluate(node => node === document.activeElement));
  assert.equal(await guide.locator('dt').count(), 0);
  assert.equal(await guide.locator('a[data-landing-tool]').count(), 0);
  await button(guide, 'Expand all').click();
  assert.equal(await guide.locator('dt:visible').count(), featureCount);
  assert.equal(await guide.locator('dt').getByRole('link').count(), Object.keys(featureTopics).length);
  const support = guide.getByRole('link', { name: 'Open Mintea support', exact: true });
  assert.equal(await support.getAttribute('href'), '/help');
  const search = guide.getByRole('searchbox', { name: 'Search all features' });
  const inView = locator => locator.evaluate(node => {
    const bounds = node.getBoundingClientRect();
    const pane = node.closest('.mintea-landing').getBoundingClientRect();
    const middle = document.elementFromPoint(bounds.left + bounds.width / 2, bounds.top + bounds.height / 2);
    return bounds.top >= pane.top && bounds.bottom <= pane.bottom && node.contains(middle);
  });
  // Back can restore the fragment scroll in the two frames after focus.
  // Check the final position and focus together, including on a quick Back.
  const checkReturn = async (link, label) => {
    await page.evaluate(() => new Promise(resolve =>
      requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))));
    assert.ok(await link.evaluate(node => node === document.activeElement), label);
    assert.ok(await inView(link), label);
  };
  const lastCategory = async () => {
    await guide.getByRole('heading').last().evaluate(node => node.scrollIntoView({ block: 'start' }));
    assert.equal(await inView(guide.locator('.mt-index-group h3').first()), false);
    assert.ok(await inView(search));
  };
  await lastCategory();
  await search.fill('How do I close my account?');
  assert.ok(await inView(guide.getByRole('link', { name: 'Account deletion guide' })));
  assert.ok(await inView(search));
  assert.ok(await search.evaluate(node => node === document.activeElement));
  await search.press('Escape');
  await lastCategory();
  await button(guide, 'Collapse all').click();
  assert.ok(await inView(button(guide, 'Budgeting')));
  assert.ok(await inView(button(guide, 'Expand all')));
  assert.equal(await guide.locator('dt').count(), 0);
  assert.equal(await guide.locator('.mt-index-summary:visible').count(), 0);
  for (const { key, name, tools } of featureGuide) {
    const header = button(guide, name);
    const names = header.locator('.mt-index-names');
    const target = guide.locator('#tools-' + key);
    assert.equal(await header.getAttribute('aria-controls'), await target.getAttribute('id'));
    assert.ok(await names.isVisible(), name);
    assert.equal(await names.textContent(), tools.map(([title]) => title).join('\u00a0· '));
    await names.click();
    assert.equal(await header.getAttribute('aria-expanded'), 'true');
    assert.equal(await guide.locator('dt').count(), tools.length);
    assert.deepEqual(await target.locator('dt:visible').allTextContents(), tools.map(([title]) => title));
    await header.press('Space');
    assert.equal(await header.getAttribute('aria-expanded'), 'false');
    assert.equal(await target.locator('a').count(), 0);
  }
  await checkJournal(page, guide);
  const fieldY = (await search.boundingBox()).y;
  await search.fill('budget');
  assert.equal(await guide.locator('.mt-journal').count(), 0);
  assert.ok(Math.abs((await search.boundingBox()).y - fieldY) < 1);
  await search.press('Escape');
  assert.ok(Math.abs((await search.boundingBox()).y - fieldY) < 1);
  assert.equal(await search.getAttribute('enterkeyhint'), 'search');
  assert.equal(await guide.locator('.mt-index-names:visible').count(), 0);
  for (const { name, tools } of featureGuide) {
    const header = button(guide, name);
    const summary = header.locator('.mt-index-summary');
    assert.equal(await header.getAttribute('aria-describedby'), await summary.getAttribute('id'));
    assert.ok((await summary.innerText()).startsWith(tools.length + ' tools'));
    assert.ok(await summary.evaluate(node => {
      const text = node.getBoundingClientRect();
      const hit = node.closest('button').getBoundingClientRect();
      return text.height > 0 && hit.height >= 44 && text.top >= hit.top && text.bottom <= hit.bottom;
    }), name);
  }
  const activity = button(guide, 'Transactions & imports');
  await activity.locator('.mt-index-summary').click();
  assert.equal(await activity.getAttribute('aria-expanded'), 'true');
  assert.equal(await activity.getAttribute('aria-describedby'), null);
  assert.deepEqual(await guide.locator('dt:visible').allTextContents(),
    featureGuide.find(group => group.key === 'activity').tools.map(([title]) => title));
  await activity.press('Space');
  assert.equal(await activity.getAttribute('aria-expanded'), 'false');
  await button(guide, 'Expand all').click();
  await lastCategory();
  await button(guide, 'Back to feature search').click();
  assert.ok(await search.evaluate(node => node === document.activeElement));
  assert.ok(await inView(guide.getByRole('status')));
  assert.ok(await inView(guide.locator('.mt-index-group h3').first()));
  await lastCategory();
  await search.fill('app lock');
  assert.ok(await inView(search));
  assert.ok(await inView(guide.getByRole('status')));
  assert.ok(await inView(guide.getByRole('link', { name: 'Device app lock guide' })));
  // When only the first few lines are behind the field, a check against
  // the top of the window alone misses the obscured results.
  await guide.locator('#feature-groups').evaluate(list => {
    const pane = list.closest('.mintea-landing');
    pane.scrollBy({ top: list.getBoundingClientRect().top - pane.getBoundingClientRect().top - 20, behavior: 'instant' });
  });
  assert.equal(await inView(guide.getByRole('status')), false);
  await search.fill('sign out everywhere');
  assert.ok(await inView(guide.getByRole('status')));
  assert.ok(await inView(guide.getByRole('link', { name: 'Sign out other devices guide' })));
  await search.fill('card statements');
  assert.deepEqual(await guide.locator('dt:visible').allTextContents(), ['Card statements']);
  const instructions = guide.locator('dd:visible');
  assert.ok(await inView(instructions));
  assert.match(await instructions.innerText(), /Statements → Plan a statement/);
  assert.equal(await guide.locator('dt:visible a').count(), 0);
  await search.fill('log in');
  const signInHelp = guide.getByRole('link', { name: 'Sign-in & recovery guide' });
  assert.equal(await signInHelp.getAttribute('href'), '/help?topic=sign-in');
  assert.ok(await inView(signInHelp));
  await search.fill('log out');
  assert.equal(await guide.locator('dt:visible a').getAttribute('href'), '/help?topic=session');
  await search.fill('How do I recover my account?');
  assert.deepEqual(await guide.locator('dt:visible a').evaluateAll(links => links.map(link => link.getAttribute('href'))),
    ['/help?topic=restore', '/help?topic=sign-in']);
  await search.fill('I forgot my login email');
  assert.equal(await guide.getByRole('status').innerText(), 'Help and contact options');
  assert.equal(await guide.getByRole('link', { name: 'Open Mintea support' }).getAttribute('href'), '/help');
  await search.fill('Change my name');
  assert.equal(await guide.locator('dt:visible a').getAttribute('href'), '/privacy?topic=privacy-request');
  assert.match(await instructions.innerText(), /Settings → Profile/);
  await search.fill('Rename my account');
  assert.match(await instructions.innerText(), /edit Name and choose Save/);
  await search.fill('remove account');
  assert.deepEqual(await guide.locator('dt:visible').allTextContents(), ['Account recovery', 'Account deletion']);
  await search.fill('send money');
  assert.match(await instructions.first().innerText(), /cannot send money/);
  assert.ok(await inView(instructions.first()));
  await search.press('Escape');
  for (const [width, height, scale] of [[667, 375, 100], [390, 844, 200]]) {
    await page.setViewportSize({ width, height });
    await page.evaluate(size => document.documentElement.style.setProperty('font-size', size + '%', 'important'), scale);
    assert.equal(await guide.locator('.mt-journal').isVisible(), false);
    await guide.getByRole('heading').last().evaluate(node => node.scrollIntoView({ block: 'start' }));
    assert.equal(await inView(search), false);
  }
  await page.evaluate(() => document.documentElement.style.removeProperty('font-size'));
  await page.setViewportSize({ width: 390, height: 844 });
  await button(guide, 'Collapse all').click();
  await search.evaluate(node => node.scrollIntoView({ block: 'center' }));
  const before = (await search.boundingBox()).y;
  await search.fill('CSV');
  assert.ok(Math.abs((await search.boundingBox()).y - before) < 2);
  await page.setViewportSize({ width: 1280, height: 720 });
  assert.deepEqual(await guide.locator('dt:visible').allTextContents(),
    ['Statement imports', 'Business & rental', 'Position imports', 'Annual sales statement', 'Data exports']);
  const importHelp = guide.getByRole('link', { name: 'Statement imports guide' });
  assert.equal(await importHelp.getAttribute('href'), '/help?topic=import');
  await search.press('Enter');
  assert.ok(await guide.getByRole('group', { name: 'Feature results' }).evaluate(node => node === document.activeElement));
  // With full keyboard access off, macOS WebKit uses Option-Tab to
  // include links. Plain Tab skips the guides and jumps to the FAQ.
  await page.keyboard.press(process.platform === 'darwin' ? 'Alt+Tab' : 'Tab');
  assert.ok(await importHelp.evaluate(node => node === document.activeElement));
  // A negative bottom margin used to paint the keyboard ring through
  // the first line of the guide description.
  assert.ok(await importHelp.evaluate(link => {
    const style = getComputedStyle(link);
    const bounds = link.getBoundingClientRect();
    const description = link.closest('dt').nextElementSibling.getBoundingClientRect();
    const ring = parseFloat(style.outlineOffset) + parseFloat(style.outlineWidth);
    return bounds.height >= 44 && bounds.bottom + Math.max(0, ring) <= description.top;
  }));
  await search.press('Escape');
  assert.equal(await search.inputValue(), '');
  await search.fill('does-not-exist');
  await search.press('Enter');
  assert.ok(await guide.getByRole('group', { name: 'Feature results' }).evaluate(node => node === document.activeElement));
  await guide.getByRole('heading', { name: 'No matching features' }).waitFor();
  assert.ok(await support.isVisible());
  const suggestions = guide.getByRole('group', { name: 'Example searches' });
  const beforeSuggestion = page.url();
  await button(suggestions, 'Statement imports').press('Enter');
  assert.equal(await search.inputValue(), 'Statement imports');
  assert.equal(await suggestions.count(), 0);
  assert.ok(await guide.getByRole('group', { name: 'Feature results' }).evaluate(node => node === document.activeElement));
  assert.equal(await importHelp.getAttribute('href'), '/help?topic=import');
  assert.equal(page.url(), beforeSuggestion);
  await search.fill('I want to switch from Rocket Money');
  assert.match(await guide.locator('dd:visible').innerText(), /transaction CSVs.*one account at a time/);
  await search.fill('Move my data from Mintea to Monarch');
  assert.equal(await guide.getByRole('link', { name: 'Data exports guide' }).getAttribute('href'), '/privacy?topic=export');
  await search.fill('does-not-exist');
  await button(guide, 'Show all features').click();
  assert.ok(await search.evaluate(node => node === document.activeElement));
  await search.fill('credit score');
  assert.match(await guide.innerText(), /does not pull/);
  await openExample(guide.getByRole('button', { name: /See the credit/ }), 'Has my score changed?');
  await selected('Credit');
  assert.ok(await tour.evaluate(node => node === document.activeElement));
  assert.equal(await tour.evaluate(node => node.getAnimations({ subtree: true }).length), 0);
  await choose('Budget');
  const budgetTools = featureGuide.find(group => group.key === 'budget').tools;
  await choose(budgetTools.length + ' related tools for Budgeting');
  const budgeting = button(guide, 'Budgeting');
  assert.equal(await search.inputValue(), '');
  assert.equal(await budgeting.getAttribute('aria-expanded'), 'true');
  assert.ok(await budgeting.evaluate(node => node === document.activeElement));
  assert.deepEqual(await guide.locator('dt:visible').allTextContents(), budgetTools.map(([name]) => name));
  assert.match(await guide.innerText(), /Test a purchase/);
  await openExample(button(guide, 'See the budgeting example'), 'What’s left to spend?');
  assert.match(await card.innerText(), /\$781\.90/);

  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.locator('#features[data-playing]').waitFor();
  assert.ok(await tour.evaluate(node => node.getAnimations({ subtree: true }).some(a =>
    a.effect.getTiming().iterations === Infinity)));
  await choose('Pause feature animation');
  await choose('Budget');
  assert.match(await card.innerText(), /\$781\.90/);
  assert.equal(await tour.evaluate(node => node.getAnimations({ subtree: true }).length), 0);
  await choose('Resume feature animation');
  await page.locator('#features[data-playing]').waitFor();
  await page.locator('#top').evaluate(node => node.scrollIntoView({ behavior: 'instant' }));
  await page.locator('#features[data-playing]').waitFor({ state: 'detached' });

  // Even after the selected chapter links to the same help article, Back
  // from a filtered match should refocus the link inside the directory.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await choose('Credit');
  await choose('All ' + featureCount + ' features');
  await search.fill('score history');
  const scoreHelp = guide.getByRole('link', { name: 'Score history guide' });
  const scoreHref = await scoreHelp.getAttribute('href');
  assert.equal(scoreHref, '/help?topic=credit-score');
  assert.equal(await tour.getByRole('link').getAttribute('href'), scoreHref);
  await scoreHelp.click();
  await page.waitForURL(canonicalMinteaOrigin + scoreHref);
  await page.goBack();
  await scoreHelp.waitFor();
  await guide.locator('a[data-landing-guide="credit"]:focus').waitFor();
  assert.equal(await search.inputValue(), 'score history');
  await selected('Credit');
  await choose('Goals');
  assert.match(await card.innerText(), /2 months/);
  await choose('Budget');
  assert.match(await card.innerText(), /\$781\.90/);
  // A guide can be unrelated to both the example and the open categories.
  // The filter must survive Back, then reveal just those categories on clear.
  await search.press('Escape');
  await button(guide, 'Bills & subscriptions').click();
  const expandedGroups = () => guide.locator('h3 button[aria-expanded=true]').evaluateAll(nodes => nodes.map(node => node.id));
  assert.deepEqual(await expandedGroups(), ['feature-group-budget', 'feature-group-bills']);
  const query = '  Score History  ';
  await search.fill(query);
  await scoreHelp.click();
  await page.waitForURL(canonicalMinteaOrigin + scoreHref);
  assert.equal(page.url(), canonicalMinteaOrigin + '/help?topic=credit-score');
  await page.goBack();
  await guide.locator('a[data-landing-tool="Score history"]:focus').waitFor();
  await selected('Budget');
  assert.equal(await search.inputValue(), query);
  assert.equal(await page.evaluate(value => JSON.stringify(history.state)?.includes(value), query), false);
  await search.press('Escape');
  assert.deepEqual(await expandedGroups(), ['feature-group-budget', 'feature-group-bills']);
  await search.fill(query);
  // A fresh visit starts clean even when the previous page was filtered.
  await page.goto(canonicalMinteaOrigin + '/#feature-index');
  await page.reload();
  await guide.waitFor();
  await page.waitForFunction(() => document.activeElement?.id === 'feature-index');
  assert.equal(await search.inputValue(), '');
  assert.deepEqual(await expandedGroups(), []);
  // The same article covers reminders, duplicate entries and imports.
  // Back must find the exact originating tool, even after filtering.
  await search.fill('import reminders');
  const reminderHelp = guide.getByRole('link', { name: 'Import reminders guide' });
  await reminderHelp.click();
  await page.waitForURL(canonicalMinteaOrigin + '/help?topic=import');
  await page.goBack();
  await reminderHelp.waitFor();
  await guide.locator('a[data-landing-tool="Import reminders"]:focus').waitFor();
  await button(guide, 'See the transactions & imports example').click();
  await selected('Activity');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await choose('Pause feature animation');
  await choose('Investing');
  await tour.getByRole('link').click();
  await page.waitForURL(canonicalMinteaOrigin + '/help?topic=holdings');
  await page.goBack();
  await tour.locator('a[data-landing-story]:focus').waitFor();
  await selected('Investing');
  assert.equal(await search.inputValue(), 'import reminders');
  await search.press('Escape');
  assert.deepEqual(await expandedGroups(), []);
  await button(tour, 'Resume feature animation').waitFor();
  assert.equal(await tour.evaluate(node => node.getAnimations({ subtree: true }).length), 0);
  await page.goto(canonicalMinteaOrigin + '/#feature-index');
  await page.waitForFunction(() => document.activeElement?.id === 'feature-index');
  await search.fill('Do I need a credit card?');
  assert.deepEqual(await guide.locator('dt:visible').allTextContents(), ['Household plan']);
  assert.match(await guide.innerText(), /without a trial or payment card/);
  await search.fill('Cancel my North Trail Fitness subscription');
  const cancellation = guide.getByRole('link', { name: 'Subscription cancellation guide' });
  assert.equal(await cancellation.getAttribute('href'), '/help?topic=subscriptions');
  assert.equal(page.url(), canonicalMinteaOrigin + '/#feature-index');
  for (const query of ['two-factor authentication', 'Set up an authenticator app', 'Turn on 2FA']) {
    await search.fill(query);
    assert.equal(await guide.getByRole('link', { name: 'Sign-in protection guide' }).getAttribute('href'), '/help?topic=authenticator');
  }
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 390, height: 844 });
  for (const request of [
    'How do I log in to another account at my bank?', 'Sign in to my bank with a different account',
    'Sign out of Gmail on all devices', 'Log out of Chase on my old phone',
    'Sign in to Google with a different account', 'Sign in to my Google account with two-factor authentication',
    'Log into Apple with another account', 'Log into my email', 'Sign in to Chrome',
    'Sign out of my Apple ID on my old Mac',
    'Revoke access to Safari on my old phone', 'Remove my account from my bank in Chrome',
    'Revoke access to a Chrome browser on my phone', 'Remove access for my old Firefox browser',
    'Log out of my Windows laptop account', 'Sign in to my Android phone account',
    'Sign out of my iOS device profile in Chrome', 'Sign out of my Chrome profile in this browser',
    'Remove my Mintea account from my Windows profile on my old phone',
    'Log out of my Apple ID on my phone in Safari', 'Sign in to Google in Microsoft Edge on my laptop',
  ]) {
    await search.fill(request);
    assert.equal(await guide.getByRole('link', { name: /Session controls|Sign out other devices|Sign-in/ }).count(), 0, request);
  }
  for (const [query, label, topic] of [
    ['Sign in with the same Apple ID', 'Sign-in & recovery', 'sign-in'],
    ['Sign in with another Apple ID on a Windows laptop', 'Session controls', 'session'],
    ['Sign out on my other PC', 'Sign out other devices', 'other-sessions'],
  ]) {
    await search.fill(query);
    const result = guide.getByRole('link', { name: label + ' guide', exact: true });
    assert.equal(await result.getAttribute('href'), '/help?topic=' + topic, query);
  }
  for (const [query, label, path] of [
    ['app lock', 'Device app lock', '/privacy?topic=screen'],
    ['sign out everywhere', 'Sign out other devices', '/help?topic=other-sessions'],
    ['remote logout', 'Sign out other devices', '/help?topic=other-sessions'],
    ['log out here', 'Session controls', '/help?topic=session'],
    ['log in', 'Sign-in & recovery', '/help?topic=sign-in'],
    ['How do I log in on my phone?', 'Sign-in & recovery', '/help?topic=sign-in'],
    ['How do I log in to my account?', 'Sign-in & recovery', '/help?topic=sign-in'],
    ['Mintea log in', 'Sign-in & recovery', '/help?topic=sign-in'],
    ['Log in as a different user', 'Session controls', '/help?topic=session'],
    ['Sign in with Google', 'Sign-in & recovery', '/help?topic=sign-in'],
    ['Sign in with a different Google account', 'Session controls', '/help?topic=session'],
    ['Use another Apple ID to sign in', 'Session controls', '/help?topic=session'],
    ['Sign in with an email and password', 'Sign-in & recovery', '/help?topic=sign-in'],
    ['Sign-in email', 'Sign-in email', '/help?topic=sign-in-email'],
    ['Log out of all browser tabs here', 'Session controls', '/help?topic=session'],
    ['Log out of all browser tabs on this device', 'Session controls', '/help?topic=session'],
    ['Log out of all browser windows here', 'Session controls', '/help?topic=session'],
    ['Sign out of every browser window on my old phone', 'Sign out other devices', '/help?topic=other-sessions'],
    ['Log out of all browser tabs on my old phone', 'Sign out other devices', '/help?topic=other-sessions'],
    ['Log out on my phone', 'Session controls', '/help?topic=session'],
    ['Log out on my old phone', 'Sign out other devices', '/help?topic=other-sessions'],
    ['Switch users on my phone', 'Session controls', '/help?topic=session'],
    ['manage SimpleFIN access', 'SimpleFIN Bridge', '/help?topic=simplefin'],
  ]) {
    await search.fill(query);
    const link = guide.getByRole('link', { name: label + ' guide', exact: true });
    await link.click();
    await page.waitForURL(canonicalMinteaOrigin + path);
    await page.goBack();
    await page.waitForFunction(title => document.activeElement?.getAttribute('data-landing-tool') === title, label);
    await checkReturn(link, label);
    assert.ok(await link.evaluate(node => {
      const description = node.closest('dt').nextElementSibling;
      const { top, bottom } = description.getBoundingClientRect();
      const twoLines = 2 * parseFloat(getComputedStyle(description).lineHeight);
      const pane = node.closest('.mintea-landing').getBoundingClientRect();
      return Math.min(bottom, top + twoLines) <= pane.bottom;
    }), label + ' description');
    assert.equal(page.url(), canonicalMinteaOrigin + '/#feature-index');
  }
  await search.fill('Access my account');
  assert.deepEqual(await guide.locator('dt:visible').allTextContents(), ['Sign-in & recovery']);
  await search.fill('Check my balance');
  assert.deepEqual(await guide.locator('dt:visible').allTextContents(), ['Balance history']);
  assert.match(await guide.locator('dd:visible').innerText(), /View accounts.*saved balances/);
  for (const query of ['Can I use Mintea in Safari on my iPhone?', 'Is Mintea available in Chrome on Android?']) {
    await search.fill(query);
    assert.equal(await guide.getByRole('status').innerText(), 'Mintea on mobile', query);
  }
  for (const [query, platform, status, description] of [
    ['Is Mintea available in Safari on my desktop?', 'web', 'Mintea on the web', /without installing anything/],
    ['iPhone app', 'mobile', 'Mintea on mobile', /without signing in.*doesn’t offer iOS or Android downloads/],
  ]) {
    await search.fill(query);
    assert.equal(await guide.getByRole('status').innerText(), status);
    const demo = guide.getByRole('link', { name: 'Open the web demo', exact: true });
    assert.equal(await guide.getByRole('link').count(), 1);
    assert.equal(await demo.getAttribute('href'), '/preview');
    assert.equal(await demo.getAttribute('aria-describedby'), 'feature-message');
    assert.match(await guide.locator('#feature-message').innerText(), description);
    await search.press('Enter');
    assert.ok(await demo.evaluate(node => node === document.activeElement));
    await page.keyboard.press('Enter');
    await page.waitForURL(canonicalMinteaOrigin + '/preview');
    await page.goBack();
    await guide.locator('#feature-' + platform + ':focus').waitFor();
    await checkReturn(demo, status);
    assert.equal(await search.inputValue(), query);
    assert.equal(page.url(), canonicalMinteaOrigin + '/#feature-index');
  }
  await search.fill('Where is my data stored?');
  const policy = guide.getByRole('link', { name: 'Read the privacy policy', exact: true });
  assert.equal(await guide.getByRole('status').innerText(), 'Mintea privacy policy');
  assert.equal(await policy.getAttribute('href'), '/privacy');
  await search.press('Enter');
  assert.ok(await policy.evaluate(node => node === document.activeElement));
  await page.keyboard.press('Enter');
  await page.waitForURL(canonicalMinteaOrigin + '/privacy');
  await page.goBack();
  await guide.locator('#feature-policy:focus').waitFor();
  await checkReturn(policy, 'Privacy policy');
  assert.equal(page.url(), canonicalMinteaOrigin + '/#feature-index');
  await page.setViewportSize({ width: 320, height: 568 });
  await page.evaluate(() => document.documentElement.style.setProperty('font-size', '200%', 'important'));
  await search.fill('How do I share a budget?');
  await guide.getByRole('link', { name: 'Family access guide' }).waitFor();
  assert.match(await guide.locator('dd:visible').innerText(), /New sharing is paused/);
  await search.fill('Get in touch with my bank');
  const bank = guide.getByRole('group', { name: 'Contact your bank directly' });
  assert.equal(await bank.getByRole('link').count(), 0);
  await search.press('Enter');
  assert.ok(await bank.evaluate(node => node === document.activeElement));
  assert.match(await bank.locator('#feature-message').innerText(), /official app.*card or statement/);
  await search.fill('My phone was stolen in Chrome');
  assert.deepEqual(await guide.locator('dt:visible').allTextContents(), ['Sign-in protection', 'Sign out other devices']);
  assert.deepEqual(await guide.locator('a[data-landing-tool]').evaluateAll(links => links.map(link => link.getAttribute('href'))),
    ['/help?topic=authenticator', '/help?topic=other-sessions']);
  assert.equal(page.url(), canonicalMinteaOrigin + '/#feature-index');
  await search.fill('Remove my account from my old phone');
  const remoteSession = guide.getByRole('link', { name: 'Sign out other devices guide' });
  assert.equal(await remoteSession.getAttribute('href'), '/help?topic=other-sessions');
  assert.deepEqual(await guide.locator('dt:visible').allTextContents(), ['Sign out other devices']);
  assert.equal(await guide.locator('#feature-support').getAttribute('href'), '/help');
  for (const [query, label, topic] of [
    ['Choose a Google account on my phone', 'Session controls', 'session'],
    ['Previously used Google in Safari', 'Sign-in & recovery', 'sign-in'],
    ['Used Google on the web on my iPhone?', 'Sign-in & recovery', 'sign-in'],
    ['Log out on macOS', 'Session controls', 'session'],
    ['Log out of Mintea in this browser profile', 'Session controls', 'session'],
    ['Log out in my other Chrome profile', 'Sign out other devices', 'other-sessions'],
    ['Remove my Mintea account from this browser profile', 'Session controls', 'session'],
    ['Sign out of Mintea from my other Chrome profile', 'Sign out other devices', 'other-sessions'],
    ['Log out in another Chrome tab', 'Session controls', 'session'],
    ['Log out in another Chrome tab on my old phone', 'Sign out other devices', 'other-sessions'],
    ['Remove my account from a lost phone in this browser profile', 'Sign out other devices', 'other-sessions'],
    ['Reset my password in Safari on my iPhone', 'Sign-in & recovery', 'sign-in'],
    ['Log out in Apple Safari on my old Mac', 'Sign out other devices', 'other-sessions'],
    ['Sign in using Google Chrome with my email', 'Sign-in & recovery', 'sign-in'],
    ['Log out of my Mintea account on my Windows laptop', 'Session controls', 'session'],
    ['Sign in to my Mintea account on my Android phone', 'Sign-in & recovery', 'sign-in'],
    ['Sign out of this PC', 'Session controls', 'session'],
    ['Sign out of my current Mac', 'Session controls', 'session'],
    ['Log out of my other Chrome browser', 'Sign out other devices', 'other-sessions'],
    ['Sign out of all Chrome browsers', 'Sign out other devices', 'other-sessions'],
    ['Remove access on my phone', 'Session controls', 'session'],
    ['Remove my account from this phone in Chrome', 'Session controls', 'session'],
    ['Remove my account from Chrome on this Mac', 'Session controls', 'session'],
    ['Remove my account from my old phone in Chrome', 'Sign out other devices', 'other-sessions'],
    ['Remove my account from Chrome on my old laptop', 'Sign out other devices', 'other-sessions'],
    ['Log out of a device I no longer have', 'Sign out other devices', 'other-sessions'],
    ['Sign out of Mintea from my old mobile', 'Sign out other devices', 'other-sessions'],
    ['Sign out of all browser tabs on my old Android', 'Sign out other devices', 'other-sessions'],
  ]) {
    await search.fill(query);
    assert.deepEqual(await guide.locator('dt:visible').allTextContents(), [label], query);
    assert.equal(await guide.locator('a[data-landing-tool]').getAttribute('href'), '/help?topic=' + topic, query);
    assert.equal(await support.getAttribute('href'), '/help', query);
    if (topic === 'other-sessions') {
      assert.match(await instructions.innerText(), /All other Mintea sessions.*until their current access expires.*stay signed in here/);
    }
  }
  for (const query of ['Reset my password on my phone', 'I forgot my password on my phone']) {
    await search.fill(query);
    const link = guide.getByRole('link', { name: 'Sign-in & recovery guide' });
    assert.equal(await link.getAttribute('href'), '/help?topic=sign-in');
    assert.match(await guide.locator('dd:visible').innerText(), /newest link.*device/);
  }
  for (const query of ['My manual credit card account is missing', 'Show hidden card accounts']) {
    await search.fill(query);
    assert.deepEqual(await guide.locator('dt:visible').allTextContents(), ['Account recovery']);
    assert.equal(await guide.getByRole('link', { name: 'Account recovery guide' }).getAttribute('href'), '/help?topic=restore');
    assert.match(await guide.locator('dd:visible').innerText(), /Hidden.*eligible manual account.*Recently removed.*30 days/);
  }
  await search.fill('My linked credit card account is missing');
  assert.deepEqual(await guide.locator('dt:visible').allTextContents(), ['Bank connections']);
  for (const query of ['I cannot connect my bank', 'I can’t connect my bank on my iPhone', 'Why can’t I link my bank on my phone?',
    'Link my checking account on my Android phone in Google Chrome']) {
    await search.fill(query);
    const link = guide.getByRole('link', { name: 'Bank connections guide' });
    assert.equal(await link.getAttribute('href'), '/help?topic=bank');
    assert.match(await guide.locator('dd:visible').innerText(), /New links and repairs are paused/);
  }
  for (const request of [
    'I can’t sign into my bank account', 'Sign in to my bank with a different account',
    'Log into my bank account using an authenticator', 'Sign out of my credit union on my lost phone',
    'Reset my bank password on my phone', 'I can’t reset my credit union password on my iPhone',
    'Reset my bank password in Safari on my iPhone', 'Sign in to my bank on a Windows PC using Microsoft Edge',
    'I lost my bank card in Chrome', 'Reset my bank password in this browser tab',
    'What if I lose my credit card?', 'I’ve lost my debit card', 'I’m having trouble signing in to my bank',
    'Sign in to my bank with my own email in Chrome', 'Log into my credit union using my email and password',
    'Report a stolen credit card', 'I can’t find my debit card', 'My card went missing',
    'Contact my credit card issuer', 'Call my card company', 'Get in touch with my credit union',
    'Sign in to my credit card', 'Log into my credit card account with my username',
    'Sign in to my bank on my phone with my user ID', 'I forgot my bank username',
    'My bank rejected my username or password', 'My bank won’t let me sign in',
    'Can I send my bank password to Mintea support?', 'Should I email you the verification code from my bank?',
    'Can I send my bank password to Mintea support team?',
    'Should I email your support team the verification code from my bank?',
    'Is it safe to send my bank password to support?', 'Can I send you the code my bank sent me?',
    'Open a checking account', 'Open a savings account', 'Close my savings account', 'Close my checking account',
  ]) {
    await search.fill(request);
    const message = await bank.locator('#feature-message').innerText();
    assert.match(message, /official app for your bank or card issuer/);
    assert.match(message, /Report lost or stolen cards right away/);
    assert.match(message, /can’t open or close bank accounts, replace cards or reset bank passwords/);
    assert.match(message, /Never send passwords or verification codes/);
    assert.equal(await guide.getByRole('link').count(), 0, request);
    assert.equal(await suggestions.count(), 0, request);
  }
  await bank.getByRole('button', { name: 'Show all features' }).click();
  assert.equal(await search.inputValue(), '');
  const reminder = guide.getByRole('group', { name: 'Keep account details private' });
  for (const query of [
    'Should I send my bank password over email?', 'Can I email you the code I received from my bank?',
    'Can I send my Mintea password to your support team?', 'Is it OK to give my PIN to a caller?',
    'Should I upload my full card number?',
    'I accidentally shared my online banking PIN',
    'Can I send my Mintea PIN to support?', 'Can I forward PIN to support?',
    'Can I show my Mintea PIN to support?', 'Can I show my Mintea PIN?', 'Show my password', 'Show my login',
    'Show my sign-in email to support', 'Show my login email and password', 'Show my sign-in email and recovery code',
  ]) {
    await search.fill(query);
    await search.press('Enter');
    assert.ok(await reminder.evaluate(node => node === document.activeElement), query);
    assert.equal(await reminder.getAttribute('aria-describedby'), 'feature-message');
    assert.match(await reminder.locator('#feature-message').innerText(), /Never share passwords, PINs or verification codes/);
    assert.equal(await guide.getByRole('link').count(), 0, query);
    assert.equal(await suggestions.count(), 0, query);
    assert.equal(page.url(), canonicalMinteaOrigin + '/#feature-index');
  }
  await reminder.getByRole('button', { name: 'Show all features' }).click();
  assert.equal(await search.inputValue(), '');
  for (const query of ['Can I send the error code to support?', 'Pin bills']) {
    await search.fill(query);
    assert.ok(await suggestions.isVisible(), query);
    assert.ok(await support.isVisible(), query);
    assert.equal(await reminder.count(), 0, query);
  }
  for (const query of ['How do I enable a PIN on my phone?', 'Show me how to set up a PIN', 'Change my PIN']) {
    await search.fill(query);
    assert.equal(await guide.locator('a[data-landing-tool]').getAttribute('href'), '/privacy?topic=screen', query);
    assert.match(await guide.innerText(), /device’s system settings/);
  }
  for (const query of ['Reset my Mintea password', 'Show me password recovery on my phone']) {
    await search.fill(query);
    assert.equal(await signInHelp.getAttribute('href'), '/help?topic=sign-in', query);
  }
  for (const query of ['Show my sign-in email', 'Show my login email', 'View my sign-in email on my phone']) {
    await search.fill(query);
    assert.equal(await guide.locator('a[data-landing-tool]').getAttribute('href'), '/help?topic=sign-in-email', query);
    assert.match(await guide.innerText(), /Settings → Access → Sign-in email/);
    assert.equal(await reminder.count(), 0);
    assert.equal(page.url(), canonicalMinteaOrigin + '/#feature-index');
  }
  for (const [query, tool] of [
    ['Show my sign-in protection', 'Sign-in protection'], ['Open Statement imports', 'Statement imports'],
    ['Show me how to use Recorded sales', 'Recorded sales'], ['Open Monthly limits', 'Monthly limits'],
  ]) {
    await search.fill(query);
    assert.deepEqual(await guide.locator('dt:visible').allTextContents(), [tool], query);
  }
  await search.fill('contact support');
  assert.equal(await guide.getByRole('status').innerText(), 'Help and contact options');
  for (const [path, query] of [['/#feature-index', 'How do I get in touch?'], ['/', 'support email address']]) {
    if (path === '/') await page.goto(canonicalMinteaOrigin + path);
    await page.evaluate(() => document.documentElement.style.setProperty('font-size', '200%', 'important'));
    await search.fill(query);
    await guide.getByRole('heading', { name: 'How can we help?' }).waitFor();
    assert.equal(await guide.locator('dt:visible').count(), 0);
    await search.press('Enter');
    assert.ok(await support.evaluate(node => node === document.activeElement));
    // Back can restore a saved scroll position even when the reader
    // scrolled down from the home page without following a fragment.
    await guide.evaluate(node => node.scrollIntoView({ block: 'start', behavior: 'instant' }));
    assert.equal(await inView(support), false);
    await page.keyboard.press('Enter');
    await page.waitForURL(canonicalMinteaOrigin + '/help');
    await page.goBack();
    await guide.locator('#feature-support:focus').waitFor();
    await checkReturn(support, 'Mintea support');
    assert.equal(await search.inputValue(), query);
    assert.equal(page.url(), canonicalMinteaOrigin + path);
  }
  assert.deepEqual(issues, []);
});
