import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import colors from 'tailwindcss/colors.js';
import palette from '../apps/mintea/lib/palette.json' with { type: 'json' };
import config from '../apps/mintea/app.json' with { type: 'json' };
import tailwind from '../apps/mintea/tailwind.config.js';
import { authActionHtml } from '../scripts/auth-email-action.mjs';
import { optionalEmailWithdrawalHtml } from '../scripts/optional-email-withdrawal-page.mjs';

const app = new URL('../apps/mintea/', import.meta.url);
const postcss = createRequire(new URL('package.json', app))('postcss');
const landing = postcss.parse(readFileSync(new URL('landing.css', app), 'utf8'));

// Read the base rules in source order. A grouped animation rule inside
// @supports can mention the same selector before its colors are declared.
function landingColors(selector) {
  const colors = {};
  for (const rule of landing.nodes) {
    if (rule.type !== 'rule' || !rule.selectors.includes(selector)) continue;
    for (const node of rule.nodes) {
      if (node.type === 'decl' && node.prop.startsWith('--')) colors[node.prop.slice(2)] = node.value;
    }
  }
  return colors;
}

test('Ritual embeds both typefaces and their notices on the web and in native builds', () => {
  const settings = name => config.expo.plugins.find(plugin => Array.isArray(plugin) && plugin[0] === name)?.[1];
  const css = readFileSync(new URL('global.css', app), 'utf8');
  const { display, editorial } = tailwind.theme.extend.fontFamily;
  for (const [family] of [display, editorial]) {
    const nativeFile = `./assets/fonts/${family}.ttf`;
    assert.ok(settings('expo-font').fonts.includes(nativeFile));
    assert.equal(readFileSync(new URL(nativeFile, app)).readUInt32BE(0), 0x00010000);
    const face = css.split('@font-face').find(block => block.includes(`font-family: "${family}";`))?.split('}')[0];
    assert.ok(face && face.includes('font-display: swap'));
    const location = face.match(/url\("\/(assets\/ritual\/[\w-]+\.woff2)"\)/)?.[1];
    assert.ok(location);
    assert.equal(readFileSync(new URL('public/' + location, app)).toString('ascii', 0, 4), 'wOF2');
  }
  const notice = './public/assets/ritual/font_licenses.json';
  assert.ok(settings('expo-asset').assets.includes(notice));
  const { license, copyrights } = JSON.parse(readFileSync(new URL(notice, app), 'utf8'));
  for (const font of ['Manrope', 'Instrument Serif']) assert.ok(copyrights.some(line => line.includes(font)));
  assert.match(license.join('\n'), /SIL OPEN FONT LICENSE Version 1\.1[^]*PERMISSION & CONDITIONS[^]*DISCLAIMER/);
});

