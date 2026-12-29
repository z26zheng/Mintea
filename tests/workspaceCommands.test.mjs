import assert from 'node:assert/strict';
import test from 'node:test';
import { bankConnectionsHref, simplefinImportHref } from '../apps/mintea/lib/bankConnectionNavigation.ts';
import {
  isWorkspaceSearchShortcut, moveWorkspaceResult, searchWorkspaceCommands, submittedSearchResult, workspaceCommands,
} from '../apps/mintea/lib/workspaceCommands.ts';

test('search ranks exact destinations before aliases and handles case, spacing, diacritics, and phrases', () => {
  assert.equal(searchWorkspaceCommands('  TRANSACTIONS  ')[0]?.id, 'transactions');
  assert.equal(searchWorkspaceCommands('csv import')[0]?.id, 'import');
  for (const query of ['SimpleFIN', 'SimpleFIN Bridge', 'OFX', 'QFX', 'QBO', 'QuickBooks Web Connect', 'bank statement', 'CAMT.053', 'camt.053.001.08', 'camt.053.001.10', 'ISO 20022 XML']) {
    assert.equal(searchWorkspaceCommands(query)[0]?.id, 'import', query);
  }
  for (const query of ['Monarch Money', 'Rocket Money', 'rocketmoney', 'Mint CSV', 'import from Monarch']) {
    assert.equal(searchWorkspaceCommands(query)[0]?.id, 'import', query);
  }
  assert.equal(searchWorkspaceCommands('timé zone')[0]?.id, 'time-zone');
  assert.equal(searchWorkspaceCommands('debt payoff')[0]?.id, 'debt-payoff');
  assert.ok(searchWorkspaceCommands('a').some(({ id }) => id === 'accounts'));
  assert.ok(searchWorkspaceCommands('weekly').some(({ id }) => id === 'budget'));
  assert.deepEqual(searchWorkspaceCommands('example private account 123'), []);
  assert.deepEqual(searchWorkspaceCommands('🔒'), []);
  assert.deepEqual(searchWorkspaceCommands('how do I'), []);
});

test('Search distinguishes alternative bank guidance, a SimpleFIN access check, and ordinary import', () => {
  for (const native of [false, true]) {
    const search = query => searchWorkspaceCommands(query, native);
    const guide = { pathname: '/help', params: { topic: 'unsupported-bank' } };
    for (const phrase of ['Alternative to Plaid', 'Plaid alternative', 'other bank provider', 'another bank connection method',
      'Is there an alternative to Plaid?', 'How can I link my bank without Plaid?']) {
      assert.deepEqual(search(phrase)[0]?.href, guide, phrase);
      assert.deepEqual(submittedSearchResult(phrase, '', 0, [], search)?.href, guide, phrase);
    }
    for (const phrase of ['Open SimpleFIN', 'check my SimpleFIN access', 'Manage SimpleFIN connection', 'check Simple FIN Bridge availability',
      'forget SimpleFIN connection', 'remove SimpleFIN connection', 'disconnect SimpleFIN']) {
      const [result] = search(phrase);
      assert.deepEqual(result?.href, simplefinImportHref, phrase);
      assert.equal(result.label, 'Manage SimpleFIN connection');
      assert.match(result.detail, /Review or forget saved access.*New setup is paused/);
      assert.deepEqual(submittedSearchResult(phrase, '', 0, [], search)?.href, simplefinImportHref, phrase);
    }
    for (const phrase of ['SimpleFIN', 'SimpleFIN Bridge', 'Import transactions', 'QFX', 'can’t find my bank']) {
      assert.equal(search(phrase)[0]?.href, '/import', phrase);
    }
    assert.deepEqual(search('Bank connections')[0]?.href, bankConnectionsHref);
    assert.equal(search('Record a transfer')[0]?.id, 'record-transfer');
    for (const phrase of ['alternative payment provider', 'other bank transfer', 'Plaid alternative payout',
      'open SimpleFIN receipt', 'check my SimpleFIN access reader@example.test']) {
      assert.ok(!search(phrase).some(({ id }) => id === 'bank-alternatives-guide' || id === 'simplefin-access'), phrase);
    }
  }
});

