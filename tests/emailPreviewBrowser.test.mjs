import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { renderEmailGallery, sampleEmailMessages } from '../scripts/preview-email.mjs';

const enabled = process.env.MINTEA_EMAIL_WEBKIT_QA === '1';
const exampleCounts = [['held', 1], ['off', 2], ['weekly', 3], ['all', 5]];

// Check the surrounding gallery separately from the sample inboxes. The
// browser's preferred text size must reach the headings and radio labels.
async function checkExpandedGallery(page) {
  await page.locator('details').evaluateAll(items => items.forEach(item => { item.open = true; }));
  assert.equal(await page.locator('article').count(), 19);
  assert.equal(await page.locator('article pre:visible').count(), 8);
  assert.equal(await page.locator('[data-notice]:visible').count(), 52);
  // Bring offscreen samples into the check without changing their sandbox.
  await page.locator('iframe').evaluateAll(items => items.forEach(item => { item.loading = 'eager'; }));
  const frames = page.frames().filter(frame => frame !== page.mainFrame());
  assert.equal(frames.length, 19);
  await Promise.all(frames.map(frame => frame.locator('h1').waitFor({ state: 'attached' })));
  for (const colorScheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme });
    for (const width of [280, 320, 390, 680, 1050]) {
      await page.setViewportSize({ width, height: 820 });
      for (const size of [16, 24, 32]) {
        await page.evaluate(px => { document.documentElement.style.fontSize = px + 'px'; }, size);
        for (const preview of ['desktop', 'phone']) {
          await page.locator('input[name="width"][value="' + preview + '"]').check();
          const clipped = await Promise.all(frames.map(frame => frame.evaluate(() => {
            const root = document.documentElement;
            return root.scrollHeight > innerHeight + 1 || root.scrollWidth > innerWidth + 1
              ? document.querySelector('h1').textContent : null;
          })));
          assert.deepEqual(clipped.filter(Boolean), [], [colorScheme, width, size, preview].join(' '));
        }
        for (const [choice, count] of exampleCounts) {
          await page.locator('input[name="cadence"][value="' + choice + '"]').check();
          const state = await page.evaluate(() => {
            const panels = [...document.querySelectorAll('.week')].filter(node => node.clientWidth);
            const overflow = [...document.querySelectorAll('main *')].find(node => {
              const box = node.getBoundingClientRect();
              return box.width && (box.left < -1 || box.right > innerWidth + 1 ||
                node.scrollWidth > node.clientWidth + 1);
            });
            return {
              textSize: parseFloat(getComputedStyle(document.body).fontSize),
              messages: panels.map(panel => panel.querySelectorAll('.sent').length),
              overflow: overflow?.outerHTML.slice(0, 75) ?? null,
              fits: document.documentElement.scrollWidth <= innerWidth + 1,
            };
          });
          assert.deepEqual(state, { textSize: size, messages: [count], overflow: null, fits: true },
            [colorScheme, width, size, choice].join(' '));
        }
      }
    }
  }
}