test('the standalone email pages use both appearances without loading external assets', () => {
  for (const html of [authActionHtml(), optionalEmailWithdrawalHtml({ projectUrl: 'https://mail-project.example.com' })]) {
    const styles = html.match(/<style>([\s\S]+?)<\/style>/)?.[1];
    assert.ok(styles);
    assert.doesNotMatch(styles, /@import|url\s*\(/i);
    assert.doesNotMatch(html, /<link\b|<img\b|<script\s+src=/i);
    assert.match(html, /<strong>Mintea<\/strong>/);
    for (const shade of [50, 950]) assert.ok(styles.includes(`--bg:${palette.ink[shade].toLowerCase()}`));
    assert.match(styles, /prefers-color-scheme:\s*dark/);
  }
});

test('Ritual keeps startup, landing, app and native splash surfaces in sync', () => {
  const global = readFileSync(new URL('global.css', app), 'utf8');
  const splash = config.expo.plugins.find(item => item[0] === 'expo-splash-screen')[1];
  assert.deepEqual(tailwind.theme.extend.colors, palette);
  for (const [selector, expected, actual] of [
    ['.mintea-landing', palette.ink[50], splash.backgroundColor],
    ['.dark .mintea-landing', palette.ink[950], splash.dark.backgroundColor],
  ]) {
    assert.equal(actual, expected);
    assert.equal(landingColors(selector).page, expected.toLowerCase());
    assert.ok(global.includes(`background: ${expected.toLowerCase()};`));
  }
});

function luminance(hex) {
  return hex.slice(1).match(/../g).reduce((sum, part, index) => {
    const v = parseInt(part, 16) / 255;
    return sum + [0.2126, 0.7152, 0.0722][index] *
      (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  }, 0);
}

function contrast(first, second) {
  const levels = [luminance(first), luminance(second)];
  return (Math.max(...levels) + 0.05) / (Math.min(...levels) + 0.05);
}

test('semantic colors for regular text reach WCAG AA on their surfaces', () => {
  const { ink, mint, white, negative, positive } = palette;
  for (const [surfaces, texts] of [
    [[white, ink[50], ink[100]], [ink[500], ink[900], mint[600], positive, negative]],
    [[ink[800], ink[900], ink[950]], [ink[400], ink[50], mint[400], '#F87171']],
    [[mint[600]], [white]],
    [[mint[700], mint[800], mint[950]], [white]],
    [[mint[100], mint[200], mint[300]], [mint[950]]],
    [[mint[100]], [mint[700]]],
    [[mint[900]], [mint[200]]],
  ]) {
    for (const surface of surfaces) for (const text of texts) {
      const ratio = contrast(surface, text);
      assert.ok(ratio >= 4.5, `${text} on ${surface} has contrast ${ratio}`);
    }
  }
});

test('Welcome uses legible text, selected controls and distinct chart marks with either app theme', () => {
  function contrastCheck(selector) {
    const colors = landingColors(selector);
    return (front, back, minimum = 4.5) => {
      for (const key of [front, back]) assert.match(colors[key] ?? '', /^#[0-9a-f]{6}$/i, selector + ' must define ' + key);
      const ratio = contrast(colors[front], colors[back]);
      assert.ok(ratio >= minimum, selector + ' ' + front + ' on ' + back + ' has contrast ' + ratio);
    };
  }
  for (const selector of ['.mintea-landing', '.dark .mintea-landing']) {
    const check = contrastCheck(selector);
    for (const surface of ['page', 'surface', 'tint', 'hover']) {
      for (const text of ['ink', 'muted', 'green']) check(text, surface);
    }
    check('on-accent', 'ink');
    check('on-accent', 'green');
    check('on-accent', 'action');
    check('spark-line', 'surface', 3);
    check('spark-line', 'rule', 3);
    for (const fill of ['spark-line', 'bar-violet', 'bar-amber']) check(fill, 'spark-grid', 3);
  }
  const paper = contrastCheck('.mt-flow-sheet');
  for (const fill of ['income', 'spending']) paper(fill, 'track', 3);
});

test('the dark Android switch keeps both tracks distinct from its thumb and the panel', () => {
  for (const track of [palette['field-outline'], palette.mint[500]]) {
    for (const adjacent of [palette.white, palette.ink[800], palette.ink[900], palette.ink[950]]) {
      assert.ok(contrast(track, adjacent) >= 3, `${track} on ${adjacent}`);
    }
  }
});

test('field boundaries, focus rings and error borders contrast with both themes and read-only fills', () => {
  const { ink, mint, white, negative } = palette;
  for (const [surfaces, focus, error] of [
    [[white, ink[50], ink[100]], mint[600], negative],
    [[ink[900], ink[950], ink[800]], mint[300], colors.red[300]],
  ]) {
    for (const surface of surfaces) for (const outline of [palette['field-outline'], mint[500], focus, error]) {
      const ratio = contrast(surface, outline);
      assert.ok(ratio >= 3, `${outline} on ${surface} has contrast ${ratio}`);
    }
  }
  // The shared ring also appears on pressed and selected controls.
  for (const surface of [ink[200], mint[100], mint[800], mint[900]]) {
    assert.ok(contrast(surface, mint[500]) >= 3, `Keyboard focus on ${surface}`);
  }
});