test('the empty search is curated and every selectable item is a fixed internal destination', () => {
  assert.deepEqual(searchWorkspaceCommands('').map(({ id }) => id),
    ['add-transaction', 'overview', 'transactions', 'accounts', 'budget', 'settings', 'session']);
  assert.equal(new Set(workspaceCommands.map(({ id }) => id)).size, workspaceCommands.length);
  for (const { href } of workspaceCommands) {
    const pathname = typeof href === 'string' ? href : href.pathname;
    assert.match(pathname, /^\/(?:\(tabs\)\/)?[a-z/-]+$/);
    assert.doesNotMatch(pathname, /\/dev\/|\/auth|\/delete-account|\/family\/accept/);
  }
  assert.deepEqual(searchWorkspaceCommands('reporting time zone')[0]?.href,
    { pathname: '/(tabs)/settings', params: { section: 'profile', task: 'timezone' } });
  assert.deepEqual(searchWorkspaceCommands('connect bank')[0]?.href,
    { pathname: '/(tabs)/settings', params: { section: 'banks', task: 'connect' } });
});

test('everyday sign-out and switching phrases open the session settings', () => {
  const session = { pathname: '/(tabs)/settings', params: { section: 'access', task: 'session' } };
  for (const phrase of [
    'log out', 'sign out', 'switch accounts', 'switch users', 'sign me out', 'How do I log out of Mintea?',
    'switch to another account', 'sign in as a different user', 'sign in with another account',
    'sign out on this phone', 'log out of this phone', 'logout on this phone',
  ]) assert.deepEqual(searchWorkspaceCommands(phrase)[0]?.href, session, phrase);
  assert.equal(searchWorkspaceCommands('logout other devices')[0]?.id, 'other-sessions');

  assert.deepEqual(searchWorkspaceCommands('change my email address')[0]?.href,
    { pathname: '/(tabs)/settings', params: { section: 'access', task: 'email' } });
  assert.equal(searchWorkspaceCommands('reset my password')[0]?.id, 'password');
  assert.equal(searchWorkspaceCommands('two factor authentication')[0]?.id, 'mfa');
  assert.equal(searchWorkspaceCommands('download my transactions')[0]?.id, 'export');
});

test('tab and device sign-out phrases identify which session will be reviewed', () => {
  for (const native of [false, true]) {
    for (const phrase of ['sign out all tabs', 'log out of ALL tabs', 'logout all browser tabs',
      'How do I log out of all tabs in this browser?']) {
      const [command] = searchWorkspaceCommands(phrase, native);
      assert.deepEqual(command?.href, { pathname: '/(tabs)/settings', params: { section: 'access', task: 'session' } }, phrase);
      assert.match(command.detail, /Review sign-out for this app or browser.*Tabs sharing the browser sign-in sign out together/);
    }
    for (const phrase of ['sign out on another device', 'log out of another device', 'logout all devices',
      'How do I sign out on all devices?', 'logout everywhere']) {
      const [command] = searchWorkspaceCommands(phrase, native);
      assert.deepEqual(command?.href, { pathname: '/(tabs)/settings', params: { section: 'access', task: 'other-sessions' } }, phrase);
      assert.equal(command.label, 'Sign out other devices');
      assert.match(command.detail, /Review sign-out for other devices.*This sign-in and any tabs sharing it stay active/);
    }
  }
});

test('first-time questions and support searches open the help guide', () => {
  for (const query of ['help', 'contact support', 'getting started', 'report a problem', 'how do I report an issue?']) {
    assert.equal(searchWorkspaceCommands(query)[0]?.href, '/help', query);
  }
});

test('credit journal and exact test-report searches open the private Credit center without promising a test', () => {
  for (const phrase of ['credit center', 'credit reports', 'my credit score', 'credit freeze', 'credit journal', 'test credit report']) {
    assert.equal(searchWorkspaceCommands(phrase)[0]?.href, '/credit', phrase);
  }
  assert.match(searchWorkspaceCommands('test credit report')[0]?.detail, /Private score history and official report links/);
  assert.ok(!searchWorkspaceCommands('test').some(({ id }) => id === 'credit'));
  assert.equal(searchWorkspaceCommands('credit card account')[0]?.id, 'accounts');
});

