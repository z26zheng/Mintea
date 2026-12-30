import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

// These immutable URLs identify the exact still images verified with dwebp.
export const landingImagePins = Object.freeze({
  '/static/landing/ritual-mint-tea-v1.webp': 'sha256-UKEMdoLH1UhkH7QWpqthuMLz/rHcXT0q+pbvQfFrYh0=',
  '/static/landing/tea-still-v2.webp': 'sha256-fxyK+y8tJBLfMhLcscjbRGQWbzYWCYYZDbyOmcOhzKU=',
  '/static/landing/tea-still-small-v2.webp': 'sha256-TzHRqSJnZgUz9Q/wUPXWJ36zAXpU8SH9CcmVwQXRbNA=',
});
export const maximumLandingImageBytes = 512 * 1024;

function verifySourceImages(args) {
  if (args.length > 1 || (args.length === 1 && args[0] !== '--print')) {
    throw new Error('Usage: node scripts/landing-webp.mjs [--print]');
  }
  const sources = Object.keys(landingImagePins).map((path) =>
    [path, readFileSync(new URL(`../apps/mintea/public${path}`, import.meta.url))]);
  for (const [path, bytes] of sources) {
    if (bytes.length > maximumLandingImageBytes) throw new Error(`${path} exceeds the landing image size limit.`);
    try {
      // Decode the same buffer we hash below. Discard the fully decoded pixels.
      execFileSync('dwebp', ['-quiet', '-pam', '-o', '-', '--', '-'], {
        input: bytes, stdio: ['pipe', 'ignore', 'inherit'],
      });
    } catch {
      throw new Error(`Could not fully decode ${path}. Check the WebP and install libwebp's dwebp.`);
    }
  }
  const digests = sources.map(([path, bytes]) =>
    [path, 'sha256-' + createHash('sha256').update(bytes).digest('base64')]);
  if (args[0] === '--print') {
    console.log(JSON.stringify(Object.fromEntries(digests), null, 2));
    return;
  }
  for (const [path, digest] of digests) {
    if (digest !== landingImagePins[path]) throw new Error(`${path} does not match its pinned SHA-256.`);
  }
  console.log(`Verified ${digests.length} fully decoded landing WebPs against their pinned hashes.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    verifySourceImages(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
