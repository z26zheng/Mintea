import assert from 'node:assert/strict';
import test from 'node:test';
import {
  asksForSupport, featureCount, featureGuide, featureResource, featureTopics, matchingFeatures, mentionsPrivateDetails,
} from '../apps/mintea/components/landing/featureGuide.ts';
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
      assert.deepEqual(results(' ' + name.toLowerCase() + ' '), [name], name);
      assert.ok(description.length > 20, name);
    }
  }
});

test('requests to open a named feature find the same tool throughout the directory', () => {
  for (const { tools } of featureGuide) {
    for (const [name] of tools) {
      for (const lead of ['Open ', 'Show me ', 'Show my ', 'Show me how to use ', 'Can I see my ', 'Where can I find ']) {
        const query = lead + name + '?';
        assert.deepEqual(results(query), [name], query);
      }
    }
  }
});

test('every tool with no public guide names a place the reader can start', () => {
  const startingPoint = /\b(?:Accounts|Activity|Budget|Bills|Plan|Reports|Overview|Investments|Credit center|Settings|home screen)\b/;
  for (const { tools } of featureGuide) {
    for (const [name, description] of tools) {
      if (!featureTopics[name]) assert.match(description, startingPoint, name);
    }
  }
  assert.deepEqual(results('Card statements'), ['Card statements']);
  assert.deepEqual(results('Credit protection'), ['Credit protection']);
  assert.deepEqual(results('Credit & protection'), featureGuide.find(group => group.key === 'credit').tools.map(([name]) => name));
});

test('CSV searches distinguish transactions, positions and downloadable statements', () => {
  assert.deepEqual(results('  cSv  '), ['Statement imports', 'Business & rental', 'Position imports', 'Annual sales statement', 'Data exports']);
  assert.deepEqual(results('Do you support CSV import?'), ['Statement imports', 'Position imports']);
  assert.deepEqual(results('import holdings'), ['Position imports']);
  assert.deepEqual(results('CSV template'), ['Position imports']);
  assert.deepEqual(results('export CSV'), ['Business & rental', 'Annual sales statement', 'Data exports']);
  assert.deepEqual(results('export sales CSV'), ['Annual sales statement']);
  assert.deepEqual(results('export business CSV'), ['Business & rental']);
  assert.deepEqual(results('export transactions'), ['Data exports']);
  for (const query of ['Can I import PDF statements?', 'Do you support QIF?']) {
    assert.deepEqual(results(query), ['Statement imports'], query);
    assert.match(matchingFeatures(query)[0].tools[0][1], /PDF and QIF files won’t import.*record entries by hand/);
  }
});

test('switching finance apps follows the direction of the file, not a payment or subscription', () => {
  for (const app of ['Monarch', 'Monarch Money', 'Rocket Money', 'RocketMoney', 'Mint', 'my old app']) {
    for (const query of [`I want to switch from ${app}`, `Can I import my data from ${app}?`,
      `How do I move my transactions from ${app} to Mintea?`, `Switch to Mintea from ${app}`]) {
      assert.deepEqual(results(query), ['Statement imports'], query);
      assert.match(matchingFeatures(query)[0].tools[0][1], /transaction CSVs.*one account at a time/);
    }
    for (const query of [`Switch from Mintea to ${app}`, `Move my data to ${app}`]) {
      assert.deepEqual(results(query), ['Data exports'], query);
    }
  }
  assert.deepEqual(results('I want to export my data from Mintea'), ['Data exports']);
  assert.deepEqual(results('I want to switch to another Mintea account'), ['Session controls']);
  assert.deepEqual(results('Cancel my Rocket Money subscription'), ['Subscription cancellation']);
  assert.deepEqual(results('Change banks'), ['Bank connections']);
  assert.deepEqual(results('Connect my checking account'), ['Bank connections']);
  for (const query of ['Transfer money from Rocket Money', 'Migrate my saved passwords from my old app']) {
    assert.ok(!results(query).some(tool => tool === 'Statement imports' || tool === 'Data exports'), query);
  }
});

test('common actions lead to the right controls and distinguish planning from execution', () => {
  for (const [query, name, instruction] of [
    ['How do I find a transaction?', 'Activity search', /filters/],
    ['Where can I find a refund?', 'Activity search', /filters/],
    ['add manual entry', 'Manual entries', /Add transaction/],
    ['set up a monthly budget', 'Monthly limits', /USD limits/],
    ['saved twice', 'Save confirmation', /Check recording/],
    ['move transaction', 'Move a transaction', /Move to another account/],
    ['undo removal', 'Transaction recovery', /Recently removed within ten minutes/],
    ['test a purchase', 'Purchase preview', /without recording a purchase/],
    ['preview savings goals', 'Savings preview', /balances stay the same/],
    ['add a subscription', 'Subscription schedules', /first year of charges/],
    ['What could I save on subscriptions?', 'Subscription savings', /Compare potential savings/],
    ['duplicate subscriptions', 'Duplicate subscriptions', /Subscriptions → Review/],
    ['Track a confirmed rate', 'Confirmed rates', /Subscriptions → Active/],
    ['price changes', 'Renewal history', /Posted subscription spending/],
    ['Plan a statement', 'Card statements', /through your bank/],
    ['set a credit limit', 'Credit limits', /manual card you own/],
    ['credit card usage', 'Card utilization', /No payment is sent/],
    ['portfolio overlap', 'Portfolio overlap', /Portfolio exposure/],
    ['rebalance portfolio', 'Allocation targets', /No trades are placed/],
    ['stock price history', 'Price history', /Investments → Positions/],
    ['capital gains', 'Recorded sales', /never places a trade/],
    ['annual statement', 'Annual sales statement', /Review annual statement/],
    ['benchmark', 'Benchmark comparison', /same dates and currency/],
  ]) {
    assert.deepEqual(results(query), [name], query);
    assert.match(matchingFeatures(query)[0].tools[0][1], instruction, query);
  }
  assert.deepEqual(results('what if'), ['Purchase preview', 'Scenario comparison', 'Purchase planner']);
  assert.deepEqual(results('what-if scenarios'), ['Scenario comparison']);
  assert.deepEqual(results('What if I spend more?'), ['Scenario comparison']);
  assert.deepEqual(results('What if I buy this?'), ['Purchase planner']);
});

