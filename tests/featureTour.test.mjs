import assert from 'node:assert/strict';
import test from 'node:test';
import { featureCount, featureGuide, featureTopics, matchingFeatures } from '../apps/mintea/components/landing/featureGuide.ts';
import { guideTopic } from '../apps/mintea/lib/guideTopics.ts';
import { landingSample, sampleStoryLink } from '../apps/mintea/lib/sample.ts';

const results = query => matchingFeatures(query).flatMap(group => group.tools.map(([label]) => label));

test('feature instructions always lead to public guides even when external services are off', () => {
  assert.equal(featureTopics['Statement imports'], '/help?topic=import');
  for (const [name, href] of Object.entries(featureTopics)) {
    assert.ok(results('').includes(name), name);
    const [, kind, id] = /^\/(help|privacy)\?topic=([a-z-]+)$/.exec(href);
    assert.ok(guideTopic(kind, id, false), name);
  }
});

test('the feature index counts distinct tools and every displayed name leads to its own description', () => {
  assert.deepEqual(matchingFeatures('   '), featureGuide);
  assert.equal(featureGuide.length, 9);
  assert.equal(new Set(featureGuide.map(group => group.key)).size, featureGuide.length);
  assert.equal(new Set(results('')).size, featureCount);
  for (const group of featureGuide) {
    for (const [name, description] of group.tools) {
      assert.ok(results(name).includes(name));
      assert.ok(description.length > 20, name);
    }
  }
});

test('the directory supports compound terms, file extensions and service availability without a server', () => {
  assert.deepEqual(results('  cSv  '), ['Statement imports', 'Data exports']);
  assert.deepEqual(results('CAMT.053'), ['Statement imports']);
  assert.deepEqual(results('avalanche payoff'), ['Debt payoff']);
  assert.deepEqual(results('2FA'), ['Sign-in protection']);
  assert.deepEqual(results('log out'), ['Session controls']);
  assert.deepEqual(results('Switch users'), ['Session controls']);
  assert.deepEqual(results('How do I import my Rocket Money CSV?'), ['Statement imports']);
  assert.deepEqual(results('Where can I get my credit score?'), ['Score history']);
  assert.deepEqual(results('Monarch'), ['Statement imports']);
  assert.deepEqual(results('paychecks'), ['Cash forecast']);
  assert.deepEqual(results('fraud alert'), ['Credit protection']);
  assert.deepEqual(results('free credit report'), ['Free credit reports']);
  assert.deepEqual(results('Change multiple categories'), ['Bulk edits']);
  assert.deepEqual(results('bulk edit'), ['Bulk edits']);
  assert.deepEqual(results('tag plan'), ['Tag plans']);
  assert.deepEqual(results('How do I reset my password?'), ['Password recovery']);
  assert.deepEqual(results('crédit score'), ['Score history']);
  assert.deepEqual(results('dark mode'), ['Home layout']);
  assert.ok(results('credit score').includes('Score history'));
  assert.deepEqual(results('not-a-real-feature'), []);
  assert.deepEqual(results('🫖'), []);
  for (const alias of ['Plaid', 'SimpleFIN', 'RentCast', 'OCR', 'family sharing', 'push', 'concierge', 'automated transfers', 'FICO']) {
    const results = matchingFeatures(alias).flatMap(group => group.tools);
    assert.ok(results.length > 0, alias);
    assert.ok(results.every(([, text]) => /paused|unavailable|does not pull/.test(text)), alias);
  }
});

test('specific tasks take precedence over words shared by an entire category', () => {
  for (const { name, tools } of featureGuide) {
    const matches = results(name);
    for (const [tool] of tools) assert.ok(matches.includes(tool), name + ' / ' + tool);
  }
  assert.deepEqual(results('How do I import transactions?'), ['Statement imports', 'Duplicate transactions']);
  assert.deepEqual(results('import'), ['Bank connections', 'Statement imports', 'Import reminders', 'Duplicate transactions', 'Position imports']);
  assert.deepEqual(results('how to add a credit card'), ['Manual accounts']);
  assert.deepEqual(results('Do you support CSV import?'), ['Statement imports']);
  assert.deepEqual(results('Show me duplicate purchases'), ['Duplicate transactions']);
  assert.deepEqual(results('Where do I find my credit score?'), ['Score history']);
  assert.deepEqual(results('credit report freeze'), ['Credit protection']);
  assert.deepEqual(results('How do I close my account?'), ['Account deletion']);
  assert.deepEqual(results('budget rollovers'), ['Rollovers']);
  assert.deepEqual(results('Where is my money going?'), ['Cash flow', 'Spending trends']);
  assert.deepEqual(results('I can’t find my bank'), ['Bank coverage']);
  assert.deepEqual(results('dispute a charge'), ['Unfamiliar charges']);
  assert.deepEqual(results('edit my display name'), ['Profile & region']);
  assert.deepEqual(results('screen privacy'), ['Home layout']);
  assert.deepEqual(results('sign out everywhere'), ['Session controls']);
  assert.deepEqual(results('How much can I spend today?'), ['Daily spending room']);
  assert.deepEqual(results('What does Mintea cost?'), ['Household plan']);
  assert.deepEqual(results('pay off debt'), ['Debt payoff']);
  assert.deepEqual(results('pay a bill'), ['Bill calendar']);
  assert.deepEqual(results('Add a transaction'), ['Manual entries']);
  assert.deepEqual(results('Track my spending'), ['Spending trends']);
  assert.deepEqual(results('check credit score'), ['Score history']);
  assert.deepEqual(results('protect my account'), ['Sign-in protection']);
  assert.deepEqual(results('Which banks work with Mintea?'), ['Bank coverage']);
  assert.ok(results('add a bank account').includes('Bank connections'));
  assert.deepEqual(results('files from my old app'), ['Statement imports']);
  assert.deepEqual(results('Spent last week'), ['Weekly review']);
  assert.deepEqual(results('transfer money'), ['Transfer matching', 'Contributions']);
  assert.ok(results('track investments').includes('Portfolio allocation'));
});

test('only named sample choices round-trip through all six demo destinations', () => {
  const sample = landingSample('/preview?section=bills&basket=1&paid=music&monthly=80000');
  for (const section of ['accounts', 'activity', 'budget', 'bills', 'goal', 'report']) {
    const href = sampleStoryLink(section, sample.edits);
    assert.deepEqual(landingSample(href), { ...sample, section });
  }
  for (const href of ['/help?topic=holdings', '/privacy', '/preview?section=unknown&paid=music',
    '/preview?section=__proto__&basket=1']) {
    assert.deepEqual(landingSample(href), landingSample());
  }
});