test('questions about getting a score lead to Help and journal tasks open Credit center', () => {
  for (const native of [false, true]) {
    for (const query of ['get my credit score', 'Where can I find my credit score?', 'free credit score',
      'get a free credit score', 'check my credit score', 'How do I check my current credit score?',
      'current credit score', 'my latest credit score', 'request my credit score', 'request a free VantageScore']) {
      assert.deepEqual(searchWorkspaceCommands(query, native)[0]?.href, { pathname: '/help', params: { topic: 'credit-score' } }, query);
    }
    for (const query of ['credit score reporting', 'export credit history', 'export my credit scores',
      'download my credit history', 'export review dates', 'VantageScore', 'FICO score', 'add a score',
      'track my credit score', 'check my saved credit score', 'view saved credit history', 'record a credit score', 'credit report reminder',
      'plan a report check-in', 'credit report calendar', 'latest saved score', 'Where can I find my latest saved credit score?']) {
      assert.equal(searchWorkspaceCommands(query, native)[0]?.href, '/credit', query);
    }
  }
});

test('free score, report and review-date searches distinguish Help from saved records', () => {
  for (const native of [false, true]) {
    const search = (query) => searchWorkspaceCommands(query, native);
    for (const query of ['check my credit score for free', 'free FICO score', 'Where can I get my FICO score?',
      'How do I find my free VantageScore?', 'see my credit score', 'get my free credit scores']) {
      const guide = { pathname: '/help', params: { topic: 'credit-score' } };
      assert.deepEqual(search(query)[0]?.href, guide, query);
      assert.deepEqual(submittedSearchResult(query, '', 0, [], search)?.href, guide, query);
    }
    for (const query of ['review my credit report', 'Where do I check my credit report for free?',
      'get a credit report for free', 'view my credit reports']) {
      assert.deepEqual(search(query)[0]?.href, { pathname: '/help', params: { topic: 'free-credit-reports' } }, query);
    }
    for (const query of ['record a credit report review date', 'add a report review date',
      'edit my credit report review date', 'credit report review dates', 'record my FICO score',
      'VantageScore', 'FICO score', 'check my saved credit score', 'test credit report']) {
      assert.equal(search(query)[0]?.href, '/credit', query);
    }
    for (const query of ['credit card fee', 'FICO credit card payment', 'free trial', 'review expenses',
      'record credit score 751', 'check my credit score for free reader@example.test']) {
      assert.ok(!search(query).some(({ id }) => id === 'credit-score-guide' || id === 'public-credit-report'), query);
    }
  }
});

test('official credit report searches open the public guide before any external site', () => {
  const help = { pathname: '/help', params: { topic: 'free-credit-reports' } };
  for (const native of [false, true]) {
    for (const phrase of ['get credit report', 'How do I get my credit report?', 'free credit reports',
      'request my credit report', 'download my credit report', 'AnnualCreditReport.com', 'get a copy of my credit report',
      'Where can I get a free U.S. credit report?', 'Get a free US credit report', 'Free U.S. credit reports']) {
      assert.deepEqual(searchWorkspaceCommands(phrase, native)[0]?.href, help, phrase);
    }
    assert.equal(searchWorkspaceCommands('test credit report', native)[0]?.href, '/credit');
    assert.equal(searchWorkspaceCommands('credit score', native)[0]?.href, '/credit');
  }
});

test('keyboard selection wraps, and the shortcut ignores modified chords and typing composition', () => {
  const key = { key: 'k', ctrlKey: true, metaKey: false, shiftKey: false, altKey: false, isComposing: false, repeat: false, defaultPrevented: false };
  assert.equal(isWorkspaceSearchShortcut(key), true);
  assert.equal(isWorkspaceSearchShortcut({ ...key, key: 'K', ctrlKey: false, metaKey: true }), true);
  for (const flag of ['metaKey', 'shiftKey', 'altKey', 'isComposing', 'repeat', 'defaultPrevented']) {
    assert.equal(isWorkspaceSearchShortcut({ ...key, [flag]: true }), false);
  }
  assert.equal(moveWorkspaceResult(0, -1, 4), 3);
  assert.equal(moveWorkspaceResult(3, 1, 4), 0);
  assert.equal(moveWorkspaceResult(0, 1, 0), -1);
});

