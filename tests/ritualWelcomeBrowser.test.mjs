import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { canonicalMinteaOrigin } from '../apps/mintea/lib/siteUrl.js';
import { directory, serveWebFile, verifyBrowserExport } from './support/isolatedWebExport.mjs';

// Use the same revision-stamped, fictional export as the returning-user checks.
// A CSS minimum on a button alone can't catch clipping by a smaller parent.
test('WebKit keeps all phone controls in the frame and hides spending after edits', {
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
  const blocked = [];
  await context.route('**/*', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === canonicalMinteaOrigin && request.method() === 'GET') return serveWebFile(route, url);
    blocked.push(request.method());
    return route.abort();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  await page.goto(canonicalMinteaOrigin + '/');
  const phone = page.getByRole('group', { name: 'Interactive phone preview with fictional data' });
  const button = name => phone.getByRole('button', { name, exact: true });
  await button('Today').waitFor();
  await page.evaluate(() => document.fonts.ready);
  assert.equal(await phone.evaluate(node => node.getAnimations({ subtree: true }).length), 0);
  assert.equal(await page.getByRole('button', { name: 'Pause morning animation' }).count(), 0);

  await button('Today').focus();
  for (const [key, expected] of [
    ['ArrowLeft', 'Bills'], ['ArrowRight', 'Today'], ['ArrowRight', 'Budget'], ['ArrowLeft', 'Today'],
  ]) {
    await page.keyboard.press(key);
    await phone.getByRole('group', { name: expected + ' preview' }).waitFor();
    assert.equal(await button(expected).evaluate(el => document.activeElement === el), true);
    assert.equal(await button(expected).getAttribute('aria-pressed'), 'true');
    assert.equal(await phone.locator('.mt-phone-tabs').getAttribute('data-view'), expected);
    assert.equal(await phone.evaluate(node => node.getAnimations({ subtree: true }).length), 0);
  }

  for (const view of ['Today', 'Bills', 'Budget']) {
    await button(view).click();
    for (const [width, height] of [[320, 568], [390, 844], [620, 360], [667, 375], [820, 1180], [1024, 768], [1440, 860]]) {
      await page.setViewportSize({ width, height });
      const failures = await phone.evaluate(node => {
        const frame = node.querySelector('.mt-phone-glass');
        const controls = Array.from(frame.querySelectorAll('button'));
        // Measure before the decorative rotation. The glass is the clipping box.
        const clipped = controls.filter(control => {
          const { offsetWidth: w, offsetHeight: h } = control;
          let x = 0, y = 0;
          for (let item = control; item !== frame; item = item.offsetParent) {
            if (!item) return true;
            x += item.offsetLeft;
            y += item.offsetTop;
            if (item !== control) { x += item.clientLeft; y += item.clientTop; }
          }
          return w < 44 || h < 44 || x < 0 || y < 0 || x + w > frame.clientWidth + 1 || y + h > frame.clientHeight + 1;
        });
        return {
          count: controls.length,
          clipped: clipped.map(control => control.getAttribute('aria-label') || control.textContent),
          overflow: frame.scrollWidth > frame.clientWidth + 1 || frame.scrollHeight > frame.clientHeight + 1,
        };
      });
      assert.deepEqual(failures, { count: 4, clipped: [], overflow: false }, [view, width, height].join(' '));
    }
  }
  assert.match(await phone.innerText(), /\$868\.32[\s\S]+\$2,676\.68 of \$3,545\.00 spent/);
  await button('Hide phone amounts').click();
  assert.match(await phone.ariaSnapshot(), /Excludes unassigned spending/);
  assert.doesNotMatch(await phone.ariaSnapshot(), /\$|•••••/);
  await button('Show phone amounts').click();
  await page.getByRole('button', { name: 'Add to Groceries' }).click();
  assert.match(await phone.innerText(), /\$781\.90[\s\S]+\$2,763\.10 of \$3,545\.00 spent/);
  await button('Hide phone amounts').click();
  await phone.getByRole('status').filter({ hasText: 'Phone amounts hidden' }).waitFor({ state: 'attached' });
  for (const view of ['Budget', 'Today', 'Bills']) {
    await button(view).click();
    assert.doesNotMatch(await phone.textContent(), /\$/);
    assert.equal(await phone.locator('.mt-phone-budget, .mt-phone-chart').count(), 0);
    const spoken = await phone.ariaSnapshot();
    assert.doesNotMatch(spoken, /\$|•••••|in 30 days|Excludes/);
    assert.equal(spoken.match(/amounts hidden/gi)?.length, 1);
  }
  await button('Show phone amounts').click();
  assert.match(await phone.innerText(), /\$1,935\.98/);
  // In portrait, keep both entry actions above the phone and its tabs
  // within the first screen.
  await page.goto(canonicalMinteaOrigin + '/#top');
  await button('Bills').waitFor();
  await page.evaluate(() => document.fonts.ready);
  for (const [width, height] of [[768, 1024], [820, 1180], [834, 1090], [834, 1194], [912, 1368], [1024, 1366]]) {
    await page.setViewportSize({ width, height });
    const layout = await phone.evaluate(node => {
      const actions = node.closest('section').querySelector('.mt-actions').getBoundingClientRect();
      const handset = node.getBoundingClientRect();
      const tabs = node.querySelector('.mt-phone-tabs').getBoundingClientRect();
      return { actions: actions.bottom, top: handset.top, tabs: tabs.bottom };
    });
    assert.ok(layout.actions <= height / 2 && layout.actions < layout.top && layout.tabs <= height + 1,
      JSON.stringify({ width, height, layout }));
  }

  // With animations enabled, pausing should keep the sample interactive
  // and stop every continuous motion, including the sunlight pseudo-element.
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const pause = page.getByRole('button', { name: 'Pause morning animation' });
  const resume = page.getByRole('button', { name: 'Resume morning animation' });
  const ambient = () => page.locator('.mt-ritual').evaluate(node => [
    ...Array.from(node.querySelectorAll('.mt-photo path, .mt-morning-rail a svg:first-child'), element => getComputedStyle(element)),
    getComputedStyle(node.querySelector('.mt-desk'), '::after'),
  ].map(style => [style.animationName, style.animationPlayState]));
  await pause.click();
  const paused = await ambient();
  assert.deepEqual(paused.map(([name]) => name).sort(), ['mt-rotate', 'mt-steam', 'mt-steam', 'mt-sunlight']);
  assert.ok(paused.every(([, state]) => state === 'paused'));
  await button('Budget').click();
  assert.equal(await button('Budget').getAttribute('aria-pressed'), 'true');
  assert.deepEqual(await ambient(), paused);
  await resume.click();
  assert.ok((await ambient()).every(([, state]) => state === 'running'));
  await page.emulateMedia({ reducedMotion: 'reduce' });
  assert.ok((await ambient()).every(([name]) => name === 'none'));
  assert.equal(await pause.count(), 0);
  assert.deepEqual(blocked, []);
});
