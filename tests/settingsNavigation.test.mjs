import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveSettingsSection, resolveSettingsTask, searchSettings } from '../apps/mintea/components/settings/settingsCatalog.ts';
import { settingsDraftCount, sameSettingsConnection, sameSettingsProfile, updateBankPhoneDraft } from '../apps/mintea/components/settings/settingsDrafts.ts';

import { searchWorkspaceCommands, workspaceCommands } from '../apps/mintea/lib/workspaceCommands.ts';

test('workspace results open only known settings without executing account actions', () => {
  for (const item of workspaceCommands) {
    if (item.href.pathname !== '/(tabs)/settings') continue;
    const { section, task } = item.href.params;
    assert.equal(resolveSettingsSection(section).key, section);
    assert.equal(resolveSettingsTask(section, task, false), task === 'section' || item.platform === 'native' ? null : task);
    assert.equal(resolveSettingsTask(section, task, true), task === 'section' ? null : task);
  }
  for (const [phrase, task] of [
    ['change display name', 'name'], ['time zone', 'timezone'], ['dark mode', 'appearance'],
    ['sign out', 'session'], ['change password', 'password'], ['forgot password', 'password'], ['bank connections', 'connections'], ['connect bank', 'connect'],
    ['signup declaration', 'declaration'], ['withdraw declaration', 'declaration'],
    ['sign out other devices', 'other-sessions'], ['lost phone', 'other-sessions'],
  ]) {
    assert.equal(searchWorkspaceCommands(phrase)[0]?.href.params.task, task, phrase);
  }
  for (const value of [undefined, ['session'], 'toString', '__proto__', 'delete', 'connect', 'device']) {
    assert.equal(resolveSettingsTask('access', value, false), null);
  }
  assert.equal(resolveSettingsTask('access', 'device', true), 'device');
  assert.equal(resolveSettingsTask('profile', 'session', true), null);
  assert.equal(searchSettings('time weighted', false)[0].id, 'holdings');
  assert.equal(searchSettings('automatic tags', false)[0].id, 'rules');
});

test('everyday account phrases go to visible controls without signing out', () => {
  for (const phrase of ['logout', 'log out', 'log off', 'signout', 'sign out', 'switch user', 'switch users',
    'switch accounts', 'change account', 'change accounts', 'change user', 'different account', 'end session',
    'sign out here', 'sign out on this device', 'log out of this device', 'sign out of this browser',
    'sign out of Mintea', 'switch to another account', 'shared computer', 'sign out shared computer', 'sign out on this computer',
    'sign out of this computer', 'sign out on this phone', 'sign out on this browser', 'log out of this phone',
    'logout on this phone', 'sign me out', 'How do I log out of Mintea?', 'sign in as a different user', 'sign in with another account']) {
    for (const native of [false, true]) {
      assert.equal(searchWorkspaceCommands(phrase, native)[0]?.id, 'session', phrase);
      assert.equal(searchSettings(phrase, native)[0]?.topic, 'session', phrase);
    }
  }
  assert.equal(resolveSettingsTask('profile', 'identity', false), 'identity');
  assert.equal(resolveSettingsTask('profile', 'identity', true), 'identity');
  assert.equal(resolveSettingsTask('access', 'identity', true), null);
  assert.equal(searchSettings('my profile', false)[0]?.topic, 'identity');
  assert.equal(searchWorkspaceCommands('my profile')[0]?.id, 'identity');
  for (const phrase of ['sign out other devices', 'lost phone', 'lost computer', 'left shared computer', 'logout everywhere']) {
    assert.equal(searchWorkspaceCommands(phrase)[0]?.id, 'other-sessions', phrase);
    assert.equal(searchSettings(phrase, false)[0]?.topic, 'other-sessions', phrase);
  }
});

