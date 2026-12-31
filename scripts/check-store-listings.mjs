import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

const { expo } = JSON.parse(readFileSync(new URL('../apps/mintea/app.json', import.meta.url), 'utf8'));
const appName = expo?.name;
assert(appName === 'Mintea', 'Check the public app name in the Expo config.');
assert((expo.web?.name ?? appName) === appName, 'The Expo web app name must match the public app name.');

const listings = [
  {
    name: 'Apple',
    file: 'apple.en-US.md',
    description: 'Description',
    review: 'App Review notes',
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
    description: 'Full description',
    review: 'App access notes',
    limits: [
      ['App name', 30],
      ['Short description', 80],
      ['Full description', 4000],
      ['Release notes', 500],
      ['App access notes', 500],
    ],
  },
];

// Check only the paste-ready fields. The rest of each worksheet also
// contains rollout instructions for future products and test households.
const unavailableActions = [
  ['new Mintea registration', /\b(?:create|open|register|set up) (?:a |an |your )?(?:new |own )?mintea account\b|\b(?:sign up|register) (?:for|with) mintea\b/i],
  ['new Family access', /\b(?:invite|add) (?:a |an |your |new )?(?:family|household) members?\b|\b(?:join|start) (?:a |your |an existing )?family (?:group|household)\b|\b(?:share (?:your |eligible |existing )*accounts? |accounts? to share )with invited (?:family|household) members?\b/i],
  ['new bank enrollment', /\b(?:connect|link) (?:a |an |your )?(?:new |eligible |supported )?(?:u\.?s\.? )?banks?\b|\b(?:open|launch|use) plaid link\b/i],
  ['paid enrollment', /\b(?:subscribe to|buy|purchase|upgrade to|start a trial of) (?:mintea )?connect\b/i],
  ['credit pulls', /\b(?:pull|fetch) (?:a |your )?(?:live )?credit (?:report|score)\b/i],
  ['money movement', /\b(?:automatically transfer|move) (?:your )?money (?:to|between|from)\b/i],
  ['staffed bill services', /\b(?:we|Mintea) (?:can |will )?(?:cancel(?:s)? (?:your )?subscriptions|negotiates? (?:your )?bills)\b/i],
  ['new receipt intake or scanning', /\b(?:attach|upload|scan|photograph) (?:a |your |new |paper )*receipts?\b/i],
];

// Keep the reviewed access notice together ahead of the feature copy.
// Accept line wrapping, but require the complete instructions.
const playAccessNotice = [
  'Explore the built-in fictional sample without signing in.',
  'Sign in with an existing Mintea account to use your saved records.',
  'New account registration is paused in this release.',
].join(' ');

function checkFreeExperience(listing, fields) {
  const description = fields.get(listing.description);
  const review = fields.get(listing.review).replace(/\s+/g, ' ');
  assert(/\bMintea Free\b/.test(description) && /\b(?:manual(?:ly)?|by hand)\b/i.test(description) &&
    /\bimport\w*\b/i.test(description), `${listing.name} must explain manual entry and imports on Mintea Free.`);
  assert(/\bnew account registration is paused\b/i.test(description.replace(/\s+/g, ' ')),
    `${listing.name} must tell prospective users that new account registration is paused.`);
  if (listing.name === 'Google Play') {
    const [opening] = description.split(/\n[^\S\n]*\n/, 1);
    assert(opening.trim().replace(/\s+/g, ' ') === playAccessNotice,
      'The opening Google Play paragraph must match the reviewed sample, sign-in and registration notice.');
  }
  assert(/\bHousehold plan\b/.test(review) && /\bMintea Free\b/.test(review) &&
    /\bimport\w*\b/i.test(review) && /\bReview account deletion\b/.test(review),
  `${listing.name} must direct reviewers to Free, import and deletion controls.`);
  assert(/\bAdd manual account\b/i.test(review),
    `${listing.name} must explain manual setup so reviewers can start with an empty household.`);
  assert(/\bseparate deletion account\b/i.test(review),
    `${listing.name} must reserve permanent deletion for a separate account.`);
  for (const [field, copy] of fields) {
    const normalized = copy.replace(/\s+/g, ' ');
    for (const [feature, pattern] of unavailableActions) {
      assert(!pattern.test(normalized), `${listing.name} ${field} suggests ${feature}. Review the Free release scope.`);
    }
  }
}

export function checkStoreListings(read = file => readFileSync(new URL(`../docs/store/${file}`, import.meta.url), 'utf8')) {
  return listings.flatMap(listing => checkListing(listing, read(listing.file)));
}

function checkListing(listing, markdown) {
  const fields = new Map();
  for (const match of markdown.replaceAll('\r\n', '\n').matchAll(/^## ([^\n]+)\n\n```text\n([\s\S]*?)\n```$/gm)) {
    const [, heading, copy] = match;
    assert(listing.limits.some(([field]) => field === heading), `${listing.name} has unreviewed copy for ${heading}.`);
    assert(!fields.has(heading), `${listing.name} has duplicate copy for ${heading}.`);
    fields.set(heading, copy);
  }
  const results = [];
  assert(fields.get('App name') === appName, `${listing.name} must use the same public app name as the Expo config.`);
  for (const [field, limit, unit = 'characters'] of listing.limits) {
    const copy = fields.get(field);
    assert(copy?.trim(), `${listing.name} is missing copy for ${field}.`);
    const length = unit === 'bytes' ? Buffer.byteLength(copy, 'utf8') : Array.from(copy).length;
    assert(length <= limit, `${listing.name} ${field} uses ${length} of ${limit} ${unit}.`);
    results.push(`${listing.name} · ${field} · ${length}/${limit} ${unit}`);
  }
  checkFreeExperience(listing, fields);

  if (listing.name === 'Apple') {
    const keywords = fields.get('Keywords').split(',');
    assert(keywords.every((keyword) => keyword.length > 2 && keyword === keyword.trim()),
      'Use Apple keywords longer than two characters, without spaces around the separators.');
  }
  return results;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  for (const result of checkStoreListings()) console.log(result);
}
