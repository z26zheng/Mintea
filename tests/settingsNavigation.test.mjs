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
    assert.equal(resolveSettingsTask(section, task, false), task === 'section' ? null : task);
  }
  for (const [phrase, task] of [
    ['change display name', 'name'], ['time zone', 'timezone'], ['dark mode', 'appearance'],
    ['sign out', 'session'], ['change password', 'password'], ['forgot password', 'password'], ['bank connections', 'connections'], ['connect bank', 'connect'],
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
    assert.equal(searchWorkspaceCommands(phrase)[0]?.id, 'session', phrase);
    for (const native of [false, true]) assert.equal(searchSettings(phrase, native)[0]?.topic, 'session', phrase);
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
  assert.equal(searchSettings('device app lock', true)[0]?.topic, 'device');
  assert.deepEqual(searchSettings('device app lock', false), []);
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
