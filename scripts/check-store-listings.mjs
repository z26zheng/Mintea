import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const { expo } = JSON.parse(readFileSync(new URL('../apps/mintea/app.json', import.meta.url), 'utf8'));
const appName = expo?.name;
assert(appName === 'Mintea', 'Check the public app name in the Expo config.');
assert((expo.web?.name ?? appName) === appName, 'The Expo web app name must match the public app name.');

const listings = [
  {
    name: 'Apple',
    file: 'apple.en-US.md',
    limits: [
      ['App name', 30],
      ['Subtitle', 30],
      ['Promotional text', 170],
      ['Keywords', 100, 'bytes'],
      ['Description', 4000],
      ['App Review notes', 4000, 'bytes'],
    ],
  },
  {
    name: 'Google Play',
    file: 'google-play.en-US.md',
    limits: [
      ['App name', 30],
      ['Short description', 80],
      ['Full description', 4000],
      ['Release notes', 500],
      ['App access notes', 500],
    ],
  },
];

for (const listing of listings) {
  const markdown = readFileSync(new URL(`../docs/store/${listing.file}`, import.meta.url), 'utf8');
  const fields = new Map();
  for (const match of markdown.matchAll(/^## ([^\n]+)\n\n```text\n([\s\S]*?)\n```$/gm)) {
    const [, heading, copy] = match;
    assert(!fields.has(heading), `${listing.name} has duplicate copy for ${heading}.`);
    fields.set(heading, copy);
  }
  assert(fields.get('App name') === appName, `${listing.name} must use the same public app name as the Expo config.`);
  for (const [field, limit, unit = 'characters'] of listing.limits) {
    const copy = fields.get(field);
    assert(copy?.trim(), `${listing.name} is missing copy for ${field}.`);
    const length = unit === 'bytes' ? Buffer.byteLength(copy, 'utf8') : Array.from(copy).length;
    assert(length <= limit, `${listing.name} ${field} uses ${length} of ${limit} ${unit}.`);
    console.log(`${listing.name} · ${field} · ${length}/${limit} ${unit}`);
  }

  if (listing.name === 'Apple') {
    const keywords = fields.get('Keywords').split(',');
    assert(keywords.every((keyword) => keyword.length > 2 && keyword === keyword.trim()),
      'Use Apple keywords longer than two characters, without spaces around the separators.');
  }
}