test('submitting preserves the keyboard selection only for the query that produced it', () => {
  const query = 'account';
  const results = searchWorkspaceCommands(query);
  assert.equal(submittedSearchResult(query, query, 1, results, searchWorkspaceCommands), results[1]);
  assert.equal(submittedSearchResult('change plaid phone number', query, 1, results, searchWorkspaceCommands)?.id, 'bank-settings');
  assert.equal(submittedSearchResult('no matching command xyz', query, 1, results, searchWorkspaceCommands), undefined);
});

test('common tasks lead to the right workspace, with explicit combined currency selection', () => {
  assert.deepEqual(searchWorkspaceCommands('exchange rates')[0].href,
    { pathname: '/(tabs)/accounts', params: { currency: 'combined' } });
  for (const [phrase, id] of [
    ['ask mintea', 'reports'], ['cash flow report', 'reports'], ['saved searches', 'transactions'],
    ['purchase lots', 'holdings'], ['family permissions', 'family'], ['recurring contributions', 'recurring-savings'],
    ['compare prices', 'bill-negotiation'], ['irregular budget', 'budget'], ['merge history', 'duplicates'],
    ['add my first account', 'add-account'], ['enter a transaction', 'add-transaction'],
  ]) assert.equal(searchWorkspaceCommands(phrase)[0]?.id, id, phrase);
});

test('explicit record commands open a fixed transaction mode on web and native', () => {
  for (const native of [false, true]) {
    for (const [entryKind, phrases] of [
      ['income', ['record income', 'add my income', 'How do I enter my income?', 'enter a paycheck']],
      ['refund', ['record a refund', 'add a refund', 'log a refund', 'record a refund for a purchase']],
      ['transfer', ['record a transfer', 'enter a transfer', 'record a transfer between accounts', 'record a cash transfer']],
    ]) {
      const expected = { pathname: '/transaction/new', params: { entryKind } };
      for (const phrase of phrases) {
        const search = (text) => searchWorkspaceCommands(text, native);
        assert.deepEqual(search(phrase)[0]?.href, expected, phrase);
        assert.deepEqual(submittedSearchResult(phrase, '', 0, [], search)?.href, expected, phrase);
      }
    }
  }
  for (const phrase of ['add transaction', 'record activity', 'record a purchase']) {
    assert.equal(searchWorkspaceCommands(phrase)[0]?.href, '/transaction/new', phrase);
  }
  for (const phrase of [
    'income report', 'find refund', 'categorize a transfer', 'track a bill', 'recurring savings transfer',
    'stop transfer', 'test savings transfers', 'record transfer receipt', 'record income checking 123',
    'paycheck cafe', 'find a paycheck', 'cash transfer history', 'record refund for merchant@example.test',
  ]) {
    assert.ok(!searchWorkspaceCommands(phrase).some(({ id }) => /^record-(income|refund|transfer)$/.test(id)), phrase);
  }
});

test('first account setup and removed-account review open their fixed account destinations', () => {
  for (const [phrases, href] of [
    [['add my first account', 'set up my first account'], { pathname: '/account/new', params: { recordActivity: '1' } }],
    [['review removed accounts', 'restore deleted account', 'how do I review my removed accounts?'],
      { pathname: '/(tabs)/accounts', params: { reviewRemoved: '1' } }],
  ]) {
    for (const phrase of phrases) assert.deepEqual(searchWorkspaceCommands(phrase)[0]?.href, href, phrase);
  }
  for (const phrase of ['restore account', 'recover my Mintea account', 'delete account', 'restore a removed transaction',
    'review removed accounts with reader@example.test']) {
    assert.ok(!searchWorkspaceCommands(phrase).some(({ id }) => id === 'review-removed-accounts'), phrase);
  }
});

test('first-time bill, subscription and goal searches open their setup destinations', () => {
  for (const [phrases, pathname, params] of [
    [['track a bill', 'track a recurring bill', 'add a bill'], '/(tabs)/bills', { fromOverview: 'add' }],
    [['add a subscription', 'track a subscription'], '/(tabs)/bills', { fromOverview: 'add-subscription' }],
    [['create a savings goal', 'add a savings goal'], '/(tabs)/plan', { section: 'goals' }],
  ]) {
    for (const phrase of phrases) assert.deepEqual(searchWorkspaceCommands(phrase)[0]?.href, { pathname, params }, phrase);
  }
});

