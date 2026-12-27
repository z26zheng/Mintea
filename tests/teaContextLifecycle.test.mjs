import assert from 'node:assert/strict';
import test from 'node:test';

import { watchTeaContext } from '../apps/mintea/components/landing/teaContextLifecycle.ts';

test('a lost context shows the poster and retires the old scene even after restoration', async () => {
  const canvas = new EventTarget();
  const actions = [];
  const scene = watchTeaContext(canvas, () => actions.push('poster'), () => actions.push('rebuild'));
  assert.equal(scene.isActive(), true);

  const model = Promise.withResolvers();
  const complete = model.promise.then(() => actions.push(scene.isActive() ? 'show scene' : 'dispose model'));
  canvas.dispatchEvent(new Event('webglcontextrestored'));
  canvas.dispatchEvent(new Event('scroll'));
  assert.deepEqual(actions, []);

  const loss = new Event('webglcontextlost', { cancelable: true });
  canvas.dispatchEvent(loss);
  canvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
  assert.equal(loss.defaultPrevented, true);
  assert.equal(scene.isActive(), false);
  assert.deepEqual(actions, ['poster']);

  canvas.dispatchEvent(new Event('webglcontextrestored'));
  canvas.dispatchEvent(new Event('webglcontextrestored'));
  model.resolve();
  await complete;
  assert.deepEqual(actions, ['poster', 'rebuild', 'dispose model']);
  assert.equal(scene.isActive(), false);
  scene.dispose();
});

test('disposing after context loss unregisters both canvas listeners', () => {
  const canvas = new EventTarget();
  const scene = watchTeaContext(canvas, () => {}, () => assert.fail('Disposed scenes cannot restart'));
  canvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
  scene.dispose();

  canvas.dispatchEvent(new Event('webglcontextrestored'));
  const loss = new Event('webglcontextlost', { cancelable: true });
  canvas.dispatchEvent(loss);
  assert.equal(loss.defaultPrevented, false);
  assert.equal(scene.isActive(), false);
});
