import test from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import colors from 'tailwindcss/colors.js';
import palette from '../apps/mintea/lib/palette.json' with { type: 'json' };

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
    [[mint[100]], [mint[700]]],
    [[mint[900]], [mint[200]]],
  ]) {
    for (const surface of surfaces) for (const text of texts) {
      const ratio = contrast(surface, text);
      assert.ok(ratio >= 4.5, `${text} on ${surface} has contrast ${ratio}`);
    }
  }
});

test('Welcome uses legible text, selected controls and a distinct chart line with either app theme', () => {
  const css = readFileSync(new URL('../apps/mintea/landing.css', import.meta.url), 'utf8');
  for (const selector of ['.mintea-landing', '.dark .mintea-landing']) {
    const declarations = css.split(selector + ' {')[1]?.split('}')[0] ?? '';
    const colors = Object.fromEntries([...declarations.matchAll(/--([\w-]+): (#[0-9a-f]{6});/gi)]
      .map(([, name, hex]) => [name, hex]));
    const check = (front, back, minimum = 4.5) => {
      assert.ok(colors[front] && colors[back], selector + ' must define ' + front + ' and ' + back);
      const ratio = contrast(colors[front], colors[back]);
      assert.ok(ratio >= minimum, selector + ' ' + front + ' on ' + back + ' has contrast ' + ratio);
    };
    for (const surface of ['page', 'surface', 'tint', 'hover']) {
      for (const text of ['ink', 'muted', 'green']) check(text, surface);
    }
    check('on-accent', 'ink');
    check('on-accent', 'green');
    check('spark-line', 'surface', 3);
  }
});

test('field boundaries, focus rings and error borders contrast with both themes and read-only fills', () => {
  const { ink, mint, white, negative } = palette;
  for (const [surfaces, focus, error] of [
    [[white, ink[50], ink[100]], mint[600], negative],
    [[ink[900], ink[950], ink[800]], mint[300], colors.red[300]],
  ]) {
    for (const surface of surfaces) for (const outline of [palette['field-outline'], focus, error]) {
      const ratio = contrast(surface, outline);
      assert.ok(ratio >= 3, `${outline} on ${surface} has contrast ${ratio}`);
    }
  }
});