test('service task searches open the relevant review screen without running an action', () => {
  for (const [phrase, pathname, params] of [
    ['cancel subscription', '/(tabs)/bills', { fromOverview: 'cancel' }],
    ['negotiate bill', '/(tabs)/bills', { fromOverview: 'compare-prices' }],
    ['assisted bills', '/(tabs)/bills', { fromOverview: 'requests' }],
    ['automatic savings', '/(tabs)/plan', { section: 'goals', goalLocation: 'synced', task: 'recurring-contributions' }],
    ['stop transfer', '/(tabs)/plan', { section: 'goals', goalLocation: 'synced', task: 'recurring-contributions' }],
    ['manage bank connections', '/(tabs)/settings', { section: 'banks', task: 'connections' }],
  ]) assert.deepEqual(searchWorkspaceCommands(phrase)[0]?.href, { pathname, params }, phrase);
});

test('subscription list and renewal searches open Subscriptions without changing other bill tasks', () => {
  const href = { pathname: '/(tabs)/bills', params: { fromOverview: 'subscriptions' } };
  for (const native of [false, true]) {
    for (const phrase of ['subscriptions', 'show my subscriptions', 'manage subscriptions', 'subscription list',
      'renewals', 'recurring renewals', 'upcoming renewal', 'recurring charges', 'renewal dates', 'subscription renewals', 'recurring payments']) {
      const [command] = searchWorkspaceCommands(phrase, native);
      assert.equal(command?.label, 'Subscriptions', phrase);
      assert.deepEqual(command.href, href, phrase);
    }
    for (const [phrase, id] of [['bills', 'bills'], ['bill calendar', 'bill-calendar'], ['track a subscription', 'add-subscription'],
      ['cancel my streaming subscription', 'bill-cancellation'], ['subscription cancellation history', 'bill-requests'],
      ['recurring contributions', 'recurring-savings'], ['check my current credit score', 'credit-score-guide']]) {
      assert.equal(searchWorkspaceCommands(phrase, native)[0]?.id, id, phrase);
    }
  }
});

test('bill searches identify provider actions and preserve access to private request history', () => {
  for (const native of [false, true]) {
    for (const phrase of ['stop a subscription', 'end my subscription', 'stop a recurring subscription', 'unsubscribe',
      'cancel subscriptions', 'cancel my subscriptions', 'end subscriptions']) {
      assert.deepEqual(searchWorkspaceCommands(phrase, native)[0]?.href,
        { pathname: '/(tabs)/bills', params: { fromOverview: 'cancel' } }, phrase);
    }
    for (const phrase of ['negotiate bills', 'compare bills', 'compare my bills']) {
      assert.deepEqual(searchWorkspaceCommands(phrase, native)[0]?.href,
        { pathname: '/(tabs)/bills', params: { fromOverview: 'compare-prices' } }, phrase);
    }
    for (const phrase of ['negotiation request status', 'check my cancellation request', 'bill request status',
      'cancellation request history', 'negotiation request history', 'bill negotiation requests',
      'subscription cancellation history', 'status of my negotiation request', 'check the status of my cancellation request',
      'check the status of my negotiation request', 'what’s the status of my bill request?']) {
      assert.deepEqual(searchWorkspaceCommands(phrase, native)[0]?.href,
        { pathname: '/(tabs)/bills', params: { fromOverview: 'requests' } }, phrase);
    }
    assert.equal(searchWorkspaceCommands('stop a transfer', native)[0]?.id, 'recurring-savings');
    assert.equal(searchWorkspaceCommands('dispute a credit report error', native)[0]?.id, 'credit');
    for (const phrase of ['dispute a credit report error 1234', 'negotiation request history reader@example.test']) {
      assert.ok(!searchWorkspaceCommands(phrase, native).some(({ id }) => ['credit', 'bill-requests'].includes(id)));
    }
    assert.ok(!searchWorkspaceCommands('stop payment', native).some(({ id }) => id === 'bill-cancellation'));
    const [cancellation] = searchWorkspaceCommands('Cancel a subscription', native);
    assert.equal(cancellation?.label, 'Find cancellation steps');
    assert.match(cancellation.detail, /provider or app store.*record the confirmed date/);
    const [negotiation] = searchWorkspaceCommands('Negotiate a bill', native);
    assert.equal(negotiation?.label, 'Prepare to negotiate a bill');
    assert.match(negotiation.detail, /Ask your provider for a quote/);
    assert.equal(searchWorkspaceCommands('Bill requests', native)[0]?.href.params.fromOverview, 'requests');
  }
});

