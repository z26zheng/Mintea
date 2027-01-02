import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { canonicalMinteaOrigin } from '../apps/mintea/lib/siteUrl.js';
import { directory, serveWebFile, verifyBrowserExport } from './support/isolatedWebExport.mjs';

// WebKit can include the invisible option text in the page width even
// when the select itself has exactly the same bounds as the icon.
async function checkAppearance(page) {
  const appearance = page.getByRole('combobox', { name: 'Mintea appearance' });
  for (const [width, height, scale] of [[390, 844, 100], [320, 568, 200], [1280, 900, 100]]) {
    await page.setViewportSize({ width, height });
    await page.evaluate(size => document.documentElement.style.setProperty('font-size', size + '%', 'important'), scale);
    const layout = await appearance.evaluate(field => {
      field.scrollIntoView({ block: 'center', behavior: 'instant' });
      field.focus();
      const pane = field.closest('.mintea-landing');
      const label = field.closest('label');
      const box = label.getBoundingClientRect();
      const hit = field.getBoundingClientRect();
      return {
        fits: hit.width >= 44 && hit.height >= 44 &&
          ['left', 'top', 'right', 'bottom'].every(side => Math.abs(box[side] - hit[side]) < 1),
        reachable: document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2) === field,
        ring: getComputedStyle(label).outlineStyle !== 'none',
        overflow: pane.scrollWidth > pane.clientWidth + 1 || pane.scrollLeft !== 0,
      };
    });
    assert.deepEqual(layout, { fits: true, reachable: true, ring: true, overflow: false }, [width, height, scale].join(' '));
  }
  await page.evaluate(() => document.documentElement.style.removeProperty('font-size'));
  await page.emulateMedia({ colorScheme: 'light' });
  for (const choice of ['light', 'dark', 'system']) {
    await appearance.selectOption(choice);
    const scheme = choice === 'system' ? 'light' : choice;
    await page.waitForFunction(expected =>
      getComputedStyle(document.querySelector('.mintea-landing')).colorScheme === expected, scheme);
    assert.equal(await appearance.inputValue(), choice);
  }
}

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
  await checkAppearance(page);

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

  const closing = page.locator('#ritual');
  const photo = closing.locator('img');
  const canvas = closing.locator('canvas');
  const control = name => closing.getByRole('button', { name });
  const center = () => closing.evaluate(node => node.scrollIntoView({ block: 'center', behavior: 'instant' }));
  // A resize can replace the picture source while WebKit is decoding
  // the old one. Wait for the intended size before measuring the crop.
  const waitForPhoto = () => page.waitForFunction(() => {
    const img = document.querySelector('#ritual img');
    const expected = matchMedia('(min-width: 1024px), (min-resolution: 1.25dppx)').matches ? 1672 : 896;
    return img?.complete && img.naturalWidth === expected;
  });
  for (const [width, height] of [[320, 568], [390, 844], [700, 420], [768, 1024], [1024, 768], [1440, 860]]) {
    await page.setViewportSize({ width, height });
    await center();
    await waitForPhoto();
    await photo.evaluate(img => img.decode());
    assert.equal(await canvas.count(), 0);
    const scene = await closing.evaluate(node => {
      const bounds = node.getBoundingClientRect();
      const image = node.querySelector('img').getBoundingClientRect();
      const copy = node.querySelector('.mt-last-copy').getBoundingClientRect();
      // Outer bounds of the saucer and handle in the 1672 × 941 photograph.
      const left = image.x + .438 * image.width;
      const top = image.y + .14 * image.height;
      const right = image.x + .933 * image.width;
      const bottom = image.y + .807 * image.height;
      return {
        clear: copy.right < left || copy.bottom < top,
        framed: left >= bounds.left && right <= bounds.right && top >= bounds.top && bottom <= bounds.bottom,
        overflow: node.scrollWidth > node.clientWidth + 1,
      };
    });
    assert.deepEqual(scene, { clear: true, framed: true, overflow: false }, JSON.stringify({ width, height, scene }));
  }

  // Enable motion only after coming into view. A late load used to leave
  // the still frozen for the entire first visit.
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const pauseTea = control('Pause tea animation');
  const water = control('Ripple the mint tea');
  await pauseTea.waitFor();
  // The bowl and handle are separate parts of the image, but use the
  // same button as the tea. Leave the saucer and stone free for scrolling.
  const checkGlass = async () => {
    assert.equal(await water.count(), 1);
    const hits = await water.evaluate(button => {
      const rect = button.closest('.mt-tea-frame').querySelector('img').getBoundingClientRect();
      return [[1120, 318], [1110, 565], [1525, 405], [1110, 710], [1530, 650]].map(([x, y]) =>
        document.elementFromPoint(rect.left + rect.width * x / 1672, rect.top + rect.height * y / 941) === button);
    });
    assert.deepEqual(hits, [true, true, true, false, false]);
  };
  await checkGlass();
  // Move against the direction of the automatic sweep. The hotspot must
  // follow the pointer on the front lip even after the sweep has ended.
  for (const x of [1280, 972]) {
    const box = await photo.boundingBox();
    await page.mouse.move(box.x + box.width * x / 1672, box.y + box.height * 320 / 941);
    await page.waitForFunction(x => {
      const ctx = document.querySelector('#ritual canvas').getContext('2d');
      const t = ctx.getTransform();
      const y = 287 + 156 * Math.sqrt(1 - ((x - 1120) / 293) ** 2);
      const px = Math.round(t.a * (x + 2) + t.e);
      const py = Math.round(t.d * y + t.f);
      const data = ctx.getImageData(px - 3, py - 3, 7, 7).data;
      return data.some((value, i) => i % 4 === 3 && value > 155);
    }, x);
  }
  await page.mouse.move(0, 0);
  const still = await photo.getAttribute('src');
  await water.press('Enter');
  await pauseTea.click();
  await control('Resume tea animation').waitFor();
  assert.equal(await water.count(), 0);
  // Compare the moving layer alone, inside the page. Composited PNGs
  // include the photo and focus outlines, and diffing two large buffers
  // can exhaust a test runner's memory.
  const teaMoved = () => canvas.evaluate(async node => {
    const ctx = node.getContext('2d');
    const pixels = () => new Uint32Array(ctx.getImageData(0, 0, node.width, node.height).data.buffer);
    const before = pixels();
    const until = performance.now() + 150;
    while (performance.now() < until) await new Promise(requestAnimationFrame);
    const after = pixels();
    return before.length !== after.length || before.some((pixel, i) => pixel !== after[i]);
  });
  assert.equal(await teaMoved(), false, 'the paused surface must stay still');
  assert.equal(await photo.getAttribute('src'), still);
  // Simulate the surface recycling at the same width. The photograph and
  // user's pause survive it, even though the drawing transform was lost.
  const transform = () => canvas.evaluate(node => {
    const { a, d, e } = node.getContext('2d').getTransform();
    return [a, d, e];
  });
  const original = await transform();
  assert.ok(original[2] < 0);
  await canvas.evaluate(node => {
    node.dispatchEvent(new Event('contextlost'));
    node.width = node.width;
  });
  await control('Resume tea animation').waitFor({ state: 'detached' });
  assert.ok(await photo.isVisible());
  await canvas.evaluate(node => node.dispatchEvent(new Event('contextrestored')));
  await control('Resume tea animation').waitFor();
  assert.deepEqual(await transform(), original);
  assert.equal(await water.count(), 0);
  assert.equal(await teaMoved(), false, 'restoring the canvas must keep the manual pause');
  await control('Resume tea animation').click();
  await water.click();
  assert.equal(await teaMoved(), true, 'the restored surface should animate after resuming');
  await page.setViewportSize({ width: 390, height: 844 });
  await center();
  await waitForPhoto();
  await checkGlass();
  await water.click();
  await pauseTea.click();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await canvas.waitFor({ state: 'detached' });
  assert.equal(await closing.getByRole('button').count(), 0);
  assert.ok(await photo.isVisible());
  // A temporary OS preference can take away the controls. Restoring them
  // should not undo an explicit pause.
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await control('Resume tea animation').waitFor();
  assert.equal(await water.count(), 0);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await canvas.waitFor({ state: 'detached' });
  // If the network loses both photographs the call to action should
  // still fit on a small display, without an empty picture frame.
  await photo.evaluate(node => node.dispatchEvent(new Event('error')));
  await closing.locator('.landing-final-tea-scene').waitFor({ state: 'hidden' });
  assert.ok(await closing.getByRole('link').isVisible());
  assert.ok((await closing.boundingBox()).height < 400);

  await page.goto(canonicalMinteaOrigin + '/#ritual');
  await page.reload();
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await pauseTea.click();
  await closing.getByRole('link', { name: 'Try the demo' }).press('Enter');
  await page.waitForURL(canonicalMinteaOrigin + '/preview');
  await page.goBack();
  await closing.locator('a[data-landing-ritual]:focus').waitFor();
  await control('Resume tea animation').waitFor();
  assert.ok(await closing.getByRole('link').evaluate(node => {
    const { top, bottom } = node.getBoundingClientRect();
    const style = getComputedStyle(node);
    const margin = Math.max(0, parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset));
    return top >= margin && bottom + margin <= innerHeight;
  }), 'the entire keyboard focus ring should be visible after Back');
  assert.equal(await water.count(), 0);
  assert.deepEqual(blocked, []);
});
