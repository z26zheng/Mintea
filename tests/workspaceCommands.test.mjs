import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isWorkspaceSearchShortcut, moveWorkspaceResult, searchWorkspaceCommands, submittedSearchResult, workspaceCommands,
} from '../apps/mintea/lib/workspaceCommands.ts';

test('search ranks exact destinations before aliases and handles case, spacing, diacritics, and phrases', () => {
  assert.equal(searchWorkspaceCommands('  TRANSACTIONS  ')[0]?.id, 'transactions');
  assert.equal(searchWorkspaceCommands('csv import')[0]?.id, 'import');
  for (const query of ['Monarch Money', 'Rocket Money', 'rocketmoney', 'Mint CSV', 'import from Monarch']) {
    assert.equal(searchWorkspaceCommands(query)[0]?.id, 'import', query);
  }
  assert.equal(searchWorkspaceCommands('timé zone')[0]?.id, 'time-zone');
  assert.equal(searchWorkspaceCommands('debt payoff')[0]?.id, 'debt-payoff');
  assert.ok(searchWorkspaceCommands('weekly').some(({ id }) => id === 'budget'));
  assert.deepEqual(searchWorkspaceCommands('example private account 123'), []);
  assert.deepEqual(searchWorkspaceCommands('🔒'), []);
});

test('the empty search is curated and every selectable item is a fixed internal destination', () => {
  assert.deepEqual(searchWorkspaceCommands('').map(({ id }) => id),
    ['add-transaction', 'overview', 'transactions', 'accounts', 'budget', 'settings']);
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
  assert.deepEqual(searchWorkspaceCommands('sign out')[0]?.href,
    { pathname: '/(tabs)/settings', params: { section: 'access', task: 'session' } });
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
    ['purchase lots', 'holdings'], ['family permissions', 'family'], ['recurring contributions', 'goals'],
    ['compare prices', 'bills'], ['irregular budget', 'budget'], ['merge history', 'duplicates'],
  ]) assert.equal(searchWorkspaceCommands(phrase)[0]?.id, id, phrase);
});

test('the five phone tabs stay intact and modal destinations do not register as tabs', async () => {
  const { daily, destinationHref, destinations, inbox, moreGroups, phone, planning, tools } =
    await import('../apps/mintea/lib/appDestinations.ts');
  assert.deepEqual(phone.map(({ route }) => route), ['dashboard', 'accounts', 'transactions', 'budget', 'more']);
  const desktop = [...daily, ...planning, ...tools].map(destinationHref);
  assert.equal(new Set(desktop).size, desktop.length);
  assert.deepEqual(desktop.filter((item) => !item.startsWith('/(tabs)/')), ['/holdings', '/family']);
  for (const tab of destinations) assert.equal(destinationHref(tab), '/(tabs)/' + tab.route);
  const mobile = [...phone, inbox, ...moreGroups.flatMap(({ rows }) => rows)].map(destinationHref);
  assert.deepEqual(new Set(mobile), new Set([...desktop, '/(tabs)/more']));
  assert.equal(new Set(mobile).size, mobile.length);
});