test('workspace and Settings search agree on which sign-in to review', () => {
  const phrases = [
    ['log out just this phone', 'session'],
    ['sign out from this device only', 'session'],
    ['logout all tabs in this browser', 'session'],
    ['sign out here too', 'session'],
    ['sign out of another browser', 'other-sessions'],
    ['log out on another phone', 'other-sessions'],
    ['sign out of my old computer', 'other-sessions'],
    ['sign out all tabs on another device', 'other-sessions'],
    ['sign out everywhere except here', 'other-sessions'],
    ['signout everywhere except this phone', 'other-sessions'],
  ];
  for (const native of [false, true]) {
    for (const [phrase, task] of phrases) {
      const workspaceResults = searchWorkspaceCommands(phrase, native);
      const settingsResults = searchSettings(phrase, native);
      assert.deepEqual(workspaceResults[0]?.href,
        { pathname: '/(tabs)/settings', params: { section: 'access', task } }, phrase);
      assert.equal(settingsResults[0]?.topic, task, phrase);
      const opposite = task === 'session' ? 'other-sessions' : 'session';
      assert.ok(!workspaceResults.some(({ id }) => id === opposite), phrase);
      assert.ok(!settingsResults.some(({ id }) => id === opposite), phrase);
    }
  }
});

test('existing section links resolve and malformed sections fall back to Profile', () => {
  for (const key of ['profile', 'banks', 'tools', 'access']) {
    assert.equal(resolveSettingsSection(key).key, key);
  }
  for (const invalid of [undefined, 'security', ['banks', 'access']]) {
    assert.equal(resolveSettingsSection(invalid).key, 'profile');
  }
});

test('search opens the matching setting rather than another form in its section', () => {
  const settings = [
    ['signup declaration', 'access', 'declaration'], ['withdraw declaration', 'access', 'declaration'],
    ['time zóne', 'profile', 'timezone'],
    ['edit display name', 'profile', 'name'],
    ['remove display name', 'profile', 'name'],
    ['dark mode', 'profile', 'appearance'],
    ['connect a bank', 'banks', 'connect'],
    ['disconnect bank', 'banks', 'connections'],
    ['switch account', 'access', 'session'],
    ['change email', 'access', 'email'], ['update email address', 'access', 'email'],
    ['change password', 'access', 'password'], ['reset password', 'access', 'password'], ['resend reset link', 'access', 'password'],
  ];
  for (const [query, section, topic] of settings) {
    const [result] = searchSettings(query, false);
    assert.equal(result.section, section);
    assert.equal(result.topic, topic);
  }
  assert.deepEqual(searchSettings('   ', false), []);
  assert.deepEqual(searchSettings('chipmunk riding a bike', false), []);
});

test('reviewing an unsent sign-in address exposes its destination without echoing the address', () => {
  const drafts = { email: { value: 'draft@example.test', sessionScope: {} }, bankPhones: {} };
  assert.equal(settingsDraftCount(drafts), 1);
  const result = searchSettings('unsaved drafts', false, drafts);
  assert.deepEqual(result.map(({ section, topic }) => [section, topic]), [['access', 'email']]);
  assert.equal(JSON.stringify(result).includes(drafts.email.value), false);
});

test('security and data searches keep valid routes and return a deletion review', () => {
  for (const [query, path] of [
    ['2fa', '/security/mfa'],
    ['delete account', '/security/delete-account'],
    ['data export', '/export'],
    ['family invite', '/family'],
    ['import', '/import'],
  ]) {
    const [result] = searchSettings(query, false);
    assert.equal(result?.path, path);
    assert.equal(result?.topic, undefined);
  }
  assert.equal(searchSettings('export', false).filter(({ id }) => id === 'export').length, 1);
});

test('both search catalogs open Family account sharing for visibility choices', () => {
  const sharing = { pathname: '/family', params: { task: 'account-sharing' } };
  for (const query of ['Account sharing', 'Make account private', 'How do I make my account private?', 'keep accounts private',
    'stop sharing my accounts', 'family visibility', 'account privacy', 'share accounts']) {
    for (const native of [false, true]) {
      assert.deepEqual(searchWorkspaceCommands(query, native)[0]?.href, sharing, query);
      assert.deepEqual(searchSettings(query, native)[0]?.path, sharing, query);
    }
  }
  assert.equal(searchWorkspaceCommands('family invite')[0]?.href, '/family');
  assert.equal(searchSettings('family invite', true)[0]?.path, '/family');
});