test('automated savings search distinguishes contribution tracking from enrolled test transfers', () => {
  for (const phrase of ['automated savings', 'automatic savings', 'recurring contributions', 'set up automatic savings']) {
    const results = searchWorkspaceCommands(phrase);
    assert.equal(results[0]?.label, 'Plan recurring savings', phrase);
    assert.equal(results[0]?.href.params.task, 'recurring-contributions', phrase);
    assert.ok(!results.some(({ id }) => id === 'automated-savings'), phrase);
  }
  for (const phrase of ['test automated savings', 'test savings transfers', 'pause test transfer', 'manage sandbox transfers']) {
    const [route] = searchWorkspaceCommands(phrase);
    assert.equal(route?.label, 'Test savings transfers', phrase);
    assert.match(route?.detail, /Review test schedules.*New Dwolla Sandbox transfers are paused/, phrase);
    assert.equal(route?.href.params.task, 'automated-savings', phrase);
  }
});

test('the five phone tabs stay intact and modal destinations do not register as tabs', async () => {
  const { daily, destinationHref, destinations, help, inbox, moreGroups, phone, planning, settings, tools } =
    await import('../apps/mintea/lib/appDestinations.ts');
  assert.deepEqual(phone.map(({ route }) => route), ['dashboard', 'accounts', 'transactions', 'budget', 'more']);
  const pathname = (item) => typeof item === 'string' ? item : item.pathname;
  const desktop = [...daily, ...planning, ...tools].map(destinationHref).map(pathname);
  assert.equal(new Set(desktop).size, desktop.length);
  assert.deepEqual(desktop.filter((item) => !item.startsWith('/(tabs)/')), ['/credit', '/holdings', '/family', '/help']);
  for (const tab of destinations) assert.equal(pathname(destinationHref(tab)), '/(tabs)/' + tab.route);
  const mobile = [...phone, inbox, settings, help, ...moreGroups.flatMap(({ rows }) => rows)].map(destinationHref).map(pathname);
  assert.deepEqual(new Set(mobile), new Set([...desktop, '/(tabs)/more', '/review']));
  assert.equal(inbox.label, 'Alerts');
  for (const term of ['Alerts', 'Notifications']) {
    assert.equal(searchWorkspaceCommands(term)[0]?.href, destinationHref(inbox));
  }
  assert.equal(searchWorkspaceCommands('Weekly review')[0]?.href, '/review');
  assert.equal(new Set(mobile).size, mobile.length);

  const settingsHref = { pathname: '/(tabs)/settings', params: { section: 'profile', task: 'section' } };
  assert.deepEqual(destinationHref(tools.find(({ route }) => route === 'settings')), settingsHref);
  assert.deepEqual(destinationHref(settings), settingsHref);
  assert.deepEqual(searchWorkspaceCommands('settings')[0]?.href, settingsHref);
});

test('every visible workspace label opens that destination before related tasks', async () => {
  const { daily, destinationHref, more, planning, profileIdentityHref, tools } = await import('../apps/mintea/lib/appDestinations.ts');
  for (const page of [...daily, ...planning, ...tools, more]) {
    for (const term of [page.label, page.short].filter(Boolean)) {
      assert.deepEqual(searchWorkspaceCommands(term)[0]?.href, destinationHref(page), term);
    }
  }
  assert.deepEqual(searchWorkspaceCommands('Profile')[0]?.href, profileIdentityHref);
  for (const [query, id] of [
    ['Record activity', 'add-transaction'], ['Bill calendar', 'bill-calendar'], ['Add bill', 'add-bill'],
    ['Compare or negotiate bills', 'bill-negotiation'], ['Review transactions', 'review-transactions'],
  ]) assert.equal(searchWorkspaceCommands(query)[0]?.id, id, query);
  for (const query of ['Find a transaction', 'Search transactions', 'Search activity', 'find a purchase']) {
    assert.deepEqual(searchWorkspaceCommands(query)[0]?.href,
      { pathname: '/(tabs)/transactions', params: { resetFilters: '1', focusSearch: '1' } }, query);
  }
});
