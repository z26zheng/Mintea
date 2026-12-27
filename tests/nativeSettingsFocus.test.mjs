import assert from 'node:assert/strict';
import test from 'node:test';
import { focusNativeSetting } from '../apps/mintea/components/settings/nativeSettingsFocus.ts';

function focus({ top = 28, cardHeight = 132, buttonY = 100, viewportHeight = 540, profile = true, delayed = false } = {}) {
  const events = [];
  let active = true;
  let finish;
  const content = {};
  const layout = (y, height) => ({
    measureLayout(relative, ready) {
      assert.equal(relative, content);
      ready(0, y, 332, height);
    },
  });
  const panel = {
    scrollTo(options) { events.push(options); },
    getNativeScrollRef() {
      return { measureInWindow(ready) {
        finish = () => ready(0, 212, 362, viewportHeight);
        if (!delayed) finish();
      } };
    },
  };
  focusNativeSetting(layout(buttonY, 44), panel, content, profile ? layout(top, cardHeight) : null,
    () => active, () => events.push('focus'));
  active = false;
  if (delayed) finish();
  return events;
}

test('opening Profile from Overview leaves the signed-in identity and both actions in view', () => {
  assert.deepEqual(focus(), [{ y: 0, animated: false }, 'focus']);
  // A small phone scrolls its search and section header with the content.
  assert.deepEqual(focus({ top: 204, cardHeight: 230, buttonY: 302, viewportHeight: 340 }),
    [{ y: 102, animated: false }, 'focus']);
  // Even when the group exceeds the viewport, its first control stays visible.
  assert.deepEqual(focus({ cardHeight: 420, buttonY: 270, viewportHeight: 140 }),
    [{ y: 262, animated: false }, 'focus']);
  assert.deepEqual(focus({ profile: false, buttonY: 600 }), [{ y: 592, animated: false }, 'focus']);
  assert.deepEqual(focus({ delayed: true }), []);
});
