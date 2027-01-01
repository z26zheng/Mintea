import assert from 'node:assert/strict';
import test from 'node:test';
import { asksForSupport, featureCount, featureGuide, featureTopics, matchingFeatures } from '../apps/mintea/components/landing/featureGuide.ts';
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
  assert.deepEqual(results('How do I reset my password?'), ['Sign-in & recovery']);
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
  assert.deepEqual(results('import'), ['SimpleFIN Bridge', 'Statement imports', 'Import reminders', 'Duplicate transactions', 'Position imports']);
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
  assert.deepEqual(results('sign out everywhere'), ['Sign out other devices']);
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

test('everyday names find the intended tool without hiding more specific matches', () => {
  for (const text of ['two factor authentication', '2-factor authentication', 'two-step verification']) {
    assert.deepEqual(results(text), ['Sign-in protection'], text);
  }
  assert.deepEqual(results('Where is the log out button?'), ['Session controls']);
  assert.deepEqual(results('Where are my settings?'), results('Privacy & settings'));
  assert.deepEqual(results('saved report settings'), ['Saved reports']);
  assert.deepEqual(results('networth'), ['Balance history']);
  assert.deepEqual(results('manual banking'), ['Manual accounts']);
  assert.deepEqual(results('bank feeds'), ['Bank connections']);
  assert.deepEqual(results('expense tracker'), ['Spending trends']);
  assert.deepEqual(results('investment tracking'), ['Portfolio allocation']);
  assert.deepEqual(results('budget planner'), ['Monthly limits']);
  assert.deepEqual(results('Can I afford this?'), ['Purchase planner']);
  assert.deepEqual(results('Should I buy this?'), ['Purchase planner']);
  assert.deepEqual(results('cashflow'), ['Cash flow']);
  for (const text of ['How much is Mintea?', 'How much does it cost?', 'price']) {
    assert.deepEqual(results(text), ['Household plan'], text);
  }
  assert.deepEqual(results('cost basis'), ['Cost basis']);
  assert.ok(results('price changes').includes('Renewal history'));
});

test('complete questions lead to the same task as Help, including requests with a merchant name', () => {
  for (const [query, tool] of [
    ['Do I need a credit card?', 'Household plan'],
    ['What is included for free?', 'Household plan'],
    ['Cancel my Mintea subscription', 'Household plan'],
    ['How do I cancel my gym subscription?', 'Subscription cancellation'],
    ['Lower my internet bill', 'Bill negotiation'],
    ['Plaid alternatives', 'Bank coverage'],
    ['Can I use Mintea without a bank?', 'Manual accounts'],
    ['Import transactions without linking a bank account', 'Statement imports'],
    ['Create a category', 'Categories & tags'],
    ['Turn off email alerts', 'Alerts'],
    ['Current credit score', 'Score history'],
    ['Add a credit report review date', 'Report check-ins'],
    ['Manage SimpleFIN access', 'SimpleFIN Bridge'],
  ]) assert.deepEqual(results(query), [tool], query);
  assert.match(matchingFeatures('Do I need a credit card?')[0].tools[0][1], /without a trial or payment card/);
  assert.deepEqual(results('credit card usage'), ['Card utilization']);
  assert.deepEqual(results('cancellation guides'), ['Subscription cancellation']);
});

test('account tasks are distinct from financial entries and from one another', () => {
  for (const query of ['sign up', 'signup', 'register', 'How do I create a Mintea account?']) {
    assert.deepEqual(results(query), ['Household plan'], query);
  }
  assert.deepEqual(results('How do I get started?'), ['Manual accounts']);
  assert.deepEqual(results('signup region'), ['Profile & region']);
  assert.deepEqual(results('log off my other phone'), ['Sign out other devices']);
  assert.deepEqual(results('log off this device'), ['Session controls']);
  assert.deepEqual(results('sign out of all devices'), ['Sign out other devices']);
  assert.deepEqual(results('joint accounts'), ['Family access']);
  assert.deepEqual(results('migrate from Monarch'), ['Statement imports']);
  assert.deepEqual(results('export transactions'), ['Data exports']);
  assert.deepEqual(results('delete my data'), ['Account deletion']);
});

