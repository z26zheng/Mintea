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

  for (const view of ['Today', 'Bills', 'Budget']) {
    await button(view).click();
    for (const [width, height] of [[320, 568], [390, 844], [620, 360], [667, 375], [820, 1180], [1024, 768], [1440, 860]]) {
      await page.setViewportSize({ width, height });
      const failures = await phone.evaluate(node => {
        const frame = node.querySelector('.mt-phone-glass');
        const controls = Array.from(frame.querySelectorAll('button'));
        // Measure before the decorative rotation. The glass is the clipping box.
        const clipped = controls.filter(control => {
          const { offsetLeft: x, offsetTop: y, offsetWidth: w, offsetHeight: h } = control;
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
  await page.getByRole('button', { name: 'Add to Groceries' }).click();
  assert.match(await phone.innerText(), /\$781\.90[\s\S]+\$2,763\.10 of \$3,545\.00 spent/);
  await button('Hide phone amounts').click();
  for (const view of ['Budget', 'Today', 'Bills']) {
    await button(view).click();
    assert.doesNotMatch(await phone.textContent(), /\$/);
    assert.equal(await phone.locator('.mt-phone-budget, .mt-phone-chart').count(), 0);
  }
  await button('Show phone amounts').click();
  assert.match(await phone.innerText(), /\$1,935\.98/);
  assert.deepEqual(blocked, []);
});
