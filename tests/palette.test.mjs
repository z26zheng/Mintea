import test from 'node:test';
import assert from 'node:assert/strict';
import palette from '../apps/mintea/lib/palette.json' with { type: 'json' };

function luminance(hex) {
  return hex.slice(1).match(/../g).reduce((sum, part, index) => {
    const v = parseInt(part, 16) / 255;
    return sum + [0.2126, 0.7152, 0.0722][index] *
      (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  }, 0);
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
      const levels = [luminance(surface), luminance(text)];
      const contrast = (Math.max(...levels) + 0.05) / (Math.min(...levels) + 0.05);
      assert.ok(contrast >= 4.5, `${text} on ${surface} has contrast ${contrast}`);
    }
  }
});
