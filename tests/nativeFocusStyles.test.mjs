import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(new URL('../apps/mintea/package.json', import.meta.url));
const tailwind = require('tailwindcss');
const postcss = require('postcss');
const { cssToReactNativeRuntime } = require('react-native-css-interop/css-to-rn');
const config = require('./tailwind.config.js');
const raw = 'focus-visible:ring-2 focus-visible:ring-mint-600 dark:focus-visible:ring-mint-300 focus-visible:ring-inset active:opacity-80';

async function utilities(platform) {
  const previous = process.env.NATIVEWIND_OS;
  try {
    process.env.NATIVEWIND_OS = platform;
    const style = tailwind({ ...config, content: [{ raw, extension: 'html' }] });
    return (await postcss([style]).process('@tailwind utilities;', { from: undefined })).css;
  } finally {
    if (previous === undefined) delete process.env.NATIVEWIND_OS;
    else process.env.NATIVEWIND_OS = previous;
  }
}

for (const platform of ['ios', 'android']) {
  test(`${platform} compiles focus rings as conditional native styles`, async () => {
    const css = await utilities(platform);
    const { rules } = cssToReactNativeRuntime(Buffer.from(css), {});
    for (const name of raw.split(' ').filter((key) => key.includes('focus-visible'))) {
      const compiled = rules[name];
      assert.ok(compiled?.n?.length, name);
      assert.ok(compiled.n.every((rule) => rule.pseudoClasses?.focus), name + ' would style an unfocused control');
    }
    assert.ok(rules['active:opacity-80'].active);
  });
}

test('web retains keyboard-specific focus rings', async () => {
  const css = await utilities('web');
  assert.ok(css.includes('ring-2:focus-visible'));
  assert.ok(css.includes('ring-mint-300:focus-visible'));
});