test('search describes launch holds while keeping reviews and manual alternatives available', () => {
  const preferences = { pathname: '/(tabs)/notifications', params: { pane: 'preferences' } };
  const banks = { pathname: '/(tabs)/settings', params: { section: 'banks', task: 'connections' } };
  for (const native of [false, true]) {
    const settings = (query) => searchSettings(query, native)[0];
    const command = (query) => searchWorkspaceCommands(query, native)[0];

    for (const result of [settings('connect a bank'), command('connect a bank')]) {
      assert.match(result.detail, /New live bank connections are paused/);
    }
    for (const query of ['import statements', 'import a statement']) {
      assert.equal(settings(query).path, '/import', query);
      assert.equal(command(query).href, '/import', query);
    }
    for (const query of ['disconnect bank', 'repair bank', 'refresh bank']) {
      assert.equal(settings(query).topic, 'connections', query);
      assert.deepEqual(command(query).href, banks, query);
      assert.match(command(query).detail, /refresh eligible accounts or disconnect/);
    }

    for (const query of ['family invite', 'revoke invitation', 'leave family', 'review pending invitations']) {
      assert.equal(settings(query).path, '/family', query);
      assert.equal(command(query).href, '/family', query);
      assert.match(settings(query).detail, /Review members, invitations and existing access/);
    }
    for (const query of ['make account private', 'make shared account private', 'make shared accounts private']) {
      const sharing = { pathname: '/family', params: { task: 'account-sharing' } };
      assert.deepEqual(settings(query).path, sharing, query);
      assert.deepEqual(command(query).href, sharing, query);
      assert.match(settings(query).detail, /make them private/);
      assert.match(command(query).detail, /make them private/);
    }

    assert.deepEqual(settings('turn off optional alert emails').path, preferences);
    assert.deepEqual(command('turn off optional alert emails').href, preferences);
    assert.match(settings('alert preferences').detail, /turn off optional emails/);
    assert.match(command('alert preferences').detail, /turn off optional emails/);
    assert.match(command('cancel Mintea subscription').detail, /manage an existing Connect subscription/);
    assert.match(command('add real estate').detail, /value you enter/);
    assert.equal(command('remove receipt').href, '/(tabs)/transactions');
    assert.equal(settings('delete account').path, '/security/delete-account');
    for (const [query, path] of [['contact support', '/help'], ['privacy policy', '/privacy']]) {
      assert.equal(settings(query).path, path, query);
      assert.equal(command(query).href, path, query);
    }
  }
});

test('device lock searches lead to the native control or the browser privacy guide', () => {
  const device = { pathname: '/(tabs)/settings', params: { section: 'access', task: 'device' } };
  const guide = { pathname: '/privacy', params: { topic: 'screen' } };
  for (const query of ['Lock Mintea', 'How do I lock the app?', 'app lock', 'device lock', 'device app lock', 'turn on device lock', 'turn off device lock']) {
    assert.deepEqual(searchWorkspaceCommands(query, true)[0]?.href, device, query);
    assert.equal(searchSettings(query, true)[0]?.topic, 'device', query);
    assert.deepEqual(searchWorkspaceCommands(query, false)[0]?.href, guide, query);
    assert.deepEqual(searchSettings(query, false)[0]?.path, guide, query);
    assert.equal(searchWorkspaceCommands(query, true).some(({ id }) => id === 'browser-privacy'), false, query);
    assert.equal(searchWorkspaceCommands(query, false).some(({ id }) => id === 'device-lock'), false, query);
  }
  assert.equal(searchWorkspaceCommands('security and device access', true)[0]?.id, 'access-settings');
  assert.equal(searchWorkspaceCommands('two factor sign-in', true)[0]?.id, 'mfa');
  assert.equal(searchSettings('device app lock', true)[0]?.topic, 'device');
  assert.equal(searchSettings('fingerprint', true)[0]?.topic, 'device');
  assert.deepEqual(searchSettings('fingerprint', false), []);
});

