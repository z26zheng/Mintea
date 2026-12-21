import assert from 'node:assert/strict';
import test from 'node:test';

import {
  HERO_CAMERA_VERTICAL_FOV,
  HERO_OUTER_RING_RADIUS,
  heroUniverseLayout,
} from '../apps/mintea/components/landing/heroUniverseLayout.ts';

function projectedVerticalCoverage(layout) {
  const verticalHalfFrustum =
    layout.cameraZ * Math.tan((HERO_CAMERA_VERTICAL_FOV * Math.PI) / 360);
  return (
    (HERO_OUTER_RING_RADIUS * 2 * layout.scale) /
    (verticalHalfFrustum * 2)
  );
}

test('wide desktop keeps the cinematic full-size orbit', () => {
  const layout = heroUniverseLayout(1280, 720, 0);

  assert.equal(layout.constrained, false);
  assert.equal(layout.scale, 1);
  assert.equal(layout.visibleCards, 7);
  assert.equal(layout.targetX, 1.7);
});

test('the user tall desktop panel gets constrained framing', () => {
  const layout = heroUniverseLayout(1632, 1532, 0);

  assert.equal(layout.constrained, true);
  assert.equal(layout.scale, 0.72);
  assert.equal(layout.visibleCards, 4);
  assert.equal(layout.targetX, 1.25);
  assert.ok(projectedVerticalCoverage(layout) < 0.8);
});

test('compact landscape-like panels do not inherit wide desktop framing', () => {
  const layout = heroUniverseLayout(816, 766, 0.12);

  assert.equal(layout.compact, true);
  assert.equal(layout.constrained, true);
  assert.equal(layout.visibleCards, 4);
  assert.ok(projectedVerticalCoverage(layout) < 0.78);
});

test('phones simplify the scene further', () => {
  const layout = heroUniverseLayout(390, 844, 0.1);

  assert.equal(layout.mobile, true);
  assert.equal(layout.scale, 0.64);
  assert.equal(layout.visibleCards, 2);
  assert.equal(layout.visibleRings, 2);
  assert.equal(layout.particleCount, 120);
});

test('constrained layouts do not lurch sideways between hero scenes', () => {
  const start = heroUniverseLayout(1024, 1000, 0);
  const middle = heroUniverseLayout(1024, 1000, 0.55);

  assert.equal(start.targetX, middle.targetX);
  assert.equal(start.targetY, middle.targetY);
});