test('a lost phone, a local logout and getting back in lead to different guides', () => {
  for (const [topic, queries] of [
    ['other-sessions', ['remote logout', 'remote log out', 'log out lost phone', 'log off remotely', 'log out of my stolen phone',
      'Log out of all my other devices', 'Log out on my old iPhone', 'Sign me out of my lost laptop', 'Sign out on another phone']],
    ['session', ['logout', 'log off', 'log out here', 'log out this phone', 'Where is the log out button?',
      'Sign in with another account', 'Log in as a different user', 'Sign into my second Mintea account on this phone',
      'Where do I log out on my phone?', 'Log out on my iPhone', 'Log out of the Mintea app', 'Sign out of my account',
      'How do I log out on my computer?', 'Signing out while offline', 'Log off on a shared tablet',
      'Switch users on my phone', 'Switch to another account on Android', 'Log in as someone else']],
    ['sign-in', ['login', 'log in', 'sign in', 'Where is the log in button?', 'Password recovery',
      'How do I log in on my phone?', 'How do I log in to my account?', 'Mintea log in',
      'I can’t sign into my Mintea account from a new device', 'How do I log back in on Android?',
      'Sign in on a different phone', 'Google sign-in', 'Logging in to the Mintea app on my iPhone',
      'Log in to the same account from a work computer', 'Sign in on my phone with a password']],
  ]) {
    for (const query of queries) assert.deepEqual(results(query).map(tool => featureTopics[tool]), ['/help?topic=' + topic], query);
  }
  assert.match(matchingFeatures('Log out on my phone')[0].tools[0][1], /In Profile, choose Sign out or Switch account/);
  assert.match(matchingFeatures('Log out on my old phone')[0].tools[0][1], /Settings → Access/);
  assert.deepEqual(results('bank login'), ['Manual accounts']);
  assert.deepEqual(results('sign-in email'), ['Sign-in email']);
  assert.deepEqual(results('two-factor sign-in'), ['Sign-in protection']);
  assert.deepEqual(results('2-step login on my phone'), ['Sign-in protection']);
  for (const query of ['log in on an unfamiliar phone', 'log in on a library computer']) {
    assert.ok(!results(query).some(name => ['Session controls', 'Sign out other devices'].includes(name)), query);
  }
});

test('browser tabs and windows share one login unless the request names another device', () => {
  for (const query of [
    'Log out of all browser tabs here', 'Log out of all browser tabs on this device',
    'Sign out of every browser tab on this computer', 'Log off all open browser tabs in this browser',
    'Sign me out of my other browser tabs here', 'Sign out in another browser tab on this phone',
    'Log out of all browser windows here', 'Sign out in all windows on this computer',
    'Sign out of every Chrome tab here', 'Log out of all other web browser tabs here',
  ]) {
    assert.deepEqual(results(query), ['Session controls'], query);
  }
  for (const query of [
    'Log out of all browsers', 'Sign out of every browser', 'Sign out of all browser tabs on my old phone',
    'Log out of every browser tab on another computer', 'Log off all browser tabs on my lost laptop',
    'Log out of all browser tabs here and on my other devices',
    'Log out of all browser windows on my old phone', 'Log off on my other Windows laptop',
    'Sign out of all my Mintea sessions except this one',
  ]) {
    assert.deepEqual(results(query), ['Sign out other devices'], query);
  }
});

test('account actions at a bank or another service do not change the Mintea login', () => {
  for (const query of [
    'How do I log in to another account at my bank?', 'Sign in to my bank with a different account',
    'Log in to my credit union as another user', 'Sign into my bank as someone else',
    'How do I sign in to my bank with two-factor authentication?', 'Log in to my brokerage with an authenticator',
    'Log out of my bank on all devices', 'Sign out of my credit union on my lost phone',
    'Sign out of Gmail on all devices', 'Log out of Google everywhere',
    'Log out of Chase on my old phone', 'Log out of my Apple ID on my stolen phone',
  ]) {
    assert.ok(!results(query).some(name => ['Session controls', 'Sign out other devices',
      'Sign-in protection', 'Sign-in & recovery'].includes(name)), query);
  }
  assert.deepEqual(results('Sign in to Mintea with a different account'), ['Session controls']);
  assert.deepEqual(results('Sign in with two-factor authentication on my phone'), ['Sign-in protection']);
  assert.deepEqual(results('Bank login'), ['Manual accounts']);
});