// Use actual links in memory to test keyboard order. Never activate a link
// or fetch an asset. No executable, email account or network is needed in CI.
test('all customer email layouts fit narrow inboxes and keep their actions in keyboard order', {
  skip: !enabled, timeout: 120_000,
}, async () => {
  const { webkit } = createRequire(import.meta.url)(process.env.MINTEA_EMAIL_PLAYWRIGHT_CORE || 'playwright-core');
  const browser = await webkit.launch({ headless: true, executablePath: process.env.MINTEA_EMAIL_WEBKIT });
  try {
    const page = await browser.newPage({ offline: true, serviceWorkers: 'block' });
    let requests = 0;
    await page.route('**/*', route => { requests++; return route.abort(); });
    const examples = await sampleEmailMessages();
    assert.equal(examples.length, 19);
    let links = 0, renders = 0;
    for (const [width, enlarge, strip, scheme = 'light'] of [
      [1024, false, false], [390, false, false], [320, false, false], [280, false, false],
      [280, false, true], [280, true, false], [280, true, true],
      [1024, false, false, 'dark'], [390, false, false, 'dark'],
      [280, true, false, 'dark'], [280, true, true, 'dark'],
    ]) {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme: scheme });
      for (const { label, html } of examples) {
        await page.setContent(html);
        const state = await page.evaluate(({ enlarge, strip }) => {
          if (strip) document.querySelectorAll('style').forEach(node => node.remove());
          if (enlarge) {
            // Measure before changing any ancestors, so nested elements
            // that inherit type only double in size once.
            const styles = [...document.querySelectorAll('body *')].map(node => {
              const css = getComputedStyle(node);
              return { node, size: parseFloat(css.fontSize), line: parseFloat(css.lineHeight) };
            });
            for (const { node, size, line } of styles) {
              node.style.fontSize = 2 * size + 'px';
              if (Number.isFinite(line)) node.style.lineHeight = 2 * line + 'px';
            }
          }
          const actions = [...document.querySelectorAll('a[href]')];
          const luminance = value => {
            const [red, green, blue] = value.match(/[\d.]+/g).map(Number).map(n => n / 255)
              .map(channel => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
            return red * 0.2126 + green * 0.7152 + blue * 0.0722;
          };
          const contrast = element => {
            let ancestor = element;
            while (ancestor && getComputedStyle(ancestor).backgroundColor === 'rgba(0, 0, 0, 0)') {
              ancestor = ancestor.parentElement;
            }
            if (!ancestor) return 0;
            const colors = [getComputedStyle(element).color, getComputedStyle(ancestor).backgroundColor].map(luminance);
            return (Math.max(...colors) + 0.05) / (Math.min(...colors) + 0.05);
          };
          return {
            width: document.documentElement.scrollWidth,
            links: actions.length,
            panel: getComputedStyle(document.querySelector('.email-card')).backgroundColor,
            contrast: Math.min(...[...document.querySelectorAll('h1,p,a,strong')].map(contrast)),
            primary: document.querySelector('.email-action a')?.getBoundingClientRect().height ?? null,
            headings: document.querySelectorAll('h1').length,
            hidden: [...document.querySelectorAll('h1,p,a')].some(node => {
              const rect = node.getBoundingClientRect();
              const css = getComputedStyle(node);
              return rect.left < -1 || rect.right > innerWidth + 1 || rect.height < 1 ||
                css.display === 'none' || css.visibility !== 'visible' || css.opacity === '0' ||
                node.scrollWidth > node.clientWidth + 1;
            }),
          };
        }, { enlarge, strip });
        const context = [label, width, scheme, enlarge ? 'large' : 'normal', strip ? 'inline' : 'styled'].join(' ');
        assert.equal(state.headings, 1, context);
        assert.equal(state.panel, scheme === 'dark' && !strip ? 'rgb(23, 37, 31)' : 'rgb(255, 255, 255)', context);
        assert.ok(state.contrast >= 4.5, context + ' contrast ' + state.contrast);
        if (state.primary !== null) assert.ok(state.primary >= 44, context);
        assert.ok(state.width <= width + 1 && !state.hidden, context + ' ' + JSON.stringify(state));
        assert.ok(state.links > 0, context);
        if (width === 390) {
          await page.evaluate(() => { document.body.tabIndex = -1; document.body.focus(); });
          for (let index = 0; index < state.links; index++) {
            // On macOS, Option-Tab includes links even when full keyboard
            // access is off in Safari.
            await page.keyboard.press(process.platform === 'darwin' ? 'Alt+Tab' : 'Tab');
            assert.equal(await page.evaluate(i => document.activeElement === document.links[i], index), true, context);
            links++;
          }
        }
        renders++;
      }
    }
    assert.equal(links, 78);
    assert.equal(renders, 209);
    await page.setContent(await renderEmailGallery());
    await page.locator('#cadence > summary').click();
    const sample = page.locator('#cadence .week:visible');
    assert.equal(await page.locator('input[name="cadence"]:checked').inputValue(), 'held');
    for (const [value, total] of exampleCounts) {
      await page.locator('input[name="cadence"][value="' + value + '"]').check();
      assert.equal(await sample.count(), 1);
      assert.equal(await sample.locator('li.sent').count(), total);
      const count = total === 1 ? '1 email' : total + ' emails';
      assert.equal(await sample.locator('h3').innerText(), count + ' this week');
      assert.ok((await page.locator('input[name="cadence"]:checked').getAttribute('aria-label')).includes(count + ' in this example'));
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
    }
    await checkExpandedGallery(page);
    assert.equal(requests, 0);
  } finally {
    await browser.close();
  }
});
