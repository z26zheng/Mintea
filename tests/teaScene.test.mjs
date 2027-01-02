import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createSteam, steamHeight, steamWidth } from '../apps/mintea/components/landing/teaSteam.ts';
import { contactPoint, dropAt, impact, rimAngle, rimLight, rippleAt, teaSurface } from '../apps/mintea/components/landing/teaSurface.ts';
import vercel from '../vercel.json' with { type: 'json' };

const landing = file => readFileSync(new URL('../apps/mintea/components/landing/' + file, import.meta.url), 'utf8');

for (const [size, width, height, budget] of [['', 1672, 941, 210], ['-small', 896, 504, 48]]) {
  test('the closing still at ' + width + 'px stays light, local and outside the SPA rewrite', () => {
    const path = '/static/landing/tea-still' + size + '-v2.webp';
    assert.ok(landing('FinalTeaScene.web.tsx').includes(path));
    const rewrite = vercel.rewrites.find(rule => rule.destination === '/index.html');
    const pattern = new RegExp('^' + rewrite.source + '$');
    assert.equal(pattern.test(path), false);
    assert.equal(pattern.test('/dashboard'), true);
    const image = readFileSync(new URL('../apps/mintea/public' + path, import.meta.url));
    assert.ok(image.length < budget * 1024);
    assert.equal(image.toString('ascii', 8, 16), 'WEBPVP8 ');
    assert.equal(image.readUInt16LE(26) & 0x3fff, width);
    assert.equal(image.readUInt16LE(28) & 0x3fff, height);
  });
}

test('a still is always present and the renderer is fetched at a single lazy boundary', () => {
  const scene = landing('FinalTeaScene.web.tsx');
  assert.match(scene, /<img[^>]*loading="lazy"[^>]*src="\/static\/landing\/tea-still-small-v2\.webp"/);
  assert.deepEqual([...scene.matchAll(/import\(['"]([^'"]+)['"]\)/g)].map(item => item[1]), ['./finalTeaRuntime.web']);
  for (const source of [scene, landing('finalTeaRuntime.web.ts'), landing('LandingPage.web.tsx')]) {
    assert.doesNotMatch(source, /['"]\/assets\/|\bthree\b['"/]|\.glb['"]/);
  }
});

test('touch, mouse and keyboard impacts stay inside the surface of the drink', () => {
  assert.equal(contactPoint(), impact);
  assert.deepEqual(contactPoint(.5, .5), { x: teaSurface.x, y: teaSurface.y });
  assert.deepEqual(contactPoint(.75, .5), { x: teaSurface.x + teaSurface.radius * .5, y: teaSurface.y });
  for (const u of [-.07, 0, .33, .5, .75, 1, 1.36]) {
    for (const v of [-.3, 0, .5, 1, 1.96]) {
      const { x, y } = contactPoint(u, v);
      assert.ok(Math.hypot(x - teaSurface.x, (y - teaSurface.y) / teaSurface.aspect) < teaSurface.radius * .88);
    }
  }
});

test('the reflection follows the pointer along the front lip and stops at the handle', () => {
  assert.equal(rimAngle(.5), Math.PI / 2);
  for (const u of [0, .15, .4, .5, .72, 1]) {
    const theta = rimAngle(u);
    assert.ok(theta > 0 && theta < Math.PI);
    const x = 293 * Math.cos(theta);
    assert.ok(Math.abs(x - (u * 2 - 1) * teaSurface.radius) < .01);
  }
  assert.equal(rimAngle(1.3), rimAngle(1.4));
  assert.ok(rimAngle(-.07) > rimAngle(0));
});

test('a bead accelerates into the tea before the first wave and rebounds once', () => {
  assert.equal(dropAt(-1), null);
  assert.ok(dropAt(-.84).y < 0);
  const descent = [-.8, -.6, -.4, -.2, 0].map(time => dropAt(time).y);
  const speed = descent.slice(1).map((y, i) => y - descent[i]);
  assert.ok(speed.every((v, i) => v > (speed[i - 1] ?? 0)));
  assert.equal(dropAt(0).x, impact.x);
  assert.equal(dropAt(0).y + dropAt(0).radius, impact.y);
  assert.equal(rippleAt(0, 0), null);
  assert.ok(rippleAt(.1, 0));
  assert.ok(dropAt(.15).y < dropAt(.01).y);
  assert.ok(dropAt(.15).y < dropAt(.3).y);
  assert.equal(dropAt(.32), null);
});

for (const ring of [0, 1, 2]) {
  test('wave ' + (ring + 1) + ' expands, loses energy and disappears', () => {
    assert.equal(rippleAt(ring * .18, ring), null);
    let radius = 0;
    let strength = 1;
    for (let n = 1; n <= 18; n++) {
      const wave = rippleAt(n / 10 + ring * .18, ring);
      assert.ok(wave.radius > radius && wave.strength <= strength && wave.strength > 0);
      ({ radius, strength } = wave);
    }
    assert.ok(strength < .01);
    assert.equal(rippleAt(2.22, ring), null);
  });
}

test('the ripple lights the nearest glass before the far side and fades when the wave has passed', () => {
  const point = contactPoint(.65, .5);
  assert.equal(rimLight(point, 0, 0), 0);
  assert.ok(rimLight(point, .72, 0) > .5);
  assert.ok(rimLight(point, .72, Math.PI) < .01);
  assert.ok(rimLight(point, 1.65, Math.PI) > .05);
  assert.ok(rimLight(point, 1.65, 0) < .01);
  assert.equal(rimLight(point, 2, 0), 0);
  assert.equal(rimLight(contactPoint(.5, .5), 1, 0), rimLight(contactPoint(.5, .5), 1, Math.PI / 2));
});

test('steam moves continuously, stays translucent and fades at all four edges', () => {
  const data = new Uint8ClampedArray(steamWidth * steamHeight * 4);
  const update = createSteam(data);
  const snapshot = time => {
    update(time);
    return data.filter((_, i) => i % 4 === 3);
  };
  const first = snapshot(0);
  assert.notDeepEqual(snapshot(.05), first);
  assert.deepEqual(snapshot(0), first);
  for (const time of [0, 2.2, 12, 55, 1800]) {
    const values = snapshot(time);
    const peak = Math.max(...values);
    assert.ok(peak > 25 && peak < 120);
    for (let i = 0; i < values.length; i++) {
      if (i < steamWidth || i >= values.length - steamWidth || i % steamWidth === 0 || i % steamWidth === steamWidth - 1) {
        assert.equal(values[i], 0);
      }
    }
  }
});