test('signing into a provider account is different from using that provider for Mintea', () => {
  for (const query of [
    'Sign in to Google with a different account', 'Sign in to my Google account with two-factor authentication',
    'Log into my Apple account on my phone', 'Sign in to Apple with another account',
    'Log in to Google using my email and password', 'Sign in to Apple with Google',
    'How do I log in to another account at Google?', 'Sign in to my Apple ID with an authenticator',
  ]) assert.deepEqual(results(query), [], query);
  for (const query of ['Google sign-in', 'Sign in with Google', 'Apple login', 'Sign in using my Apple ID',
    'Use my Google account to sign in', 'Sign in to Mintea with Apple on my phone',
    'Sign me in with Google', 'Log me back in on my phone']) {
    assert.deepEqual(results(query), ['Sign-in & recovery'], query);
  }
  assert.deepEqual(results('Sign in with Google Authenticator'), ['Sign-in protection']);
});

test('switching sign-in identities leads to the account picker instructions', () => {
  for (const query of ['Sign in with a different Google account', 'Log in using my other Apple account',
    'Use another Apple ID to sign in', 'Sign in to Mintea with a second Google account',
    'How do I log in with another email address?', 'Sign in with a different email and password']) {
    assert.deepEqual(results(query), ['Session controls'], query);
  }
  for (const query of ['Log in with my existing Google account', 'Use my current Apple ID to sign in',
    'Sign in with my email and password on another phone']) {
    assert.deepEqual(results(query), ['Sign-in & recovery'], query);
  }
  assert.deepEqual(results('Sign in with a different Google Authenticator'), ['Sign-in protection']);
  for (const query of ['Sign in to a different Google account', 'Sign in to my bank with another Apple ID',
    'Sign in to Apple with a different Google account', 'Sign in to Google with my other email']) {
    assert.deepEqual(results(query), [], query);
  }
});

test('email sign-in, the sign-in email setting and the mailbox have separate meanings', () => {
  for (const query of ['Sign in with email', 'Sign in with an email and password', 'Sign in to Mintea with email',
    'Email login', 'Use my email to sign in', 'Log me in via email', 'Log in with my email address on my phone',
    'Email and password login', 'Sign in with my password and email', 'Sign in by e-mail']) {
    assert.deepEqual(results(query), ['Sign-in & recovery'], query);
  }
  assert.deepEqual(results('Sign-in email'), ['Sign-in email']);
  assert.deepEqual(results('Change my login email'), ['Sign-in email']);
  assert.deepEqual(results('Sign in to my email'), []);
  assert.deepEqual(results('Log into my email account'), []);
});

test('similar feature searches lead to the specific steps for that device or service', () => {
  for (const [topic, queries] of [
    ['/help?topic=session', ['Switch users', 'sign out', 'sign out of all tabs in this browser']],
    ['/help?topic=other-sessions', ['Sign out other devices', 'log out of every session', 'sign out everywhere except here']],
    ['/help?topic=authenticator', ['two-step verification', 'authenticator', 'MFA']],
    ['/privacy?topic=screen', ['app lock', 'Device app lock', 'Face ID', 'device PIN', 'biometrics']],
    ['/help?topic=bank', ['Plaid', 'disconnect bank']],
    ['/help?topic=simplefin', ['SimpleFIN', 'Manage SimpleFIN access', 'forget SimpleFIN Bridge']],
  ]) {
    for (const query of queries) assert.deepEqual(results(query).map(tool => featureTopics[tool]), [topic], query);
  }
  assert.match(matchingFeatures('app lock')[0].tools[0][1], /supported phone or tablet/);
  assert.match(matchingFeatures('sign out everywhere')[0].tools[0][1], /until their current access expires/);
  assert.match(matchingFeatures('SimpleFIN')[0].tools[0][1], /imports are paused/);
});

test('contact requests lead to support without taking over questions about supported features', () => {
  for (const text of ['Contact support', 'support email', 'How can I contact you?', 'customer service', 'Help', 'Mintea support']) {
    assert.equal(asksForSupport(text), true, text);
    assert.deepEqual(results(text), [], text);
  }
  for (const text of ['Do you support CSV import?', 'Do you support Plaid?', 'bank support', 'contact my bank', 'email', '']) {
    assert.equal(asksForSupport(text), false, text);
  }
  assert.deepEqual(results('Do you support Plaid?'), ['Bank connections']);
});

test('support address searches use the same vocabulary as other contact requests', () => {
  for (const query of ['support address', 'contact address', 'support email address',
    'Mintea customer service address', 'What is your support email address?']) {
    assert.equal(asksForSupport(query), true, query);
    assert.deepEqual(results(query), [], query);
  }
  for (const query of ['change my email address', 'contact my bank', 'email address']) {
    assert.equal(asksForSupport(query), false, query);
  }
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