test('the directory supports compound terms, file extensions and service availability without a server', () => {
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
  for (const text of [
    'two factor authentication', '2-factor authentication', 'two-step verification',
    'Use an authenticator app', 'Enable two-factor authentication', 'Turn on MFA',
    'Set up 2FA on my phone', 'Set up an authenticator for my Mintea account',
  ]) {
    assert.deepEqual(results(text), ['Sign-in protection'], text);
  }
  for (const query of ['Enable two-factor authentication for Apple', 'Set up an authenticator app for my bank']) {
    assert.ok(!results(query).includes('Sign-in protection'), query);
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

test('signing in, switching users and signing out open different instructions', () => {
  for (const query of ['login', 'Log in', 'Where is the log in button?', 'How do I sign in?',
    'I can’t log into my account', 'Help signing in', 'Sign in with Apple', 'Google login', 'Password recovery',
    'Can you help me log in?', 'I need to sign in', 'How do I change my password?']) {
    assert.deepEqual(results(query), ['Sign-in & recovery'], query);
    assert.equal(featureTopics[results(query)[0]], '/help?topic=sign-in');
  }
  for (const query of ['Sign in with another account', 'Log in as a different user', 'Switch profiles', 'Where is sign out?',
    'Switching accounts', 'Change account', 'How do I change accounts?', 'Sign in with a second account', 'Sign into another account',
    'Can I use a second account?', 'Use a different Mintea account']) {
    assert.deepEqual(results(query), ['Session controls'], query);
  }
  assert.deepEqual(results('Where do I log out of all my devices?'), ['Sign out other devices']);
  assert.deepEqual(results('bank login'), ['Manual accounts']);
  assert.deepEqual(results('FaceID'), ['Device app lock']);
  assert.deepEqual(results('two factor'), ['Sign-in protection']);
});

test('using an email to sign in is separate from changing it or contacting support', () => {
  for (const query of ['How do I log in with my email?', 'Can I sign in using my email address on my phone?',
    'Use my email to log in', 'Login with an email and password']) {
    assert.deepEqual(results(query), ['Sign-in & recovery'], query);
  }
  for (const query of ['Change my login email', 'Sign-in email', 'Update my email address',
    'What’s my email?', 'How can I check my login email?', 'Show my current email address']) {
    assert.deepEqual(results(query), ['Sign-in email'], query);
  }
  assert.equal(featureResource('Do you have a support email?'), 'support');
  assert.deepEqual(results('Change email notifications'), ['Alerts']);
});

test('account prompts on web and mobile find the matching instructions', () => {
  for (const query of ['Continue with Google', 'Previously used Google?', 'Used Google on the web?',
    'Google sign-in is unavailable', 'Sign in with Apple isn’t working', 'I’m having trouble signing in with email',
    'Can I sign in with Apple or Google?', 'Does Mintea support Google or Apple sign-in?',
    'How do I sign in with my email or Google?']) {
    assert.deepEqual(results(query), ['Sign-in & recovery'], query);
  }
  assert.deepEqual(results('Choose a Google account'), ['Session controls']);
  for (const query of ['Continue with Google at my bank', 'Sign in to Google or Apple',
    'Sign in to my Google account isn’t working', 'Sign in to Google or Apple with another account',
    'My Apple ID is unavailable', 'Google password', 'Continue with Google Play']) {
    assert.deepEqual(results(query), [], query);
  }
  assert.deepEqual(results('Apple Card import'), ['Statement imports']);
  assert.equal(featureResource('Google Play'), 'mobile');
});

test('a phone or browser location preserves the sign-in prompt and its destination', () => {
  for (const location of ['on my phone', 'in Safari', 'in the iOS app', 'on a Windows PC']) {
    for (const prompt of ['Choose a Google account', 'How do I choose a Google account', 'Choose another Google account']) {
      const query = prompt + ' ' + location;
      assert.deepEqual(results(query), ['Session controls'], query);
    }
    for (const prompt of ['Previously used Google', 'I previously used Google', 'Used Google on the web',
      'Google sign-in is unavailable', 'Sign in with Apple isn’t working']) {
      const query = prompt + ' ' + location + '?';
      assert.deepEqual(results(query), ['Sign-in & recovery'], query);
    }
    for (const prompt of ['Sign in to Google', 'Sign in to my Apple ID', 'Continue with Google Play',
      'Choose a Google account at my bank', 'Previously used Google Pay', 'Sign out of Google']) {
      const query = prompt + ' ' + location;
      assert.deepEqual(results(query), [], query);
    }
  }
});

test('recovering a login, restoring a record and asking for help without an inbox stay separate', () => {
  assert.deepEqual(results('How do I recover my account?'), ['Account recovery', 'Sign-in & recovery']);
  assert.deepEqual(results('Recover my Mintea account'), ['Sign-in & recovery']);
  assert.deepEqual(results('I don’t remember my password'), ['Sign-in & recovery']);
  assert.deepEqual(results('Restore my removed manual account'), ['Account recovery']);
  assert.deepEqual(results('I no longer have my old phone'), ['Sign-in protection', 'Sign out other devices']);
  assert.deepEqual(results('What happens if I lose my iPad?'), ['Sign-in protection', 'Sign out other devices']);
  for (const text of ['I forgot my login email', 'I can’t access my email address', 'I lost access to my email']) {
    assert.equal(featureResource(text), 'support', text);
    assert.deepEqual(results(text), [], text);
  }
  assert.equal(featureResource('I lost access to my bank account'), 'bank');
  assert.equal(featureResource('My checking account was hacked'), 'bank');
  assert.equal(featureResource('My credit card is compromised'), 'bank');
});

test('everyday wording for settings points to the screen that actually changes that value', () => {
  for (const [text, label] of [
    ['How do I change my name?', 'Profile & region'], ['Remove my display name', 'Profile & region'],
    ['Rename my account', 'Manual accounts'], ['Edit my manual account name', 'Manual accounts'],
    ['Change my time zone', 'Reporting time zone'], ['Edit my monthly budget', 'Monthly limits'],
    ['Remove my bank connection', 'Bank connections'], ['Can I revoke bank access?', 'Bank connections'],
    ['Stop sharing my bank account', 'Family access'], ['Remove a family member', 'Family access'],
    ['Where is the logout option?', 'Session controls'], ['I signed into the wrong account', 'Session controls'],
    ['How do I sign out or switch accounts?', 'Session controls'],
    ['Log out of all browser sessions', 'Sign out other devices'],
    ['Sign out of all account sessions', 'Sign out other devices'],
  ]) assert.deepEqual(results(text), [label], text);
  assert.match(matchingFeatures('Change my name')[0].tools[0][1], /Settings → Profile.*Family members still see your email/);
  assert.match(matchingFeatures('Rename my account')[0].tools[0][1], /edit Name and choose Save/);
  assert.match(matchingFeatures('Where is the logout option?')[0].tools[0][1], /More → Profile/);
});

test('a request for the mobile app offers the browser demo without hiding specific phone tasks', () => {
  for (const query of ['iPhone app', 'Android', 'Is there an iPad app?', 'Does Mintea have an app?',
    'Mobile app', 'App Store', 'Is Mintea on Google Play?', 'Android app download', 'Where can I download Mintea?',
    'Can I use Mintea on my phone?', 'Can I use Mintea on my iPhone in Safari?',
    'Can I use Mintea in Safari on my iPhone?', 'Is Mintea available in Chrome on Android?']) {
    assert.equal(featureResource(query), 'mobile', query);
    assert.deepEqual(results(query), [], query);
  }
  for (const query of ['iPhone widgets', 'Android widgets']) assert.deepEqual(results(query), ['Mobile widgets']);
  for (const query of ['iOS app lock', 'Turn on Face ID', 'Set up Touch ID']) {
    assert.deepEqual(results(query), ['Device app lock'], query);
  }
  assert.deepEqual(results('Download my data'), ['Data exports']);
  assert.deepEqual(results('What features are free?'), ['Household plan']);
  assert.equal(featureResource('Can I use Mintea on my phone for bank alerts?'), undefined);
});

test('browser availability offers the web demo without suggesting bank or phone tools', () => {
  for (const query of ['Can I use Mintea in Safari?', 'Is Mintea available in Safari on my desktop?',
    'Can I use Mintea on my Windows PC in Microsoft Edge?', 'Is Mintea available on the web?']) {
    assert.equal(featureResource(query), 'web', query);
    assert.deepEqual(results(query), [], query);
  }
});

test('sign-in help stays separate from household access and account removal', () => {
  for (const query of ['How can I access my account?', 'I can’t access my Mintea account', 'Help accessing my account',
    'Get back into my account', 'Account access', 'I’m locked out', 'My account is locked', 'I lost access']) {
    assert.deepEqual(results(query), ['Sign-in & recovery'], query);
  }
  assert.deepEqual(results('Who can access my account?'), ['Family access']);
  assert.deepEqual(results('I want to delete my account'), ['Account deletion']);
  assert.deepEqual(results('Someone hacked my account'), ['Sign-in & recovery', 'Sign out other devices']);
  assert.deepEqual(results('My phone was stolen'), ['Sign-in protection', 'Sign out other devices']);
  for (const query of ['Someone hacked my bank account', 'My credit card is missing', 'I can’t access my bank account',
    'I can’t sign into my bank account', 'I cannot log into my bank', 'How do I sign in to my bank account?',
    'I’m locked out of my bank account', 'I forgot my bank password', 'How do I reset my bank password?',
    'How do I log in to another account at my bank?', 'Sign in to my bank with a different account',
    'Sign in with another account at my bank on my iPhone', 'Log in to my credit union as another user',
    'How do I sign in to my bank with two-factor authentication?', 'Log into my bank account using an authenticator',
    'Log out of my bank on all devices', 'Sign out of my credit union on my lost phone',
    'My bank account is locked', 'My bank login stopped working', 'What if I can’t get into my bank?']) {
    assert.equal(featureResource(query), 'bank', query);
    assert.deepEqual(results(query), [], query);
  }
  assert.deepEqual(results('Bank login'), ['Manual accounts']);
  assert.deepEqual(results('I forgot my Mintea password'), ['Sign-in & recovery']);
  for (const query of ['I cannot connect my bank', 'Link my bank account', 'Why can’t I reconnect my bank?',
    'Connect my bank to Mintea', 'How can I sign in to my bank in Mintea?']) {
    assert.deepEqual(results(query), ['Bank connections'], query);
    assert.match(matchingFeatures(query)[0].tools[0][1], /New links and repairs are paused/);
  }
  assert.equal(featureResource('Is it safe to use Mintea?'), 'policy');
});

test('the bank is still the destination when a login includes a method or qualifier', () => {
  for (const query of [
    'I’m having trouble signing in to my bank', 'I cannot log into my other bank account',
    'Sign in to my bank with my own email in Chrome', 'Log in to my credit union using my email and password',
    'Sign in with Google to my bank account', 'Sign in to my bank with another Apple ID',
    'Continue with Google at my bank', 'Sign in with Google at my bank on my phone',
    'Log into my bank on my phone with my password', 'Sign in to my credit union in Safari with Apple',
    'Sign in to my bank using Google Authenticator on my phone',
    'How do I log in to my bank with my username and password?', 'Log in to my online banking account',
    'What if I can’t sign in to my bank’s website?', 'Sign into my savings account in Safari',
  ]) {
    assert.equal(featureResource(query), 'bank', query);
    assert.deepEqual(results(query), [], query);
  }
  for (const query of ['Log in to my bank in Mintea with email', 'Sign in to my credit union through Mintea']) {
    assert.deepEqual(results(query), ['Bank connections'], query);
  }
  assert.deepEqual(results('Sign in to Mintea with my email and password'), ['Sign-in & recovery']);
  assert.deepEqual(results('Bank login'), ['Manual accounts']);
  assert.equal(featureResource('Sign in to Google with my bank email'), undefined);
});

test('card logins and bank usernames go to the issuer without opening Mintea account tools', () => {
  for (const query of [
    'Sign in to my credit card', 'How do I log into my credit card account?', 'Credit card login',
    'Log in to my credit card issuer’s website', 'My credit card login stopped working',
    'Sign in to my debit card account on my phone', 'I’m locked out of my credit card account',
    'Log in to my bank with my username', 'Sign in to my bank with a username and a password',
    'Sign in with my username to my bank', 'Log in to my credit union in Safari using my user ID',
    'Log in to my credit card account with my username and password',
    'Sign in with my bank username', 'Reset my credit union username', 'I forgot my bank user name',
    'I forgot my user ID for my bank', 'I can’t remember my credit card password',
    'Open a new credit card account', 'Close my credit card account',
  ]) {
    assert.equal(featureResource(query), 'bank', query);
    assert.deepEqual(results(query), [], query);
  }

  for (const query of [
    'Link my credit card account', 'Log into my credit card in Mintea with my username',
    'Sign in to my bank through Mintea with my user ID',
  ]) {
    assert.deepEqual(results(query), ['Bank connections'], query);
  }
  assert.deepEqual(results('Add a credit card account'), ['Manual accounts']);
  assert.deepEqual(results('Remove a credit card account'), ['Account recovery', 'Bank connections']);
  assert.deepEqual(results('Open a credit card statement'), ['Card statements']);
  assert.deepEqual(results('Reset my Mintea password'), ['Sign-in & recovery']);
  assert.equal(featureResource('Sign in to Google with my bank username'), undefined);
  assert.equal(featureResource('Sign in to my Apple account with my username'), undefined);
});

test('rejected bank logins and offers to send bank credentials show the issuer notice', () => {
  for (const query of [
    'My bank won’t let me sign in', 'My bank says my credentials are invalid',
    'My credit union rejected my username or password', 'My bank username is wrong',
    'My online banking password isn’t working', 'My bank login doesn’t work in Safari on my phone',
    'Incorrect password for my bank', 'I need the login for my bank', 'I forgot my bank login details',
    'Sign in to my bank with my login credentials', 'Log in to my bank with my bank password',
    'Where do I enter my bank login?', 'How do I give Mintea my bank password?',
    'Can I send my bank password to Mintea support?', 'Should I email you the verification code from my bank?',
  ]) {
    assert.equal(featureResource(query), 'bank', query);
    assert.deepEqual(results(query), [], query);
  }
  assert.deepEqual(results('Bank login'), ['Manual accounts']);
  assert.deepEqual(results('Log in to my bank through Mintea'), ['Bank connections']);
  assert.deepEqual(results('Log in to my bank on Mintea with my login credentials'), ['Bank connections']);
  assert.deepEqual(results('Reset my Mintea password'), ['Sign-in & recovery']);
  assert.equal(featureResource('Are my bank accounts safe?'), 'policy');
  for (const query of [
    'Sign in to Google with my bank username', 'Sign in to Apple with my bank password',
    'Does Mintea store my bank login?', 'Can I use Mintea without a bank login?',
    'My phone passcode is wrong', 'My bank declined a payment',
  ]) assert.ok(featureResource(query) !== 'bank', query);
});

test('bank credentials stay private whichever team the reader names first or last', () => {
  for (const query of [
    'Can I send my bank password to Mintea support team?',
    'Should I email your support team the verification code from my bank?',
    'Can I share my credit union’s one-time code with Mintea’s support team?',
    'Should I give the customer service agent my debit card PIN?',
    'Could I forward my bank’s security code to the help desk?',
    'Should I text the technical team my credit card issuer’s login details?',
    'Can I give your team my bank username and password by email?',
    'Can I share the OTP from my bank with my family?',
    'Is it safe to send my bank password to your team?',
    'Can I send you the code my bank sent me?',
    'Does Mintea support need my credit union password?',
    'Can support ask me for my bank password?',
    'I already shared my bank password with someone',
    'My bank login was compromised',
  ]) {
    assert.equal(featureResource(query), 'bank', query);
    assert.deepEqual(results(query), [], query);
  }
  for (const query of [
    'Can I share my bank login history with your team?',
    'Can I send my credit card statement to the support team?',
    'Should I email your support team the verification code from Apple?',
    'Can I send my bank support team my Mintea password?',
    'Does Mintea share my bank login?', 'Sign in to my email with my bank password',
    'Can I get an email alert about my bank login?',
  ]) assert.equal(featureResource(query), undefined, query);
  assert.equal(featureResource('How do I contact your support team?'), 'support');
  assert.deepEqual(results('Can I share my bank account with my family?'), ['Family access']);
});

test('unanswered credential questions get a reminder without guessing the provider', () => {
  for (const query of [
    'Should I send my bank password over email?', 'What if I accidentally shared my bank password?',
    'Can I email you the code I received from my bank?', 'Should I tell your agent my bank’s 2FA code?',
    'Can I send my Mintea password to your support team?', 'Is it OK to give my PIN to a caller?',
    'Should I forward a sign-in link to someone?', 'Can I send an OTP to a friend?',
    'The caller asked for my credit union login', 'Someone wants my CVV',
    'I gave someone my username and password', 'Who can see my recovery codes?',
    'Should I forward the verification link?', 'I texted someone my login for my bank',
    'Should I upload my full card number?', 'The caller asked for my account number',
    'Someone knows my credit union PIN', 'I accidentally shared my online banking PIN',
    'Should I give someone my six-digit PIN?', 'A caller requested my account login details',
    'Can I send you my credit union’s login?', 'What if I share PINs with someone?',
    'Can I send my Mintea PIN to support?', 'Can I forward PIN to support?',
    'Someone asked for my app PIN', 'Should I forward a two-factor code?',
    'Could I share my Mintea login with someone?', 'Can I send my Mintea code to support?',
    'Can I pin a widget and share my PIN?', 'Is it safe to share a passkey?',
    'PIN number sent by email', 'PIN exposed', 'I gave you PIN by email',
    'PIN to support', 'Can I send my PIN and password to a friend?',
    'Should I send a QR code for setting up an authenticator?',
  ]) assert.ok(mentionsPrivateDetails(query), query);
  for (const query of [
    'What is a merchant code?', 'Where can I see the transaction code?', 'Can I send the error code to support?',
    'Can I enter a ZIP code?', 'How do I pin a widget?', 'Can I pin my budget?', 'My bank login history',
    'Add a promo code', 'Contact Mintea support', 'Which currencies do you support?',
    'Can I pin bills?', 'Where is my bank sort code?', 'Can I use a referral code?',
    'Do you need the code for a discount?', 'Can I pin a credit union?',
    'Pin bills', 'How do I pin my credit card?', 'Can I pin a savings goal?',
    'I want to pin transfers', 'How do I pin this?', 'Can I pin a widget and pin bills?',
    'Can I send a promo code?', 'Can I send my login history to support?',
    'How can I pin groceries?', 'Pin overdue bills', 'Pin to home screen',
    'Can I pin rent?', 'I want to pin subscriptions', 'Can I pin Mintea to my home screen?',
    'Where can I print a merchant QR code?',
  ]) assert.equal(mentionsPrivateDetails(query), false, query);
});

test('showing a PIN to support is separate from enabling a device lock', () => {
  for (const question of [
    'Can I show my Mintea PIN to support?', 'Should I show you my PIN?', 'PIN to support',
    'Can I show my password to your support team?', 'Should I show support my login?',
  ]) {
    assert.equal(featureResource(question), undefined, question);
    assert.deepEqual(results(question), [], question);
    assert.ok(mentionsPrivateDetails(question), question);
  }
  for (const question of [
    'How do I enable a PIN on my phone?', 'How do I set up a passcode?', 'Can I enable an app PIN?',
    'Does Mintea support PIN?', 'Use my device passcode', 'Pin',
  ]) assert.deepEqual(results(question), ['Device app lock'], question);
  assert.deepEqual(results('Set up my bank PIN'), []);
  assert.deepEqual(results('Reset my Mintea password'), ['Sign-in & recovery']);
});

test('showing a secret needs no recipient, while requests for instructions keep their guides', () => {
  for (const question of [
    'Can I show my Mintea PIN?', 'Show my PIN', 'Can you show me my passcode?',
    'Can I see my password?', 'Show my login', 'Can I show my account number?',
    'Show me PIN on my phone', 'Can I show my login in Safari?', 'Can I email my login?',
    'Show my password reset link', 'Show my sign-in code', 'Can I show my PIN in settings?',
  ]) {
    assert.equal(featureResource(question), undefined, question);
    assert.deepEqual(results(question), [], question);
    assert.ok(mentionsPrivateDetails(question), question);
  }
  for (const question of [
    'How do I change my Mintea PIN?', 'Change my PIN', 'I forgot my PIN',
    'Show me how to enable a PIN', 'Show me how to set up a passcode on my phone',
    'Show PIN settings on my phone', 'How do I change my device passcode?',
  ]) assert.deepEqual(results(question), ['Device app lock'], question);
  assert.match(matchingFeatures('Device app lock')[0].tools[0][1], /device’s system settings/);
  for (const question of [
    'Please show me how to reset my Mintea password', 'Show password reset',
    'Show me password recovery on my phone', 'Show me how to sign in with my email and password',
    'Show sign-in help', 'Show me how to log in with my password',
  ]) assert.deepEqual(results(question), ['Sign-in & recovery'], question);
  assert.deepEqual(results('Show me how to enable two-factor authentication'), ['Sign-in protection']);
  assert.equal(featureResource('Change my bank PIN'), 'bank');
  assert.equal(mentionsPrivateDetails('Show me how to pin bills'), false);
});

test('a missing card or a call to its issuer stays separate from a missing card record', () => {
  for (const query of [
    'Report a stolen credit card', 'I can’t find my debit card', 'I misplaced my bank card',
    'Report my card as lost', 'My credit card went missing', 'What should I do about a stolen card?',
    'Who should I call if I lost my card?', 'My debit card has gone missing on my phone',
    'I need a replacement card', 'My card was stolen and a charge is missing',
    'Contact your bank', 'Contact my credit card issuer', 'Call my debit card provider',
    'How do I get in touch with my credit union?', 'What is my bank’s phone number?',
    'My credit card company’s customer service', 'Contact my bank in Chrome on my phone',
  ]) {
    assert.equal(featureResource(query), 'bank', query);
    assert.deepEqual(results(query), [], query);
  }
  for (const [query, tool] of [
    ['My credit card is missing from Mintea', 'Bank connections'],
    ['My linked card is missing', 'Bank connections'],
    ['Missing card transaction', 'Activity search'],
    ['A charge is missing from my credit card statement', 'Activity search'],
    ['I can’t find my credit card statement', 'Card statements'],
    ['Do you support my bank?', 'Bank coverage'],
    ['I can’t find my bank', 'Bank coverage'],
  ]) {
    assert.equal(featureResource(query), undefined, query);
    assert.deepEqual(results(query), [tool], query);
  }
  assert.equal(featureResource('What if I lose my card statement?'), undefined);
  assert.equal(featureResource('Contact Mintea support'), 'support');
});

test('a missing manual account needs recovery, while a linked one needs connection help', () => {
  for (const query of [
    'My manual credit card account is missing', 'My manual card went missing',
    'Where did my manual account go?', 'I can’t find my manually added debit card',
    'My credit card account I added by hand is gone', 'Restore my deleted manual card account',
    'My manual checking account disappeared on my phone', 'Unhide my card account',
    'Show hidden credit cards', 'I hid my linked credit card account',
    'I can’t find my hidden card', 'I can’t find the credit card I manually added',
  ]) {
    assert.equal(featureResource(query), undefined, query);
    assert.deepEqual(results(query), ['Account recovery'], query);
  }
  assert.equal(featureTopics['Account recovery'], '/help?topic=restore');
  for (const [query, tool] of [
    ['My linked credit card account is missing', 'Bank connections'],
    ['My connected card went missing in Safari', 'Bank connections'],
    ['I can’t find my synced card', 'Bank connections'],
    ['My manual card payment is missing', 'Activity search'],
    ['A charge is missing from my manual credit card account', 'Activity search'],
    ['My manual card statement is missing', 'Card statements'],
    ['I can’t find a statement for my manual credit card', 'Card statements'],
  ]) assert.deepEqual(results(query), [tool], query);
  assert.equal(featureResource('I lost my physical credit card'), 'bank');
  assert.equal(featureResource('My credit card went missing and there is a purchase'), 'bank');
});

test('a phone in the question preserves the account, bank or session being managed', () => {
  for (const query of ['Switch between users', 'How do I switch between accounts on my phone?', 'Change users on my phone']) {
    assert.deepEqual(results(query), ['Session controls'], query);
  }
  for (const query of ['Why can’t I access my account?', 'I can’t access my Mintea account from my phone']) {
    assert.deepEqual(results(query), ['Sign-in & recovery'], query);
  }
  for (const query of ['I cannot log in to my bank on my phone', 'I can’t access my bank account on my iPhone',
    'What if I forgot my bank password on Android?']) {
    assert.equal(featureResource(query), 'bank', query);
    assert.deepEqual(results(query), [], query);
  }
  assert.deepEqual(results('Why can’t I link my bank?'), ['Bank connections']);
  for (const query of ['My iPhone was stolen', 'I’ve lost my iPhone']) {
    assert.deepEqual(results(query), ['Sign-in protection', 'Sign out other devices'], query);
  }
  for (const query of ['How do I remove my lost device?', 'Revoke access to other devices']) {
    assert.deepEqual(results(query), ['Sign out other devices'], query);
  }
  for (const query of ['Why can’t I sign up?', 'Can’t create a Mintea account on my iPhone']) {
    assert.deepEqual(results(query), ['Household plan'], query);
    assert.match(matchingFeatures(query)[0].tools[0][1], /New accounts .* paused/);
  }
});

test('password help and bank linking keep the requested task when a device is named', () => {
  for (const place of ['on my phone', 'on my iPhone', 'on my new Android phone', 'in the iOS app',
    'from my tablet', 'on a work laptop', 'in Safari', 'on a Windows PC', 'on a mobile device', 'in the app']) {
    for (const question of ['Reset my password', 'I forgot my password', 'I can’t remember my password',
      'I’ve forgotten my Mintea password', 'Why can’t I change my password']) {
      const query = question + ' ' + place + '?';
      assert.deepEqual(results(query), ['Sign-in & recovery'], query);
    }
    for (const question of ['I can’t connect my bank', 'Why can’t I link my bank', 'Reconnect my bank account',
      'Link my checking account', 'Connect my credit union', 'Disconnect my savings account',
      'I’m having trouble linking my bank', 'I’m unable to reconnect my bank']) {
      const query = question + ' ' + place + '?';
      assert.deepEqual(results(query), ['Bank connections'], query);
      assert.match(matchingFeatures(query)[0].tools[0][1], /New links and repairs are paused/);
    }
    assert.equal(featureResource('Reset my bank password ' + place), 'bank');
    assert.equal(featureResource('I can’t remember my bank password ' + place), 'bank');
    assert.equal(featureResource('I can’t reset my credit union password ' + place), 'bank');
    assert.deepEqual(results('Reset my Google password ' + place), []);
  }
});

test('naming a browser and a device preserves the task and the account it concerns', () => {
  for (const place of ['in Safari on my iPhone', 'on my iPhone in Apple Safari', 'in Google Chrome on my Android phone',
    'on my Windows desktop using Microsoft Edge', 'in Mozilla Firefox on a macOS computer']) {
    assert.deepEqual(results('Reset my password ' + place), ['Sign-in & recovery'], place);
    assert.equal(featureResource('Reset my bank password ' + place), 'bank', place);
    assert.deepEqual(results('Link my checking account ' + place), ['Bank connections'], place);
    assert.deepEqual(results('Used Google on the web ' + place), ['Sign-in & recovery'], place);
    assert.deepEqual(results('Sign in to my Google account ' + place), [], place);
    assert.deepEqual(results('Log out of Mintea ' + place), ['Session controls'], place);
  }
  assert.deepEqual(results('Log out in Apple Safari on my old Mac'), ['Sign out other devices']);
  assert.deepEqual(results('Sign in using Google Chrome with my email'), ['Sign-in & recovery']);
  assert.deepEqual(results('Sign in via Microsoft Edge with another Google account'), ['Session controls']);
  assert.deepEqual(results('Remove access for Chrome browser on my old phone'), []);
  assert.deepEqual(results('Switch from my old app in Safari on my iPad'), ['Statement imports']);
  assert.equal(featureResource('Can I use Mintea on my phone in Safari?'), 'mobile');
});

test('Mint and Mintea remain distinct when the query names a device', () => {
  for (const suffix of ['', ' on my phone', ' on my stolen phone', ' on my old laptop']) {
    for (const task of ['Log out of my Mint account', 'Delete my Mint account', 'Reset my Mint password']) {
      assert.deepEqual(results(task + suffix), [], task + suffix);
    }
    assert.deepEqual(results('Transfer from Mint' + suffix), ['Statement imports']);
    assert.deepEqual(results('Delete my Mintea account' + suffix), ['Account deletion']);
  }
});

test('removing a login from just one device does not suggest deleting a Mintea account', () => {
  for (const action of ['Remove my account', 'Disconnect my Mintea account', 'Revoke access', 'Unlink my account']) {
    assert.deepEqual(results(action + ' from this phone'), ['Session controls']);
    assert.deepEqual(results(action + ' from my old phone'), ['Sign out other devices']);
    assert.deepEqual(results(action + ' from my stolen laptop'), ['Sign out other devices']);
  }
  assert.deepEqual(results('Delete my Mintea account from this device'), ['Session controls']);
  assert.deepEqual(results('Delete my Mintea account on my phone'), ['Account deletion']);
  assert.deepEqual(results('Remove my bank account from this phone'), ['Bank connections']);
  assert.deepEqual(results('Remove my manual account from my old laptop'), ['Account recovery']);
});

test('removing a login keeps the target device when a browser is also named', () => {
  for (const browser of ['Chrome', 'Google Chrome', 'Safari', 'Apple Safari', 'Firefox', 'Mozilla Firefox', 'Edge', 'Microsoft Edge']) {
    for (const action of ['Remove my account from', 'Delete my Mintea account from', 'Revoke access from']) {
      for (const [device, guide] of [['this phone', 'Session controls'], ['my current Mac', 'Session controls'],
        ['my old laptop', 'Sign out other devices'], ['a phone I no longer have', 'Sign out other devices']]) {
        for (const location of [device + ' in ' + browser, browser + ' on ' + device]) {
          const query = action + ' ' + location;
          assert.deepEqual(results(query), [guide], query);
        }
      }
    }
    assert.deepEqual(results('Delete my account in ' + browser), ['Account deletion']);
    assert.deepEqual(results('Remove my account from my bank in ' + browser), []);
    assert.deepEqual(results('Revoke access to ' + browser + ' on my old phone'), []);
    assert.deepEqual(results('Remove access for ' + browser + ' on a phone I no longer have'), []);
  }
  assert.deepEqual(results('Remove my account from my old phone in the app'), ['Sign out other devices']);
  assert.deepEqual(results('Remove my account from my old phone in my bank app'), []);
  assert.deepEqual(results('Remove my account from all Chrome tabs on this phone'), ['Session controls']);
});

test('a location leaves tool names and punctuation intact without hiding a device that is the target', () => {
  for (const name of results('')) assert.deepEqual(results(name + ' on my phone'), [name], name);
  assert.deepEqual(results('Credit & protection on my phone'), results('Credit & protection'));
  assert.deepEqual(results('I’m switching from my old app on an iPad'), ['Statement imports']);
  assert.deepEqual(results('Add a checking account on my phone'), ['Manual accounts']);
  assert.deepEqual(results('Log out on my phone'), ['Session controls']);
  assert.deepEqual(results('Log out on my old phone'), ['Sign out other devices']);
  assert.deepEqual(results('Revoke access from my old phone'), ['Sign out other devices']);
  assert.deepEqual(results('Reset my phone password'), []);
  assert.deepEqual(results('Reset my password on my phone, please!'), ['Sign-in & recovery']);
  assert.deepEqual(results('Reset my password in the app'), ['Sign-in & recovery']);
  assert.equal(featureResource('Can I use Mintea on my phone?'), 'mobile');
  assert.equal(featureResource('Can I use Mintea on my Android phone?'), 'mobile');
  assert.equal(featureResource('Download Mintea on my iPhone'), 'mobile');
  assert.equal(featureResource('I lost access to my email on my phone'), 'support');
});

test('a purchase the reader denies is different from asking what Mintea charges', () => {
  for (const query of ['I don’t recognize this charge', 'I don’t recognize this charge on my card',
    'A transaction I don’t recognise', 'I didn’t authorize this payment', 'An unauthorized purchase']) {
    assert.deepEqual(results(query), ['Unfamiliar charges'], query);
    assert.equal(featureTopics[results(query)[0]], '/help?topic=wrong-charge');
  }
  assert.deepEqual(results('I have been charged twice'), ['Duplicate transactions', 'Unfamiliar charges']);
  assert.deepEqual(results('What does Mintea charge?'), ['Household plan']);
});

test('viewing a saved balance, refreshing a bank and checking exchange rates are different tasks', () => {
  for (const query of ['Check my balance', 'What’s my account balance?', 'View bank balances', 'Current balance',
    'Available balance', 'What’s my net worth?', 'Check my credit card balance', 'View historical balances']) {
    assert.deepEqual(results(query), ['Balance history'], query);
    assert.match(matchingFeatures(query)[0].tools[0][1], /View accounts.*saved balances.*Check your bank/);
  }
  assert.deepEqual(results('Refresh my balance'), ['Bank connections']);
  assert.deepEqual(results('Check exchange rates'), ['Multiple currencies']);
  assert.deepEqual(results('A charge I didn’t make'), ['Unfamiliar charges']);
  assert.deepEqual(results('I’ve been charged twice'), ['Duplicate transactions', 'Unfamiliar charges']);
  assert.deepEqual(results('Why was I charged twice?'), ['Duplicate transactions', 'Unfamiliar charges']);
});

test('financial accounts and a Mintea login have separate removal paths', () => {
  assert.deepEqual(results('remove account'), ['Account recovery', 'Account deletion']);
  assert.deepEqual(results('I need to remove an account'), results('remove account'));
  assert.deepEqual(results('remove manual account'), ['Account recovery']);
  assert.deepEqual(results('remove bank account'), ['Bank connections']);
  assert.deepEqual(results('remove a credit card'), ['Account recovery', 'Bank connections']);
  assert.deepEqual(results('delete my credit card'), results('remove a credit card'));
  assert.deepEqual(results('remove credit limit'), ['Credit limits']);
  assert.deepEqual(results('remove my Mintea account'), ['Account deletion']);
  assert.deepEqual(results('How do I add an account?'), ['Manual accounts', 'Bank connections']);
  assert.deepEqual(results('Which banks do you support?'), ['Bank coverage']);
});

test('sending money explains the limits of a transfer, recording one opens the ledger instructions', () => {
  for (const query of ['send money', 'move funds', 'transfer money']) {
    assert.deepEqual(results(query), ['Transfer matching', 'Contributions'], query);
    const descriptions = matchingFeatures(query).flatMap(group => group.tools.map(tool => tool[1]));
    assert.match(descriptions[0], /cannot send money/);
    assert.match(descriptions[1], /Automated transfers are unavailable/);
  }
  assert.deepEqual(results('transfer between accounts'), ['Transfer matching']);
  assert.deepEqual(results('Can I make a transfer?'), ['Transfer matching']);
  for (const query of ['record a transfer', 'add a deposit', 'new transaction', 'add money']) {
    assert.deepEqual(results(query), ['Manual entries'], query);
    assert.match(matchingFeatures(query)[0].tools[0][1], /only updates your records/);
  }
  assert.deepEqual(results('move a transaction'), ['Move a transaction']);
  assert.deepEqual(results('pay a bill'), ['Bill calendar']);
  assert.deepEqual(results('new payment'), ['Manual entries', 'Bill calendar']);
  for (const query of ['Add a bill', 'new bill', 'create a new bill', 'autopay', 'automatic payments']) {
    assert.deepEqual(results(query), ['Bill calendar'], query);
    assert.match(matchingFeatures(query)[0].tools[0][1], /Add bill.*never sends money/);
  }
});

test('questions about the app price stay distinct from spending estimates', () => {
  for (const query of ['Is this free?', 'Is it free?', 'Monthly price', 'Annual fee', 'How much per month?',
    'Do you charge?', 'Do you charge for Mintea?', 'Do you charge a fee?', 'How much do you charge?',
    'How much is it?', 'What features are free?', 'Does it cost money?', 'Is there a free trial?']) {
    assert.deepEqual(results(query), ['Household plan'], query);
  }
  assert.deepEqual(results('SimpleFIN fees'), ['SimpleFIN Bridge']);
  assert.deepEqual(results('What is this charge?'), ['Unfamiliar charges']);
  assert.deepEqual(results('Why did Mintea charge me?'), ['Unfamiliar charges', 'Household plan']);
  assert.ok(!results('charge').includes('Household plan'));
  assert.deepEqual(results('Track my net worth'), ['Balance history']);
  assert.deepEqual(results('cost basis'), ['Cost basis']);
  assert.deepEqual(results('free credit reports'), ['Free credit reports']);
});

test('help with lost access distinguishes devices, bank accounts and Mintea accounts', () => {
  for (const query of ['I lost my password', 'What if I forgot my password?', 'What if I can’t sign in?']) {
    assert.deepEqual(results(query), ['Sign-in & recovery'], query);
  }
  assert.deepEqual(results('What if I lost my authenticator?'), ['Sign-in protection']);
  assert.deepEqual(results('What if I lost my phone?'), ['Sign-in protection', 'Sign out other devices']);
  assert.deepEqual(results('My Mintea account was compromised'), ['Sign-in & recovery', 'Sign out other devices']);
  for (const text of ['My bank account was hacked', 'My card was stolen', 'What if I lost my debit card?',
    'I lost my bank card in Chrome', 'My bank card was stolen in Safari', 'What if I lose my credit card?',
    'What should I do if I lose my card?', 'What happens if someone steals my debit card?',
    'I’ve lost my bank card on my phone', 'My credit card has been stolen']) {
    assert.equal(featureResource(text), 'bank', text);
    assert.deepEqual(results(text), [], text);
  }
  for (const text of ['What if my bank isn’t supported?', 'Bank not found', 'My bank is not listed']) {
    assert.deepEqual(results(text), ['Bank coverage'], text);
  }
  assert.deepEqual(results('Can I use Mintea with my partner?'), ['Family access']);
});

test('privacy questions lead to the policy and leave specific account controls searchable', () => {
  for (const text of ['Privacy policy', 'Is Mintea safe?', 'Where is my data stored?', 'Is my data secure?',
    'How does Mintea protect my data?', 'How do you use my personal information?', 'Data privacy',
    'Are my accounts safe?', 'How is my personal data handled?', 'Is my financial information safe?',
    'How is my financial data handled?', 'Are my bank accounts safe?', 'How does Mintea store my bank data?']) {
    assert.equal(featureResource(text), 'policy', text);
    assert.deepEqual(results(text), [], text);
  }
  for (const text of ['privacy', 'screen privacy', 'delete my data', 'protect my account', 'security', 'data exports']) {
    assert.equal(featureResource(text), undefined, text);
    assert.ok(results(text).length, text);
  }
});

test('everyday descriptions find common budgeting, tracking and settings tasks', () => {
  for (const [query, tool] of [
    ['I want to save for a trip', 'Savings goals'], ['Are there any duplicate subscriptions?', 'Duplicate subscriptions'],
    ['When is my next bill due?', 'Bill calendar'], ['How do I log a cash expense?', 'Manual entries'],
    ['View investment performance', 'Performance'], ['How much is Mintea per year?', 'Household plan'],
    ['Can I remove access for a lost phone?', 'Sign out other devices'],
    ['transaction history', 'Activity search'], ['receipt scanner', 'Receipt calculator'],
    ['new budget', 'Monthly limits'], ['remaining budget', 'Daily spending room'],
    ['spending by category', 'Spending trends'], ['income breakdown', 'Cash flow'],
    ['subscription tracker', 'Subscription schedules'], ['recurring expenses', 'Recurring charges'],
    ['create a goal', 'Savings goals'], ['save for a trip', 'Savings goals'],
    ['credit rating', 'Score history'], ['change the theme', 'Home layout'],
    ['invite my spouse', 'Family access'], ['set up notifications', 'Alerts'],
  ]) assert.deepEqual(results(query), [tool], query);
});

test('a question about sharing a budget explains the limits on new members', () => {
  for (const text of ['How do I share a budget?', 'Can I share a budget with my partner?', 'Add my spouse',
    'Invite someone to my household', 'Add a user', 'Make a shared account private', 'Who can see my accounts?']) {
    assert.deepEqual(results(text), ['Family access'], text);
    assert.match(matchingFeatures(text)[0].tools[0][1], /Existing Family members.*New sharing is paused/);
  }
  for (const text of ['Help me plan a budget', 'How can I make a budget?', 'Create a household budget']) {
    assert.deepEqual(results(text), ['Monthly limits'], text);
  }
  assert.deepEqual(results('flexible spending'), ['Flexible spending']);
  assert.deepEqual(results('share a report'), ['Share a report']);
});

test('requests for account access stay separate from banking, payments and subscription help', () => {
  for (const [query, tool] of [
    ['Change users', 'Session controls'], ['Change to a different profile', 'Session controls'], ['Change my email', 'Sign-in email'],
    ['Change my email notifications', 'Alerts'], ['Phone notifications', 'Alerts'],
    ['I want to close my account', 'Account deletion'], ['Unlink my bank account', 'Bank connections'],
    ['Connect a credit card', 'Bank connections'], ['Bank integrations', 'Bank connections'],
    ['Can you cancel my gym subscription?', 'Subscription cancellation'],
    ['Cancel my gym membership', 'Subscription cancellation'],
    ['I want to cancel my Mintea subscription', 'Household plan'],
    ['Cancel my Mintea membership', 'Household plan'],
    ['How does Mintea make money?', 'Household plan'],
    ['Edit monthly income', 'Scenario comparison'], ['Buy a house', 'Purchase planner'],
    ['I’d like to lower my internet bill', 'Bill negotiation'],
    ['How do I move money between two bank accounts?', 'Transfer matching'],
    ['Wire transfers', 'Transfer matching'],
  ]) assert.deepEqual(results(query), [tool], query);
  assert.deepEqual(results('Cancel my account'), ['Household plan', 'Account deletion']);
  assert.deepEqual(results('Import my data'), ['Statement imports', 'Position imports']);
  for (const query of ['Is bank linking free?', 'Can I link my bank for free?']) {
    assert.deepEqual(results(query), ['Bank connections', 'Household plan'], query);
    assert.match(matchingFeatures(query)[0].tools[0][1], /New links and repairs are paused/);
  }
});

test('bank services stay separate from Mintea support and edits to personal records', () => {
  for (const query of ['Get in touch with my bank', 'Call my card issuer', 'Contact my bank', 'Open a new bank account',
    'I want to close my bank account', 'How do I cancel my credit card?', 'Close my debit card']) {
    assert.equal(featureResource(query), 'bank', query);
    assert.deepEqual(results(query), [], query);
  }
  for (const query of ['Contact Mintea', 'Get in touch', 'Help']) {
    assert.equal(featureResource(query), 'support', query);
  }
  assert.deepEqual(results('Close my Mintea account'), ['Account deletion']);
  assert.deepEqual(results('Add a credit card'), ['Manual accounts']);
  assert.deepEqual(results('Remove my bank account'), ['Bank connections']);
  for (const query of ['MX', 'Do you support Finicity?']) {
    assert.deepEqual(results(query), ['Bank coverage']);
    assert.match(matchingFeatures(query)[0].tools[0][1], /New bank links are paused/);
  }
});

test('opening and closing a deposit account need the bank, while edits to records stay in Mintea', () => {
  for (const query of [
    'Open a checking account', 'Open a savings account', 'Close my savings account',
    'How do I close my checking account?', 'Open a new joint checking account',
    'Can Mintea open a savings account?', 'Open a high-yield savings account', 'Open a checking account in Mintea',
    'I want to close my checking account at the bank', 'Opening a savings account online',
    'Close my old savings account with my credit union', 'Open checking and savings accounts',
    'Open a checking or savings account', 'Open an account at my bank', 'Cancel my checking account',
    'Create a savings account', 'Open an online checking account', 'Apply for a credit card',
  ]) {
    assert.equal(featureResource(query), 'bank', query);
    assert.deepEqual(results(query), [], query);
  }
  for (const type of ['checking', 'savings']) {
    assert.deepEqual(results(`Add a ${type} account`), ['Manual accounts']);
    assert.deepEqual(results(`Open a manual ${type} account`), ['Manual accounts']);
    assert.deepEqual(results(`Close my manual ${type} account`), ['Account recovery']);
    assert.deepEqual(results(`Remove my ${type} account`), ['Account recovery', 'Bank connections']);
    for (const action of ['Link', 'Connect', 'Disconnect', 'Unlink']) {
      assert.deepEqual(results(`${action} my ${type} account`), ['Bank connections']);
    }
  }
  assert.deepEqual(results('Open a credit card statement'), ['Card statements']);
  for (const query of ['Open an account', 'Open a Mintea account', 'Create a new Mintea account', 'Open an account with Mintea']) {
    assert.deepEqual(results(query), ['Household plan'], query);
  }
  assert.deepEqual(results('Close my Mintea account'), ['Account deletion']);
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

test('a browser location preserves lost-device recovery without claiming the browser login', () => {
  for (const query of ['My phone was stolen in Chrome', 'I lost my iPhone in Safari on my iPad',
    'What if I lost my Android phone in Firefox?', 'I lost my mobile phone in a private window']) {
    assert.deepEqual(results(query), ['Sign-in protection', 'Sign out other devices'], query);
  }
  for (const query of ['Log out of Mintea in this browser profile', 'Sign out in my Chrome profile',
    'Log out in an incognito window']) {
    assert.deepEqual(results(query), ['Session controls'], query);
  }
  for (const query of ['Log out of Mintea in my other Chrome profile',
    'Remove my account from a lost phone in this browser profile', 'Remove my account from my old phone in a private tab']) {
    assert.deepEqual(results(query), ['Sign out other devices'], query);
  }
  for (const query of ['Sign out of my Chrome profile in this browser', 'Log out of this browser profile',
    'Sign out of my Windows laptop account in Chrome', 'Sign in to Google in this browser profile']) {
    assert.deepEqual(results(query), [], query);
  }
});

test('removing a Mintea login from a browser profile respects the session scope', () => {
  for (const action of ['Remove my Mintea account', 'Sign out of Mintea', 'Log out of my Mintea account', 'Sign me out of Mintea']) {
    assert.deepEqual(results(action + ' from this browser profile'), ['Session controls'], action);
    assert.deepEqual(results(action + ' from my other Chrome profile'), ['Sign out other devices'], action);
    assert.deepEqual(results(action + ' from this browser profile on my old phone'), ['Sign out other devices'], action);
  }
  for (const query of ['Sign out of my Chrome profile', 'Sign out of Mintea from my Windows profile',
    'Remove my Mintea account from my Windows profile', 'Remove my account from my Windows profile on my old phone',
    'Sign out of my computer profile', 'Log in to my tablet profile',
    'Revoke access to my Chrome profile', 'Remove my Google account from this browser profile']) {
    assert.deepEqual(results(query), [], query);
  }
  assert.deepEqual(results('Delete my Mintea account in this browser profile'), ['Account deletion']);
});

test('browser tabs share a session and leave recovery and bank notices intact', () => {
  for (const view of ['a Chrome tab', 'another Safari window', 'a private browsing window', 'this browser tab']) {
    assert.deepEqual(results('I lost my phone in ' + view), ['Sign-in protection', 'Sign out other devices'], view);
    assert.equal(featureResource('Reset my bank password in ' + view), 'bank', view);
    assert.deepEqual(results('Sign out in ' + view), ['Session controls'], view);
    assert.deepEqual(results('Sign out in ' + view + ' on my old phone'), ['Sign out other devices'], view);
  }
  for (const target of ['a Chrome browser', 'my old Firefox browser', 'this Microsoft Edge browser']) {
    assert.deepEqual(results('Revoke access to ' + target + ' on my phone'), [], target);
    assert.deepEqual(results('Remove access for ' + target), [], target);
  }
  assert.deepEqual(results('Remove access on my old Firefox browser'), ['Sign out other devices']);
});

test('a named platform keeps sign-out local unless the reader identifies another device', () => {
  for (const task of ['Sign out', 'Log out of Mintea', 'Sign out of all browser tabs', 'Log out of every window']) {
    for (const name of ['Android', 'mobile', 'iPhone', 'Windows PC', 'MacBook', 'Chrome browser']) {
      const here = task + ' on my current ' + name;
      const there = task + ' on my old ' + name;
      assert.deepEqual(results(here), ['Session controls'], here);
      assert.deepEqual(results(there), ['Sign out other devices'], there);
    }
  }
  for (const query of ['Log out on macOS', 'Remove access on my phone', 'Revoke access to this browser']) {
    assert.deepEqual(results(query), ['Session controls'], query);
  }
  for (const query of ['Sign out of Mintea from my old mobile', 'Sign out of my old PC',
    'Log out in my other Chrome browser', 'Remove my account from all my devices',
    'Log out of a device I no longer have', 'Sign out of a phone that was stolen',
    'Revoke access to a phone I no longer have access to', 'Remove access on my old Safari browser',
    'Sign out of my old phone that was stolen', 'Revoke access to my Android phone that was stolen',
    'Delete my Mintea account from my old devices', 'Revoke access to all my other devices']) {
    assert.deepEqual(results(query), ['Sign out other devices'], query);
  }
  for (const query of ['Sign out of my Android account', 'Sign in to my Android account',
    'Log out of my Windows profile', 'Sign out of Gmail on my old mobile',
    'Remove my account from Gmail from my old laptop', 'Sign out of Gmail on a phone that was stolen',
    'Revoke access to my bank on a phone I no longer have']) {
    assert.deepEqual(results(query), [], query);
  }
});

test('a system profile stays separate from a Mintea login on that same device', () => {
  for (const device of ['Windows laptop', 'Windows desktop', 'macOS computer', 'Android phone', 'Android tablet', 'iOS device']) {
    for (const [action, guide] of [['Log in to', 'Sign-in & recovery'], ['Sign out of', 'Session controls']]) {
      for (const kind of ['account', 'profile']) {
        const target = action + ' my ' + device + ' ' + kind;
        assert.deepEqual(results(target), [], target);
        assert.deepEqual(results(target + ' in Chrome'), [], target);
      }
      const local = action + ' my Mintea account on my ' + device;
      assert.deepEqual(results(local), [guide], local);
    }
    const remote = 'Log out of my Mintea account on my old ' + device;
    assert.deepEqual(results(remote), ['Sign out other devices'], remote);
  }
});

test('explicit computer and browser targets keep their scope without matching a browser account', () => {
  for (const name of ['PC', 'Mac', 'MacBook', 'Windows PC', 'Chrome browser', 'Google Chrome browser',
    'Safari browser', 'Microsoft Edge browser', 'Firefox browser']) {
    for (const prefix of ['Sign out of this ', 'Sign out of my current ', 'Log out of my ']) {
      assert.deepEqual(results(prefix + name), ['Session controls'], prefix + name);
    }
    for (const query of ['Log out of my other ' + name, 'Sign out of all ' + name + 's',
      'Sign me out of every other ' + name, 'Remove my account from my lost ' + name]) {
      assert.deepEqual(results(query), ['Sign out other devices'], query);
    }
  }
  const instructions = matchingFeatures('Sign out of all Chrome browsers')[0].tools[0][1];
  assert.match(instructions, /All other Mintea sessions.*until their current access expires.*stay signed in here/);
  for (const browser of ['Chrome', 'Google Chrome', 'Edge', 'Safari', 'Firefox']) {
    assert.deepEqual(results('Sign out of all ' + browser + ' windows on this PC'), ['Session controls']);
    assert.deepEqual(results('Log out of all ' + browser + ' tabs on my old Mac'), ['Sign out other devices']);
    for (const query of ['Log out of ' + browser, 'Sign out of my ' + browser + ' account',
      'Log out of ' + browser + ' on my old Mac', 'Revoke access to ' + browser]) {
      assert.deepEqual(results(query), [], query);
    }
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

test('the browser or computer in a question keeps the chosen login and logout scope', () => {
  for (const query of [
    'Sign in using the same Google account', 'Sign in with the same Apple ID', 'Log in using my usual email',
    'Sign in to Mintea with my own email', 'I forgot how to sign in on my Windows computer',
    'Sign in to Mintea in Chrome', 'Log in on a Mac with the same Google account',
  ]) assert.deepEqual(results(query), ['Sign-in & recovery'], query);
  for (const query of [
    'Sign in with another Apple ID on a Windows laptop', 'Switch accounts on my Mac',
    'Sign out in Safari', 'Log out of all windows on this Windows PC',
  ]) assert.deepEqual(results(query), ['Session controls'], query);
  for (const query of [
    'Sign out on my other PC', 'Log me out on all my other PCs', 'Log out of all iOS devices',
    'Sign out of all browser tabs on my other Mac', 'Log out on my lost MacBook',
  ]) assert.deepEqual(results(query), ['Sign out other devices'], query);
  for (const query of [
    'Sign in to Chrome', 'Sign out of Safari', 'Sign in using my Mac account', 'Log into Google Chrome',
    'Sign in to my bank with my own email in Chrome', 'Sign out of my Apple ID on my old Mac',
  ]) assert.deepEqual(results(query), [], query);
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

test('a sign-in email lookup shows the setting without offering to share a login', () => {
  for (const query of [
    'Show my sign-in email', 'Show my login email', 'Show my sign in email address',
    'Where can I see my login email?', 'Show my sign-in email on my phone',
    'Show me my login email in Safari', 'View my current sign-in email',
    'Show my Mintea login email', 'Show my login email settings', 'Show my sign-in e-mail in the app',
    'Show me how to update my sign-in email', 'Show my sign-in email in Settings',
  ]) {
    assert.equal(featureResource(query), undefined, query);
    assert.deepEqual(results(query), ['Sign-in email'], query);
  }
  assert.equal(featureTopics['Sign-in email'], '/help?topic=sign-in-email');
  assert.match(matchingFeatures('Sign-in email')[0].tools[0][1], /Settings → Access → Sign-in email/);
  for (const query of [
    'Show my login', 'Show my sign-in email to support', 'Show login email to support',
    'Show my login email and password', 'Show my sign-in email and recovery code',
    'Show my login email code', 'Show my password reset email', 'Show my login via email',
    'Show my login to my email address', 'Can I email you my login?', 'Share my login email with the team',
    'Show my sign-in protection code', 'Show my login settings and password',
  ]) {
    assert.deepEqual(results(query), [], query);
    assert.equal(featureResource(query), undefined, query);
    assert.ok(mentionsPrivateDetails(query), query);
  }
  assert.deepEqual(results('Show me how to sign in using email'), ['Sign-in & recovery']);
  assert.deepEqual(results('Show password recovery'), ['Sign-in & recovery']);
  assert.deepEqual(results('View my sign-in protection on my phone'), ['Sign-in protection']);
  assert.deepEqual(results('Show my login settings'), ['Sign-in protection', 'Sign-in & recovery', 'Sign-in email']);
  assert.equal(featureResource('I lost access to my sign-in email'), 'support');
});

test('similar feature searches lead to the specific steps for that device or service', () => {
  for (const [topic, queries] of [
    ['/help?topic=session', ['Switch users', 'sign out', 'sign out of all tabs in this browser']],
    ['/help?topic=other-sessions', ['Sign out other devices', 'log out of every session', 'sign out everywhere except here']],
    ['/help?topic=authenticator', ['two-step verification', 'authenticator', 'MFA']],
    ['/privacy?topic=screen', ['app lock', 'Device app lock', 'Face ID', 'PIN', 'device PIN', 'biometrics']],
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
  for (const text of ['Contact support', 'support email', 'How can I contact you?', 'customer service', 'Help', 'Mintea support',
    'How do I get in touch?', 'Get in touch with Mintea support', 'Can I get in touch with your support team?',
    'How do I email you?', 'Can I email Mintea?', 'Your email address', 'What is your support email?',
    'What’s Mintea’s email address?', 'What’s your email?',
    'Can I speak to someone?', 'I want to talk to a real person']) {
    assert.equal(asksForSupport(text), true, text);
    assert.equal(featureResource(text), 'support', text);
    assert.deepEqual(results(text), [], text);
  }
  for (const text of ['Do you support CSV import?', 'Do you support Plaid?', 'bank support', 'contact my bank',
    'Get in touch with my bank', 'Touch ID', 'email', 'What is my email address?', 'Change my account email', '']) {
    assert.equal(asksForSupport(text), false, text);
  }
  assert.deepEqual(results('Change my account email'), ['Sign-in email']);
  assert.deepEqual(results('What is my email address?'), ['Sign-in email']);
  assert.deepEqual(results('Touch ID'), ['Device app lock']);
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
