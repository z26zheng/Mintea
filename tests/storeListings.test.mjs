import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { checkStoreListings } from '../scripts/check-store-listings.mjs';

const listing = file => readFileSync(new URL(`../docs/store/${file}`, import.meta.url), 'utf8');
const apple = 'apple.en-US.md';
const play = 'google-play.en-US.md';

function change(file, field, edit) {
  return checkStoreListings(name => {
    const source = listing(name);
    if (file !== name) return source;
    const start = '## ' + field + '\n\n```text\n';
    const parts = source.split(start);
    assert.equal(parts.length, 2);
    const end = parts[1].indexOf('\n```');
    assert.ok(end > 0);
    return parts[0] + start + edit(parts[1].slice(0, end)) + parts[1].slice(end);
  });
}

test('both Free store listings pass with reviewed imports and self-service options', () => {
  const report = checkStoreListings();
  assert.equal(report.length, 11);
  assert.deepEqual(checkStoreListings(file => listing(file).replaceAll('\n', '\r\n')), report);
  // The separate paid review runbook is outside the Free fields.
  assert.deepEqual(checkStoreListings(file => listing(file) + '\nFor a paid review, subscribe to Connect.\n'), report);
  assert.doesNotThrow(() => change(play, 'Release notes', () =>
    'Open a cancellation guide. Compare your bill with a quote or record a transfer between your accounts.'));
  assert.doesNotThrow(() => change(apple, 'Promotional text', () =>
    'Add a manual account, review existing Family access, or download a saved receipt.'));
});

test('store fields reject directions to use unavailable Free services, including the old bank pitch', () => {
  for (const [file, field, copy, error] of [
    [apple, 'Description', 'Create a Mintea account to save your own records.', /new Mintea registration/],
    [play, 'Full description', 'Sign up for Mintea.', /new Mintea registration/],
    [apple, 'Description', 'Choose which eligible accounts to share with invited household members.', /new Family access/],
    [play, 'Release notes', 'Invite new Family members.', /new Family access/],
    [apple, 'Description', 'Connect a supported U.S. bank to sync account activity.', /bank enrollment/],
    [play, 'Release notes', 'Link your bank.', /bank enrollment/],
    [apple, 'App Review notes', 'Open Plaid\nLink.', /bank enrollment/],
    [play, 'App access notes', 'Upgrade to Mintea Connect.', /paid enrollment/],
    [apple, 'Promotional text', 'Pull your credit report.', /credit pulls/],
    [play, 'Full description', 'Automatically transfer money to savings.', /money movement/],
    [play, 'Release notes', 'We will negotiate your bills.', /staffed bill services/],
    [apple, 'Promotional text', 'Scan a paper receipt with your camera.', /new receipt intake or scanning/],
    [play, 'Release notes', 'Upload your receipts.', /new receipt intake or scanning/],
  ]) assert.throws(() => change(file, field, text => text + ' ' + copy), error, copy);
});

test('public descriptions disclose the pause before prospective users install', () => {
  for (const [file, field] of [[apple, 'Description'], [play, 'Full description']]) {
    assert.throws(() => change(file, field, text => text.replace(/New account registration is paused(?: in this release)?\./, '')),
      /must tell prospective users that new account registration is paused/);
  }
});

test('the opening Play paragraph explains the sample, existing sign-in and registration pause', () => {
  const edit = transform => change(play, 'Full description', transform);
  const error = /opening Google Play paragraph/;
  assert.throws(() => edit(text => {
    const [opening, ...features] = text.split('\n\n');
    return [...features, opening].join('\n\n');
  }), error);
  assert.throws(() => edit(text => text.replace('fictional sample without signing in', 'sample')), error);
  assert.throws(() => edit(text => text.replace(/Sign in with an existing Mintea account[^.]*\./,
    'If you have an existing Mintea account, see the Help page.')), error);
  assert.throws(() => edit(text => text.replace('Sign in with', 'Do not sign in with')), error);
  assert.throws(() => edit(text => text.replace(' to use your saved records.', '? Not in this release.')), error);
  assert.throws(() => edit(text => text.replace('saved records.', 'saved records. Access unavailable.')), error);
  assert.throws(() => edit(text => text.replace(' New account registration', '\n \t\nNew account registration')), error);
  assert.doesNotThrow(() => edit(text => text.replace('existing Mintea', 'existing\nMintea')
    .replace('registration is', 'registration\nis')));
});

test('reviewers can find the actual Free plan, statement import and deletion paths', () => {
  for (const [file, field] of [[apple, 'App Review notes'], [play, 'App access notes']]) {
    for (const missing of [/Mintea Free/g, /Household plan/g, /Import\w*/gi, /Review account deletion/g]) {
      assert.throws(() => change(file, field, text => text.replace(missing, '...')), /direct reviewers/);
    }
  }
  assert.throws(() => change(play, 'Full description', () => 'Mintea Free is available.'), /manual entry and imports/);
  assert.throws(() => change(apple, 'Keywords', () => 'é'.repeat(51)), /102 of 100 bytes/);
  assert.throws(() => change(play, 'Short description', () => '🪴'.repeat(81)), /81 of 80 characters/);
});

test('both stores explain manual setup for an empty household and reserve deletion for a separate account', () => {
  for (const [file, field] of [[apple, 'App Review notes'], [play, 'App access notes']]) {
    assert.throws(() => change(file, field, text => text.replace(/Add manual account/gi, 'Use the existing account')),
      /manual setup/);
    assert.throws(() => change(file, field, text => text.replace(/separate deletion account/gi, 'separate account')),
      /separate account/);
  }
});

test('Play worksheets distinguish existing connection management from paused bank setup', () => {
  const access = listing(play).replace(/\s+/g, ' ');
  const financialFeatures = listing('play-financial-features.md').replace(/^> /gm, '').replace(/\s+/g, ' ');

  assert.match(access, /checking the outcome of an earlier connection attempt/);
  assert.match(access, /New live bank setup, repair and attaching a previously authorized connection are paused/);
  assert.match(access, /check or forget saved access.*New SimpleFIN setup, previews and imports are paused/);
  assert.match(financialFeatures, /earlier connection attempt.*New live bank setup, repair and attaching a previously authorized connection are paused/);
  assert.doesNotMatch(financialFeatures, /saved authorization recovery/i);
});