test('screen privacy searches open the same Overview control on web and native', () => {
  const overview = { pathname: '/(tabs)/dashboard', params: { task: 'overview-privacy' } };
  for (const phrase of ['hide balance', 'hide balances', 'Show balances', 'How do I hide my balances?',
    'hide overview details', 'mask balances', 'screen privacy', 'privacy mode']) {
    for (const native of [true, false]) {
      assert.deepEqual(searchWorkspaceCommands(phrase, native)[0]?.href, overview, phrase);
      assert.deepEqual(searchSettings(phrase, native)[0]?.path, overview, phrase);
    }
  }
});

test('discarding one bank phone draft preserves the other connection and profile drafts', () => {
  const blank = { bankPhones: {} };
  assert.equal(settingsDraftCount(blank), 0);
  const name = { value: 'New name', profile: { id: 'viewer', household_id: 'home', updated_at: 'reviewed', display_name: 'Old name' } };
  const timezone = { value: 'America/Los_Angeles', profile: { id: 'viewer', household_id: 'home', timezone: 'UTC' } };
  const bankA = { value: '', item: { id: 'bank-a', household_id: 'home', owner_user_id: 'viewer', plaid_phone_number: '+14155550100' } };
  const bankB = { value: '+14155550101', item: { id: 'bank-b', household_id: 'home', owner_user_id: 'viewer', plaid_phone_number: null } };
  const first = updateBankPhoneDraft({ ...blank, name, timezone }, 'bank-a', bankA);
  const second = updateBankPhoneDraft(first, 'bank-b', bankB);
  assert.deepEqual(first.bankPhones, { 'bank-a': bankA });
  assert.equal(settingsDraftCount(second), 4);
  for (const query of ['draft', ' Drafts ', 'Unsaved drafts']) {
    const destinations = searchSettings(query, false, second);
    assert.deepEqual(destinations.map(({ topic }) => topic), ['name', 'timezone', 'connections']);
    assert.match(destinations.at(-1).detail, /2 phone drafts/);
    assert.doesNotMatch(JSON.stringify(destinations), /New name|America|415555|bank-a|bank-b/);
    assert.deepEqual(searchSettings(query, false, blank), []);
  }
  assert.deepEqual(second.bankPhones, { 'bank-a': bankA, 'bank-b': bankB });
  const discarded = updateBankPhoneDraft(second, 'bank-a', undefined);
  assert.deepEqual(discarded, { name, timezone, bankPhones: { 'bank-b': bankB } });
  assert.equal(settingsDraftCount(discarded), 3);
  assert.equal(settingsDraftCount(updateBankPhoneDraft({ bankPhones: { 'bank-b': bankB } }, 'bank-b', undefined)), 0);
});

test('a settings draft can be reviewed only against the original user, household, and connection', () => {
  const profile = { id: 'reader', household_id: 'reviewed-home' };
  assert.equal(sameSettingsProfile(profile, { ...profile, timezone: 'UTC' }), true);
  assert.equal(sameSettingsProfile(profile, { ...profile, household_id: 'new-home' }), false);
  assert.equal(sameSettingsProfile(profile, { ...profile, id: 'other-reader' }), false);
  const bank = { id: 'bank', household_id: 'reviewed-home', owner_user_id: 'reader' };
  assert.equal(sameSettingsConnection(bank, { ...bank, plaid_phone_number: null }), true);
  assert.equal(sameSettingsConnection(bank, { ...bank, household_id: 'new-home' }), false);
  assert.equal(sameSettingsConnection(bank, { ...bank, owner_user_id: 'other-reader' }), false);
  assert.equal(sameSettingsConnection(bank, { ...bank, id: 'other-bank' }), false);
});
