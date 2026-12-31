import assert from 'node:assert/strict';
import test from 'node:test';
import productionSupabase from '../scripts/production-supabase.json' with { type: 'json' };

import {
  AUTH_INTENT_TTL_MS,
  WEB_TASK_TTL_MS,
  accountReturnPath,
  authKeyboardSubmission,
  authReturnFailureMessage,
  authenticatorCodeInput,
  authReturnPath,
  browserAuthReturnUrl,
  cleanAuthReturn,
  completedPasswordReset,
  createAuthTask,
  familyInviteDestination,
  familyInviteFromFragment,
  familyInviteFromLinkParams,
  familySwitchDestination,
  nativeAccountReturnPath,
  normalizeAuthMode,
  normalizeInviteToken,
  normalizeSignInStatus,
  passwordResetPrefill,
  productionFamilyInviteUrl,
  readAuthIntent,
  readAuthReturn,
  readFamilyInvitationInput,
  readAuthTaskIntent,
  readNativeOAuthAttempt,
  readRecoveryRecord,
  signedInDestination,
  signInDestinationHint,
  validateAuthEmail,
  validateAuthPassword,
  signInStatusCopy,
  revokeCurrentDeviceSession,
  webAuthTask,
  webAuthCode,
} from '../apps/mintea/lib/authFlow.ts';
import { configuredMinteaOrigin, legacyMinteaOrigin, publishedMinteaOrigin } from '../apps/mintea/lib/siteUrl.js';

test('pasted authenticator codes retain leading zeroes and ignore separators before applying the input limit', () => {
  assert.equal(authenticatorCodeInput(' 012 345 '), '012345');
  assert.equal(authenticatorCodeInput('012-345'), '012345');
  assert.equal(authenticatorCodeInput('012'), '012');
  assert.equal(authenticatorCodeInput('01234567'), '012345');
});

test('normalizes only supported sign-in status values', () => {
  assert.equal(normalizeSignInStatus('signed-out'), 'signed-out');
  assert.equal(normalizeSignInStatus(['switch-account']), 'switch-account');
  assert.equal(normalizeSignInStatus('unknown'), null);
  assert.equal(normalizeSignInStatus(undefined), null);
});

test('native OAuth attempts from before the switch flag use normal sign-in', () => {
  const saved = { id: 'fixture', provider: 'apple', expiresAt: 10, destination: '/bills' };
  for (const switching of [undefined, false, 'true']) {
    const attempt = readNativeOAuthAttempt(JSON.stringify({ ...saved, switching }));
    assert.equal(attempt.switching, false);
    assert.equal(attempt.destination, '/bills');
  }
  assert.equal(readNativeOAuthAttempt(JSON.stringify({ ...saved, switching: true })).switching, true);
});

test('native sign-in keeps fixed account tasks without a raw URL or web form', () => {
  const parse = (destination) => readNativeOAuthAttempt(JSON.stringify({
    id: 'fixture', provider: 'google', expiresAt: 10, destination,
  })).destination;
  for (const kind of ['bill-subscriptions', 'bank-connections', 'alert-preferences', 'email-family', 'email-budget', 'email-weekly-review']) {
    assert.deepEqual(parse({ kind, accountId: 'private' }), { kind });
  }
  for (const value of ['/bills?section=subscriptions', { kind: 'add-transaction' }, { kind: 'transaction-review' },
    { path: '/bills' }, { kind: 'budget-month', month: '2026-11' }, 'https://example.test']) assert.equal(parse(value), null);
});

test('only the explicit signup route mode opens account creation', () => {
  assert.equal(normalizeAuthMode('sign-up'), 'sign-up');
  assert.equal(normalizeAuthMode(['sign-in', 'sign-up']), 'sign-in');
  assert.equal(normalizeAuthMode('anything-else'), 'sign-in');
  assert.equal(normalizeAuthMode(undefined), 'sign-in');
});

test('password reset can prefill a usable email without accepting an incomplete address', () => {
  assert.equal(passwordResetPrefill(' Person@example.com  '), 'Person@example.com');
  assert.equal(passwordResetPrefill('person@example'), '');
  assert.equal(passwordResetPrefill(''), '');
});

test('return copy offers a Google retry while email returns explain an unavailable link', () => {
  assert.match(authReturnFailureMessage('oauth'), /try Google again/);
  assert.match(authReturnFailureMessage('signup'), /expired/);
  assert.equal(authReturnFailureMessage(null), authReturnFailureMessage('recovery'));
});

test('password reset completion stays bound to the reader and waits for recovery to clear', () => {
  const saved = { userId: 'recovery-reader', epoch: 1, invite: null };
  assert.equal(completedPasswordReset(saved, 'recovery-reader', 1, false), saved);
  assert.equal(completedPasswordReset(saved, 'recovery-reader', 1, true), null);
  assert.equal(completedPasswordReset(saved, 'recovery-reader', 2, false), null);
  assert.equal(completedPasswordReset(saved, 'different-reader', 1, false), null);
  assert.equal(completedPasswordReset(saved, undefined, 1, false), null);
});

test('a stored recovery continuation belongs to the exact session as well as the reader', () => {
  const record = JSON.stringify({ userId: 'reader', sessionId: 'reset-session', expiresAt: 100, destination: '/review' });
  assert.deepEqual(readRecoveryRecord(record, 'reader', 'reset-session', 99), { invite: null, destination: '/review' });
  assert.deepEqual(readRecoveryRecord(record, 'reader', 'reset-session', 100), { invite: null, destination: null });
  assert.equal(readRecoveryRecord(record, 'reader', 'new-sign-in', 99), null);
  assert.equal(readRecoveryRecord(record, 'other-reader', 'reset-session', 99), null);
  assert.equal(readRecoveryRecord(JSON.stringify({ userId: 'reader' }), 'reader', 'reset-session', 99), null);
});

test('account switching only suggests Google when the form offers it', () => {
  assert.deepEqual(signInStatusCopy('switch-account', { googleAvailable: true, scope: 'browser' }), {
    googleLabel: 'Choose a Google account',
    notice: 'You’re signed out of Mintea in this browser.',
    subtitle: 'Use a different Google account or enter another email.',
  });
  const native = signInStatusCopy('switch-account', { googleAvailable: false, scope: 'device' });
  assert.equal(native.subtitle, 'Enter the email and password for the other account.');
  assert.equal(native.notice, 'You’re signed out of Mintea on this device.');
  assert.equal(signInStatusCopy('switch-account', { appleAvailable: true, googleAvailable: true, scope: 'device' }).subtitle,
    'Choose a Google account, sign in with Apple, or use email.');
  assert.equal(signInStatusCopy('switch-account', { appleAvailable: true, googleAvailable: false, scope: 'device' }).subtitle,
    'Sign in with Apple or use email.');
  assert.deepEqual(signInStatusCopy('signed-out', { googleAvailable: false, scope: 'browser' }),
    signInStatusCopy('signed-out', { googleAvailable: true, scope: 'browser' }));
  assert.equal(signInStatusCopy(null, { googleAvailable: false, scope: 'device' }), null);
});

test('sign out ends only the current device session', async () => {
  let target;
  const client = {
    auth: { admin: { signOut: async (...args) => { target = args; } } },
  };

  await revokeCurrentDeviceSession(client, 'departing-token');
  assert.deepEqual(target, ['departing-token', 'local']);
});

test('a provider failure leaves completed local sign-out successful', async () => {
  const client = { auth: { admin: { signOut: async () => { throw new Error('Offline'); } } } };
  await revokeCurrentDeviceSession(client, 'departing-token');
});

const invite = 'a'.repeat(64);
const returnOrigin = 'https://mintea.example.com';

test('Family switch routes carry only a continuation marker and accept Mintea invitations', () => {
  assert.deepEqual(familySwitchDestination('/(auth)/sign-in'), {
    pathname: '/(auth)/sign-in', params: { resume: 'family-switch', status: 'switch-account' },
  });
  assert.deepEqual(familySwitchDestination('/family/accept'), { pathname: '/family/accept', params: { resume: 'family-switch' } });
  const settings = { siteUrl: returnOrigin };
  for (const input of [invite, `  ${invite}  `, `${legacyMinteaOrigin}/family/accept#token=${invite}`,
    `${returnOrigin}/family/accept#token=${invite}`, `${returnOrigin}/family/accept?token=${invite}`,
    `mintea://family/accept?token=${invite}`, `mintea://family/accept#token=${invite}`]) {
    assert.equal(readFamilyInvitationInput(input, settings), invite);
  }
  for (const input of [`https://untrusted.example.com/family/accept#token=${invite}`, `${returnOrigin}/outside?token=${invite}`,
    `${returnOrigin}/elsewhere/../family/accept#token=${invite}`, `mintea://family:443/accept#token=${invite}`,
    `mintea://family/accept?token=${invite}&token=${invite}`, `${returnOrigin}/family/accept?token=${invite}#token=${invite}`]) {
    assert.equal(readFamilyInvitationInput(input, settings), null);
  }
});

test('Family URL parameters and pasted links reject ambiguous tokens', () => {
  const other = 'b'.repeat(64);
  const familyLink = returnOrigin + '/family/accept';
  const settings = { siteUrl: returnOrigin };
  assert.equal(familyInviteFromLinkParams([invite], undefined), invite);
  assert.equal(familyInviteFromLinkParams(undefined, `token=${invite}`), invite);
  for (const [token, fragment, suffix] of [
    [[invite, other], undefined, `?token=${invite}&token=${other}`],
    [invite, `token=${other}`, `?token=${invite}#token=${other}`],
    [invite, 'invalid', `?token=${invite}#invalid`],
    [invite, '', `?token=${invite}#`],
    ['', `token=${invite}`, `?token=#token=${invite}`],
    [undefined, 'token=oops', '#token=oops'],
  ]) {
    assert.equal(familyInviteFromLinkParams(token, fragment), null, suffix);
    assert.equal(readFamilyInvitationInput(familyLink + suffix, settings), null, suffix);
  }
});

test('published origin normalizes a valid host, defaults when unset, and rejects explicit errors', () => {
  assert.equal(configuredMinteaOrigin(), null);
  assert.equal(configuredMinteaOrigin(''), null);
  assert.equal(publishedMinteaOrigin(''), 'https://mintea-ai.app');
  assert.equal(publishedMinteaOrigin('HTTPS://MINTEA.Example.com/'), returnOrigin);
  for (const value of [' ', 'mintea.example.com', 'https://mintea.local',
    'http://mintea.example.com', 'https://127.0.0.1', 'https://localhost', 'https://[::1]',
    `${returnOrigin}:443`, `${returnOrigin}/.`, `${returnOrigin}/app`, `${returnOrigin}?`, `${returnOrigin}#`,
    `${returnOrigin}\\`, `${returnOrigin}\n`, 'https://user:pass@mintea.example.com', 'https://%6dintea.example.com']) {
    assert.throws(() => publishedMinteaOrigin(value), /^Error: Set EXPO_PUBLIC_MINTEA_SITE_URL /);
  }
});

test('browser auth callbacks stay on the initiating approved origin', () => {
  const previewOrigin = 'https://preview.example.com';
  const settings = { siteUrl: returnOrigin, previewOrigin, authUrl: 'https://fixture.supabase.co' };
  for (const origin of [returnOrigin, legacyMinteaOrigin, previewOrigin]) {
    assert.equal(browserAuthReturnUrl('signup', 'attempt', origin, settings), `${origin}/auth/callback?flow=signup&attempt=attempt`);
    assert.equal(browserAuthReturnUrl('recovery', 'attempt', origin, settings), `${origin}/reset-password?flow=recovery&attempt=attempt`);
  }
  const local = 'http://127.0.0.1:8060';
  for (const origin of ['https://other.example.com', `${returnOrigin}/somewhere`, `${returnOrigin}:443`, local]) {
    assert.equal(browserAuthReturnUrl('signup', 'attempt', origin, settings), null);
  }
  const expected = `${local}/auth/callback?flow=oauth&attempt=attempt`;
  assert.equal(browserAuthReturnUrl('oauth', 'attempt', local, { ...settings, authUrl: 'http://localhost:54321' }), expected);
  assert.equal(browserAuthReturnUrl('oauth', 'attempt', local, { ...settings, previewOrigin: local }), expected);
  assert.equal(browserAuthReturnUrl('oauth', 'attempt', local, { ...settings, previewOrigin: 'http://127.0.0.1:8061' }), null);
  const malformed = { ...settings, siteUrl: `${returnOrigin}:443` };
  assert.equal(browserAuthReturnUrl('oauth', 'attempt', returnOrigin, malformed), null);
  assert.equal(browserAuthReturnUrl('oauth', 'attempt', legacyMinteaOrigin, malformed),
    `${legacyMinteaOrigin}/auth/callback?flow=oauth&attempt=attempt`);
});

test('the default canonical host is trusted for the production backend only', () => {
  const canonical = 'https://mintea-ai.app';
  const backend = `https://${productionSupabase.projectRef}.supabase.co`;
  const path = '/auth/callback?flow=oauth&attempt=attempt';
  for (const siteUrl of ['', undefined]) {
    const settings = { authUrl: backend, siteUrl };
    assert.equal(browserAuthReturnUrl('oauth', 'attempt', canonical, settings), canonical + path);
    assert.equal(browserAuthReturnUrl('oauth', 'attempt', legacyMinteaOrigin, settings), legacyMinteaOrigin + path);
    assert.equal(browserAuthReturnUrl('oauth', 'attempt', canonical, { ...settings, authUrl: 'https://other.supabase.co' }), null);
  }
  for (const siteUrl of [returnOrigin, `${canonical}/invalid`]) {
    assert.equal(browserAuthReturnUrl('oauth', 'attempt', canonical, { authUrl: backend, siteUrl }), null);
  }
});

test('auth returns allow a dashboard or one validated family invitation', () => {
  assert.deepEqual(signedInDestination([invite]), {
    pathname: '/family/accept',
    params: { token: invite },
  });
  assert.equal(signedInDestination('//different.example'), '/(tabs)/dashboard');
  assert.equal(signedInDestination('/reports'), '/(tabs)/dashboard');
  assert.equal(normalizeInviteToken('a'.repeat(65)), null);
});

test('return destinations are exact account-wide pages, with billing as an alias for Bills', () => {
  assert.equal(signedInDestination(null, accountReturnPath('/review')), '/review');
  assert.equal(signedInDestination(null, accountReturnPath('/notifications')), '/(tabs)/notifications');
  assert.equal(signedInDestination(null, accountReturnPath('/billing')), '/(tabs)/bills');
  assert.equal(signedInDestination(null, accountReturnPath('/security/delete-account')), '/security/delete-account');
  for (const tab of ['dashboard', 'accounts', 'transactions', 'budget', 'bills', 'plan', 'reports', 'more', 'settings']) {
    assert.equal(signedInDestination(null, accountReturnPath(`/${tab}/`)), `/(tabs)/${tab}`);
  }
  for (const path of ['/', '/preview', '/sign-in', '/verify-mfa', '/reset-password', '/auth/callback',
    '/family/accept', '/delete-account', '/security/delete-account?confirm=true', '/quick-action/bills', '/transaction/new', '/account/opaque-id',
    '/transaction/opaque-id', '/notifications/opaque-id', '/review?currency=USD', '/bills#item',
    '//review', '/review/../bills', '%2Freports', 'https://outside.example/review', '/toString']) {
    assert.equal(accountReturnPath(path), null, path);
    assert.equal(signedInDestination(null, path), '/(tabs)/dashboard');
  }
  assert.deepEqual(signedInDestination(invite, '/review'), { pathname: '/family/accept', params: { token: invite } });
});

test('native cold and warm links supply a canonical page without retaining URL parameters', () => {
  assert.equal(nativeAccountReturnPath('mintea://review?currency=USD#ignored'), '/review');
  assert.equal(nativeAccountReturnPath('mintea:///notifications'), '/notifications');
  assert.equal(nativeAccountReturnPath('mintea://billing'), '/bills');
  assert.equal(nativeAccountReturnPath('mintea://security/delete-account?resume=1'), '/security/delete-account');
  for (const url of ['https://outside.example/review', 'mintea://some-host/review', 'mintea:////review',
    'mintea://quick-action/bills', 'mintea://auth/callback?code=sample', 'mintea://reset-password?code=example',
    'mintea://account/opaque-id', 'mintea:///review/../bills', 'mintea://review@outside.example/bills']) {
    assert.equal(nativeAccountReturnPath(url), null, url);
  }
});

test('signed-out web links keep the initial page while Expo has only mounted the tab layout', () => {
  for (const [path, title, href] of [
    ['/budget', 'Budget', '/(tabs)/budget'], ['/reports', 'Reports', '/(tabs)/reports'],
    ['/credit', 'Credit center', '/credit'],
    ['/holdings', 'Investments', '/holdings'], ['/family', 'Family', '/family'],
    ['/review', 'Weekly review', '/review'], ['/billing', 'Bills', '/(tabs)/bills'],
  ]) {
    const url = new URL(`https://example.test${path}/?entry=private#secret`);
    const task = createAuthTask(Date.now, accountReturnPath(url.pathname));
    task.rememberGuarded('/');
    assert.equal(signInDestinationHint(task.peek()), `Sign in to open ${title}.`);
    task.setUser('reader');
    assert.equal(signedInDestination(null, task.take('reader')), href);
    assert.equal(task.take('reader'), null);
  }
  for (const path of ['/transaction/private', '/family/accept', '/budget?email=private', '//outside.test/bills']) {
    assert.equal(createAuthTask(Date.now, path).peek(), null);
    assert.equal(signInDestinationHint(path), undefined);
  }
});

test('a direct link opens Credit center after sign-in and drops all extra data', () => {
  assert.equal(webAuthTask('/credit', '?score=700&card=private&returnTo=elsewhere'), '/credit');
  assert.equal(nativeAccountReturnPath('mintea://credit?score=700#private'), '/credit');
  assert.equal(nativeAccountReturnPath('mintea://credit/700'), null);
  assert.equal(accountReturnPath('/credit?score=700'), null);
  assert.equal(accountReturnPath('/credit/other'), null);
  assert.equal(signedInDestination(null, accountReturnPath('/credit')), '/credit');
});

test('public web entry tasks resume only a fixed action or an allowlisted Budget or review parameter', () => {
  const privateParams = 'accountId=old-account&householdId=old-household&amount=500&description=private&token=secret&returnTo=https://outside.test';
  for (const [pathname, safeSearch, hint, expected] of [
    ['/transaction/new', '', 'Sign in to add a transaction.', '/transaction/new'],
    ['/account/new/', 'transferSetup=private&', 'Sign in to add an account.', '/account/new'],
    ['/import', '', 'Sign in to import transactions.', '/import'],
    ['/budget', 'month=2027-04&', 'Sign in to open Budget.', { pathname: '/(tabs)/budget', params: { month: '2027-04' } }],
    ['/transactions', 'review=1&', 'Sign in to review transactions.', { pathname: '/(tabs)/transactions', params: { review: '1' } }],
  ]) {
    const task = createAuthTask(Date.now, webAuthTask(pathname, `?${safeSearch}${privateParams}`));
    task.rememberGuarded('/', { pathname: '/', search: '' });
    assert.equal(signInDestinationHint(task.peek()), hint);
    task.setUser('first-reader');
    assert.deepEqual(signedInDestination(null, task.take('first-reader'), true), expected);
    assert.equal(task.take('first-reader'), null);
  }

  for (const path of ['https://outside.test/import', '//outside.test/import', '/account/old-id', '/transaction/private-id',
    '/transaction/new?accountId=old', '/transaction%2Fnew', '/transaction/archive/../new', '/account/new-property', '/import/old-id']) {
    assert.equal(webAuthTask(path, '?month=2027-04&review=1'), null, path);
  }
  assert.deepEqual(webAuthTask('/budget', '?month=2027-01-01'), { kind: 'budget-month', month: '2027-01' });
  for (const month of ['1899-12', '2027-01-02', '2027-13', '2027-00', '10000-01', '2027-0', '2027-01&month=2027-02']) {
    assert.equal(webAuthTask('/budget', `?month=${month}`), '/budget', month);
  }
  for (const review of ['0', '1&review=1', 'true', 'private-id']) {
    assert.equal(webAuthTask('/transactions', `?review=${review}`), '/transactions', review);
  }
});

test('Subscriptions sign-in links keep only one unambiguous section on the exact Bills path', () => {
  const continuation = { kind: 'bill-subscriptions' };
  const destination = { pathname: '/(tabs)/bills', params: { section: 'subscriptions' } };
  const query = '?section=subscriptions&accountId=private&returnTo=https://outside.test';
  assert.deepEqual(webAuthTask('/bills/', query), continuation);
  assert.deepEqual(signedInDestination(null, continuation, true), destination);
  assert.equal(signInDestinationHint(continuation), 'Sign in to open Subscriptions.');
  assert.deepEqual(signedInDestination(invite, continuation, true), familyInviteDestination('/family/accept', invite, true));

  for (const query of [
    '?section=Subscriptions', '?section=upcoming', '?section=subscriptions&section=subscriptions',
    '?section=subscriptions&section=calendar', '?section=subscriptions&fromOverview=cancel',
    '?section=subscriptions&fromOverview=calendar', '?section=subscriptions&fromStatement=private', '?fromOverview=cancel',
  ]) {
    assert.equal(webAuthTask('/bills', query), '/bills', query);
    const task = createAuthTask();
    task.receiveNative(`mintea://bills${query}`);
    assert.equal(task.peek(), '/bills', query);
  }
  assert.equal(webAuthTask('/billing', query), '/bills');
  assert.equal(webAuthTask('/accounts', query), '/accounts');
  assert.equal(webAuthTask('/bills/untrusted', query), null);

  const task = createAuthTask();
  task.receiveNative(`mintea:///bills/${query}#section=calendar`, true);
  task.rememberGuarded('/bills');
  assert.deepEqual(task.peek(), continuation);
  task.setUser('reader');
  assert.deepEqual(signedInDestination(null, task.take('reader')), destination);
  assert.equal(task.take('reader'), null);

  const fragment = createAuthTask();
  fragment.receiveNative('mintea://bills#section=subscriptions');
  assert.equal(fragment.peek(), '/bills');
});

test('stored Subscriptions tasks require the matching auth attempt and stay out of password recovery', () => {
  const continuation = { kind: 'bill-subscriptions' };
  for (const flow of ['signup', 'oauth', 'recovery']) {
    const info = { flow, attempt: 'fixture' };
    const record = JSON.stringify({ ...info, expiresAt: 100, path: { ...continuation, params: { section: 'calendar', billId: 'private' } } });
    for (const web of [true, false]) {
      assert.deepEqual(readAuthTaskIntent(record, info, 99, web), flow === 'recovery' ? null : continuation);
      assert.equal(readAuthTaskIntent(record, { ...info, attempt: 'wrong' }, 99, web), null);
      assert.equal(readAuthTaskIntent(record, info, 100, web), null);
    }
  }
  const task = createAuthTask();
  task.setUser('reader');
  task.receiveNative('mintea://bills?section=subscriptions', true);
  task.arrived('/bills');
  assert.equal(task.take('reader'), null);
});

test('email links preserve only their allowlisted tasks through sign-in', () => {
  const routes = [
    ['/notifications', '?pane=preferences', 'alert-preferences', 'Sign in to open Alerts preferences.',
      { pathname: '/(tabs)/notifications', params: { pane: 'preferences' } }],
    ['/settings', '?section=banks&task=connections', 'bank-connections', 'Sign in to review bank connections.',
      { pathname: '/(tabs)/settings', params: { section: 'banks', task: 'connections' } }],
    ['/family', '?from=email', 'email-family', 'Sign in to review Family access.',
      { pathname: '/family', params: { task: 'people' } }],
    ['/budget', '?from=email', 'email-budget', 'Sign in to open Budget.', '/(tabs)/budget'],
    ['/review', '?from=email', 'email-weekly-review', 'Sign in to open Weekly review.', '/review'],
  ];
  const id = '12345678-1234-4234-8234-123456789abc';
  const signIn = { pathname: '/sign-in', search: `?task=${id}`, hash: '' };
  for (const [path, search, kind, hint, expected] of routes) {
    const items = new Map();
    const create = (location) => createAuthTask(() => 1000, webAuthTask(location.pathname, location.search), {
      location, newId: () => id,
      storage: () => ({ getItem: (key) => items.get(key) ?? null, setItem: (key, data) => items.set(key, data),
        removeItem: (key) => items.delete(key) }),
    });
    const first = create({ pathname: path, search });
    assert.equal(first.prepareWebSignIn(), id);
    assert.equal(signInDestinationHint(first.peek()), hint);
    const reloaded = create(signIn);
    const finish = reloaded.beginWebPasswordSignIn(signIn, {});
    reloaded.setUser('reader');
    finish('accepted', signIn);
    assert.equal(reloaded.take('another-reader'), null);
    assert.deepEqual(signedInDestination(null, reloaded.take('reader'), true), expected);
    assert.equal(reloaded.take('reader'), null);

    const oauth = { flow: 'oauth', attempt: 'fixture' };
    const saved = JSON.stringify({ ...oauth, expiresAt: 1100, path: { kind } });
    assert.deepEqual(readAuthTaskIntent(saved, oauth, 1000, true), { kind });
    assert.equal(readAuthTaskIntent(saved, { ...oauth, attempt: 'different' }, 1000, true), null);

    const native = createAuthTask();
    native.receiveNative(`mintea://${path.slice(1)}${search}`);
    native.rememberGuarded(path);
    native.setUser('reader');
    assert.deepEqual(signedInDestination(null, native.take('reader')), expected);

    const mfa = create({ pathname: '/sign-in', search: '' });
    mfa.setUser('reader');
    mfa.rememberGuarded(path, { pathname: path, search });
    assert.deepEqual(signedInDestination(null, mfa.take('reader'), true), expected);

    const duplicate = search.slice(1).split('&')[0];
    for (const invalid of ['', 'group=private', `${search}&${duplicate}`, `${search}&accountId=private`,
      `${search}&returnTo=https://outside.test`]) {
      assert.equal(webAuthTask(path, invalid), path, invalid);
      assert.equal(create({ pathname: path, search: invalid }).prepareWebSignIn(), null, invalid);
      const fallback = createAuthTask();
      fallback.receiveNative(`mintea://${path.slice(1)}${invalid ? '?' + invalid.replace(/^\?/, '') : ''}`);
      assert.equal(fallback.peek(), path, invalid);
    }
  }
  assert.equal(signInDestinationHint('/notifications'), 'Sign in to open Alerts.');
  assert.equal(webAuthTask('/settings', '?section=banks&task=connect'), '/settings');
  assert.equal(webAuthTask('/settings', '?section=profile&task=connections'), '/settings');
  assert.equal(webAuthTask('/notifications', '?pane=inbox'), '/notifications');
});

test('public web tasks are discarded on sign-out, account replacement and authenticated bootstrap', async () => {
  const original = { pathname: '/budget', search: '?month=2027-04' };
  const task = createAuthTask(Date.now, webAuthTask(original.pathname, original.search));
  task.rememberGuarded('/budget', { pathname: '/', search: '' });
  assert.deepEqual(task.peek(), { kind: 'budget-month', month: '2027-04' });
  task.setUser('old');
  const oldEpoch = task.getEpoch();
  for (const status of ['signed-out', 'switch-account']) {
    await task.endSession(status, async () => {
      assert.equal(task.peek(), null);
      task.setUser(null);
      task.rememberGuarded(original.pathname, original);
      assert.equal(task.peek(), null);
    });
    task.setUser('new');
    assert.equal(task.restore({ kind: 'add-account' }, 'old', oldEpoch), false);
    assert.equal(task.take('new'), null);
  }

  const existingSession = createAuthTask(Date.now, webAuthTask('/import'));
  existingSession.discardPublicTask();
  existingSession.setUser('already-signed-in');
  existingSession.rememberGuarded('/import', { pathname: '/import', search: '' });
  assert.equal(existingSession.take('already-signed-in'), null);

  const staleEntry = createAuthTask(Date.now, webAuthTask('/transaction/new'));
  staleEntry.rememberGuarded('/transaction/old-id', { pathname: '/transaction/old-id', search: '' });
  assert.equal(staleEntry.peek(), null);
});

test('only matching web sign-in continuations can restore public tasks from external auth storage', () => {
  const info = { flow: 'oauth', attempt: 'test-attempt' };
  const serialize = (path, fields = {}) => JSON.stringify({ ...info, path, expiresAt: 100, ...fields });
  const record = serialize({ kind: 'budget-month', month: '2027-04', destination: 'https://outside.test' });
  assert.deepEqual(readAuthTaskIntent(record, info, 99, true), { kind: 'budget-month', month: '2027-04' });
  assert.equal(readAuthTaskIntent(record, info, 99), null);
  assert.equal(readAuthTaskIntent(record, info, 100, true), null);
  assert.equal(readAuthTaskIntent(record.replace('"expiresAt":100', '"expiresAt":1e309'), info, 99, true), null);
  assert.equal(readAuthTaskIntent(record, { ...info, attempt: 'different' }, 99, true), null);
  const recovery = { ...info, flow: 'recovery' };
  assert.equal(readAuthTaskIntent(serialize({ kind: 'add-transaction' }, recovery), recovery, 99, true), null);
  for (const value of ['/transaction/new', { kind: 'budget-month', month: '/reports?account=old' }, { kind: 'external' }]) {
    assert.equal(readAuthTaskIntent(serialize(value), info, 99, true), null);
  }
  for (const url of ['mintea://transaction/new', 'mintea://account/new', 'mintea://import/']) {
    assert.equal(nativeAccountReturnPath(url), null);
  }
  assert.equal(signedInDestination(null, { kind: 'add-transaction' }), '/(tabs)/dashboard');
});

test('web sign-in destinations expire, yield to newer pages and cannot carry over to another reader', () => {
  let now = 0;
  const task = createAuthTask(() => now, '/budget');
  now += AUTH_INTENT_TTL_MS;
  assert.equal(task.peek(), null);
  task.rememberGuarded('/plan');
  assert.equal(task.peek(), '/plan');
  task.abandon();
  assert.equal(task.peek(), null);
  const restored = createAuthTask(Date.now, '/bills');
  restored.setUser('reader');
  restored.arrived('/bills');
  assert.equal(restored.peek(), null);
  const changed = createAuthTask(Date.now, '/budget');
  changed.setUser('reader');
  changed.setUser('new-reader');
  assert.equal(changed.take('new-reader'), null);
});

test('a new auth task survives initial session binding and a token refresh and opens once', () => {
  let now = 0;
  const task = createAuthTask(() => now);
  task.rememberGuarded('/review');
  assert.equal(task.peekForExternalFlow(), '/review');
  assert.equal(task.take('anonymous'), null);
  task.setUser('reader');
  task.setUser('reader');
  assert.equal(task.peekForExternalFlow(), null);
  assert.equal(task.take('different-reader'), null);
  assert.equal(task.take('reader'), '/review');
  assert.equal(task.take('reader'), null);
  task.rememberGuarded('/bills');
  now = AUTH_INTENT_TTL_MS;
  assert.equal(task.take('reader'), null);
});

test('an explicit deletion review opens once after sign-in, including after signing out of another account', () => {
  const task = createAuthTask(Date.now, accountReturnPath('/security/delete-account'));
  assert.equal(signInDestinationHint(task.peek()), 'Sign in to open your account deletion review.');
  task.setUser('original');
  assert.equal(task.take('original'), '/security/delete-account');
  task.setUser(null);
  task.rememberGuarded('/security/delete-account');
  assert.equal(task.peek(), null);
  task.requestDeletionReview();
  task.rememberGuarded('/security/delete-account');
  assert.equal(task.peekForExternalFlow(), '/security/delete-account');
  task.setUser('reader');
  assert.equal(task.take('original'), null);
  assert.equal(signedInDestination(null, task.take('reader')), '/security/delete-account');
  assert.equal(task.take('reader'), null);
});

function deletionSignIn() {
  const deletion = '/security/delete-account';
  const id = '12345678-1234-4234-8234-123456789abc';
  const signIn = { pathname: '/sign-in', search: `?task=${id}`, hash: '' };
  const key = 'mintea.web-sign-in-task';
  const items = new Map();
  let now = 1000;
  const create = (location) => createAuthTask(() => now, webAuthTask(location.pathname, location.search), {
    location,
    storage: () => ({
      getItem: (name) => items.get(name) ?? null,
      setItem: (name, value) => items.set(name, value),
      removeItem: (name) => items.delete(name),
    }),
    newId: () => id,
  });
  const initial = create({ pathname: deletion, search: '?resume=1&confirm=true' });
  assert.equal(initial.prepareWebSignIn(), id);
  return { deletion, id, signIn, key, items, initial, create, expire: () => { now += WEB_TASK_TTL_MS; } };
}

test('an intentional switch at Preferences creates a fresh fixed task that survives sign-in reload', async () => {
  const { id, signIn, key, items, initial, create } = deletionSignIn();
  initial.setUser('old-reader');
  const oldEpoch = initial.getEpoch();
  await initial.endSession('switch-account', async () => {
    initial.suppress();
    initial.setUser(null);
    initial.rememberGuarded('/notifications', { pathname: '/notifications', search: '?pane=preferences' });
  }, 'alert-preferences');
  assert.equal(initial.signInStatus(), null);
  assert.equal(initial.restore('/security/delete-account', 'old-reader', oldEpoch), false);
  assert.equal(initial.prepareWebSignIn(), id);
  assert.deepEqual(JSON.parse(items.get(key)), { id, task: { kind: 'alert-preferences' }, expiresAt: 1000 + WEB_TASK_TTL_MS });
  const reload = create(signIn);
  const finish = reload.beginWebPasswordSignIn(signIn, {});
  reload.setUser('other-reader');
  finish('accepted', signIn);
  assert.deepEqual(signedInDestination(null, reload.take('other-reader'), true),
    { pathname: '/(tabs)/notifications', params: { pane: 'preferences' } });
  assert.equal(reload.take('other-reader'), null);
});

test('an ordinary, failed, expired or misdirected exit cannot carry Alerts to the next account', async () => {
  for (const scenario of ['ordinary', 'failed', 'expired', 'different', 'extra', 'replaced', 'sign-out']) {
    const { initial, expire } = deletionSignIn();
    initial.setUser('old-reader');
    const leave = async () => {
      if (scenario === 'failed') throw new Error('offline');
      initial.setUser(scenario === 'replaced' ? 'third-reader' : null);
    };
    const exit = initial.endSession(scenario === 'sign-out' ? 'signed-out' : 'switch-account',
      leave, scenario === 'ordinary' ? undefined : 'alert-preferences');
    if (scenario === 'failed') {
      await assert.rejects(exit, /offline/);
      initial.setUser(null);
    } else await exit;
    if (scenario === 'replaced') initial.setUser(null);
    if (scenario === 'expired') expire();
    if (scenario === 'different') initial.rememberGuarded('/budget');
    if (scenario === 'extra') initial.rememberGuarded('/notifications', { pathname: '/notifications', search: '?pane=preferences&private=1' });
    initial.rememberGuarded('/notifications', { pathname: '/notifications', search: '?pane=preferences' });
    assert.equal(initial.peek(), null, scenario);
    assert.equal(initial.prepareWebSignIn(), null, scenario);
    initial.setUser('new-reader');
    assert.equal(initial.take('new-reader'), null, scenario);
  }
});

test('a reset retains only the current Preferences entry until departure, expiration or an unrelated sign-in', () => {
  const { id, signIn, key, items, create, expire } = deletionSignIn();
  const preferences = { kind: 'alert-preferences' };
  const prepare = () => {
    items.set(key, JSON.stringify({ id, task: preferences, expiresAt: 1000 + WEB_TASK_TTL_MS }));
    return create(signIn);
  };
  const reset = { pathname: '/forgot-password', search: `?task=${id}&setup=google` };
  for (const invalid of [
    { ...reset, search: reset.search + '&task=' + id }, { ...reset, search: '?setup=google' },
    { ...reset, search: reset.search.replace('google', 'account-invite') }, { ...reset, hash: '#other' },
    { ...reset, search: reset.search + '&reader=private' }, { pathname: '/help', search: `?topic=sign-in&task=${id}` },
  ]) {
    const task = prepare();
    assert.equal(task.closeWebSignIn(signIn, id), id);
    assert.equal(items.has(key), false);
    assert.equal(task.peekForExternalFlow(invalid), null);
    task.leaveWebSignIn(id, invalid);
    assert.equal(task.peekForExternalFlow(reset), null);
  }
  assert.equal(prepare().closeWebSignIn(signIn, 'unrelated'), null);
  assert.equal(prepare().closeWebSignIn({ ...signIn, hash: '#invite' }, id), null);
  const current = prepare();
  current.closeWebSignIn(signIn, id);
  current.leaveWebSignIn(id, reset);
  assert.deepEqual(current.peekForExternalFlow(reset), preferences);
  current.retireWebSignInForReset(reset);
  assert.deepEqual(current.peekForExternalFlow(reset), preferences, 'a replacement link can retain the same purpose');
  current.setUser('other-reader');
  assert.equal(current.take('other-reader'), null);
  const stale = prepare();
  stale.closeWebSignIn(signIn, id);
  expire();
  assert.equal(stale.peekForExternalFlow(reset), null);
});

test('a refreshed deletion sign-in stores only the review route and restores it once after local sign-in', () => {
  const { deletion, id, signIn, key, items, create } = deletionSignIn();
  assert.deepEqual(JSON.parse(items.get(key)), { id, task: deletion, expiresAt: 1000 + WEB_TASK_TTL_MS });
  const refreshed = create(signIn);
  assert.equal(signInDestinationHint(refreshed.peek()), 'Sign in to open your account deletion review.');
  const form = {};
  const finish = refreshed.beginWebPasswordSignIn(signIn, form);
  assert.equal(typeof finish, 'function');
  assert.equal(items.has(key), false);
  finish('retry', signIn);
  const retry = refreshed.beginWebPasswordSignIn(signIn, form);
  assert.equal(typeof retry, 'function');
  refreshed.setUser('reader');
  retry('accepted', signIn);
  assert.equal(refreshed.take('different-reader'), null);
  assert.equal(signedInDestination(null, refreshed.take('reader')), deletion);
  assert.equal(refreshed.take('reader'), null);
});

test('an unmatched, expired, or replaced deletion entry cannot open a review', () => {
  for (const query of ['&status=switch-account', '&status=signed-out', '&resume=family-switch', '&invite=other', '&task=duplicate']) {
    const { signIn, create } = deletionSignIn();
    assert.equal(create({ ...signIn, search: signIn.search + query }).peek(), null, query);
  }
  const { signIn, create, expire, key, items } = deletionSignIn();
  assert.equal(create({ pathname: '/sign-in', search: '' }).peek(), null);
  assert.equal(create({ ...signIn, hash: '#invitation' }).peek(), null);
  const stored = JSON.parse(items.get(key));
  for (const task of ['/accounts', '/security/delete-account?resume=1', 'https://outside.test']) {
    items.set(key, JSON.stringify({ ...stored, task }));
    assert.equal(create(signIn).peek(), null, task);
  }
  items.set(key, JSON.stringify(stored));
  assert.equal(create({ pathname: '/accounts', search: '' }).prepareWebSignIn(), null);
  expire();
  assert.equal(create(signIn).peek(), null);
});

test('deletion sign-in continues through its Help article and reset form with only the fixed review path', () => {
  const { deletion, id, signIn, create } = deletionSignIn();
  const task = create(signIn);
  const help = { pathname: '/help', search: `?topic=sign-in&task=${id}` };
  const reset = { pathname: '/forgot-password', search: `?task=${id}` };
  task.leaveWebSignIn(id, help);
  assert.equal(task.canUseDeletionRecoveryTask(id), true);
  assert.equal(task.peekForExternalFlow(help), null);
  task.leaveWebSignIn(id, reset);
  assert.equal(task.peekForExternalFlow(reset), deletion);
  task.leaveWebSignIn(id, { pathname: '/help', search: '' });
  assert.equal(task.peekForExternalFlow(reset), null);
});

test('a stale, unrelated or modified Help and reset address cannot claim deletion review', () => {
  const { id, signIn, create, expire, items, key } = deletionSignIn();
  const saved = items.get(key);
  const help = { pathname: '/help', search: `?topic=sign-in&task=${id}` };
  const reset = { pathname: '/forgot-password', search: `?task=${id}` };
  assert.equal(create(help).canUseDeletionRecoveryTask(id), false);
  assert.equal(create(reset).peekForExternalFlow(reset), null);
  for (const invalid of [
    { ...help, search: help.search + '&task=duplicated' },
    { ...help, search: help.search.replace('sign-in', 'invitation') },
    { ...help, hash: '#details' },
    { ...reset, search: reset.search + '&setup=account-invite' },
  ]) {
    items.set(key, saved);
    const task = create(signIn);
    task.leaveWebSignIn(id, invalid);
    assert.equal(task.canUseDeletionRecoveryTask(id), false);
    assert.equal(task.peekForExternalFlow(invalid), null);
  }
  items.set(key, saved);
  const otherTabLogin = create(signIn);
  otherTabLogin.leaveWebSignIn(id, help);
  otherTabLogin.setUser('other-reader');
  assert.equal(otherTabLogin.canUseDeletionRecoveryTask(id), false);
  assert.equal(otherTabLogin.take('other-reader'), null);
  items.set(key, saved);
  const stale = create(signIn);
  stale.leaveWebSignIn(id, help);
  expire();
  assert.equal(stale.canUseDeletionRecoveryTask(id), false);
  assert.equal(stale.peekForExternalFlow(reset), null);
});

test('Family People review is a fresh fixed task on web and native, with no invitation parameters', async () => {
  for (const platform of ['web', 'ios', 'android']) {
    const web = platform === 'web';
    const location = { pathname: '/family', search: '?task=people' };
    const options = web ? {
      location,
      newId: () => '12345678-1234-4234-8234-123456789abc',
      storage: () => ({ getItem: () => null, setItem: () => {}, removeItem: () => {} }),
    } : undefined;
    const task = createAuthTask(Date.now, null, options);
    task.setUser('old-reader');
    await task.endSession('switch-account', async () => { task.setUser(null); });
    const epoch = task.getEpoch();
    task.requestFamilyPeopleReview();
    task.rememberGuarded('/family', web ? location : undefined);
    const id = task.prepareWebSignIn();
    const signIn = { pathname: '/sign-in', search: `?task=${id}` };
    const claim = web ? task.beginWebPasswordSignIn(signIn, {}) : null;
    assert.equal(task.signInStatus(), null);
    assert.equal(task.restore('/accounts', null, epoch), false);
    task.setUser('reader');
    claim?.('accepted', signIn);
    assert.deepEqual(signedInDestination(null, task.take('reader'), web),
      { pathname: '/family', params: { task: 'people' } });
    assert.equal(task.take('reader'), null);
  }
});

test('a deletion sign-in is retired on abandon, account switch, sign-out, or an unrelated sign-in', async () => {
  for (const action of ['abandon', 'navigation', 'switch-account', 'signed-out', 'unrelated']) {
    const { id, signIn, initial, create, items, key } = deletionSignIn();
    const refreshed = create(signIn);
    if (action === 'abandon') refreshed.abandon();
    else if (action === 'navigation') refreshed.leaveWebSignIn(id, { pathname: '/help', search: '' });
    else if (action === 'unrelated') {
      initial.setUser('unrelated-reader');
      assert.equal(initial.take('unrelated-reader'), null);
    } else {
      refreshed.setUser('previous-reader');
      await refreshed.endSession(action, async () => {
        assert.equal(refreshed.peek(), null);
        refreshed.setUser(null);
      });
    }
    assert.equal(items.has(key), false, action);
    assert.equal(create(signIn).peek(), null, action);
  }
});

test('the switch prompt is local to the intentional sign-out and cannot outlive a new sign-in', async () => {
  const task = createAuthTask();
  task.setUser('old');
  await assert.rejects(task.endSession('switch-account', async () => { throw new Error('offline'); }), /offline/);
  task.setUser(null);
  assert.equal(task.signInStatus(), null);
  task.setUser('old');
  const settled = Promise.withResolvers();
  const done = task.endSession('switch-account', () => settled.promise);
  assert.equal(task.signInStatus(), null);
  task.setUser(null);
  assert.equal(task.signInStatus(), 'switch-account');
  assert.equal(createAuthTask().signInStatus(), null);
  task.setUser('new');
  settled.resolve();
  await done;
  task.setUser(null);
  assert.equal(task.signInStatus(), null);
  task.setUser('new');
  await task.endSession('signed-out', async () => { task.setUser(null); });
  assert.equal(task.signInStatus(), 'signed-out');
  task.receiveNative('mintea://transactions');
  assert.equal(task.signInStatus(), null);
  assert.equal(task.peek(), '/transactions');
});

test('sign-out drops the old screen and expires an in-flight callback, while a new native link starts a new task', () => {
  const task = createAuthTask();
  task.setUser('original');
  task.rememberGuarded('/notifications');
  const previousEpoch = task.getEpoch();
  task.setUser(null);
  task.rememberGuarded('/notifications');
  assert.equal(task.peek(), null);
  assert.equal(task.restore('/review', 'different', previousEpoch), false);
  task.receiveNative('mintea://billing');
  task.setUser('different');
  assert.equal(task.take('different'), '/bills');

  task.rememberGuarded('/accounts');
  task.setUser('another');
  assert.equal(task.isUser('different'), false);
  assert.equal(task.isUser('another'), true);
  assert.equal(task.take('another'), null);
});

test('a native cold launch already linked by Router retires its fallback task', () => {
  const task = createAuthTask();
  task.setUser('reader');
  task.receiveNative('mintea://review', true);
  assert.equal(task.peek(), '/review');
  task.arrived('/review');
  assert.equal(task.take('reader'), null);
  task.receiveNative('mintea://notifications');
  assert.equal(task.peek(), null);
});

test('a late native launch read never replaces a newer protected page or reopens a consumed page', () => {
  const task = createAuthTask();
  task.receiveNative('mintea://bills');
  task.receiveNative('mintea://review', true);
  assert.equal(task.peek(), '/bills');
  task.setUser('reader');
  assert.equal(task.take('reader'), '/bills');
  task.receiveNative('mintea://review', true);
  assert.equal(task.peek(), null);

  const callback = createAuthTask();
  callback.receiveNative('mintea://auth/callback?flow=oauth&code=sample');
  callback.receiveNative('mintea://notifications', true);
  assert.equal(callback.peek(), '/notifications');
});

test('external auth tasks require the matching flow and unexpired attempt and bind to the resulting reader', () => {
  const info = { flow: 'recovery', attempt: 'sample-attempt' };
  const record = JSON.stringify({ ...info, path: '/review', expiresAt: 100 });
  assert.equal(readAuthTaskIntent(record, info, 99), '/review');
  assert.equal(readAuthTaskIntent(record, info, 100), null);
  assert.equal(readAuthTaskIntent(record, { ...info, flow: 'oauth' }, 99), null);
  assert.equal(readAuthTaskIntent(record, { ...info, attempt: 'other' }, 99), null);
  assert.equal(readAuthTaskIntent(JSON.stringify({ ...info, path: '/transaction/id', expiresAt: 100 }), info, 99), null);
  assert.equal(readAuthTaskIntent(JSON.stringify({ ...info, path: '/review#id', expiresAt: 100 }), info, 99), null);

  const task = createAuthTask();
  const initialEpoch = task.getEpoch();
  task.setUser('recovery-reader');
  assert.equal(task.restore(readAuthTaskIntent(record, info, 99), 'recovery-reader', initialEpoch), true);
  assert.equal(task.restore('/bills', 'another-reader', initialEpoch), false);
  assert.equal(task.take('recovery-reader'), '/review');
});

test('OAuth, signup, and recovery redirect URLs contain only a flow and opaque attempt', () => {
  assert.equal(authReturnPath('oauth'), '/auth/callback?flow=oauth');
  assert.equal(authReturnPath('signup', 'example-attempt'), '/auth/callback?flow=signup&attempt=example-attempt');
  assert.equal(authReturnPath('recovery', 'example-attempt'), '/reset-password?flow=recovery&attempt=example-attempt');
  assert.deepEqual(readAuthReturn(`mintea://auth/callback?flow=signup&attempt=example-attempt&code=sample`), {
    flow: 'signup', attempt: 'example-attempt', hasCode: true, hasTokens: false, hasError: false,
  });
  assert.equal(readAuthReturn('mintea:///reset-password?code=sample').flow, 'recovery');
  assert.equal(readAuthReturn(`${returnOrigin}/reports?flow=signup&code=sample`).hasCode, false);
});

test('web auth accepts one PKCE code on the issued routes and refuses mixed credentials', () => {
  assert.equal(webAuthCode(`${returnOrigin}/auth/callback?flow=oauth&code=sample`), 'sample');
  assert.equal(webAuthCode(`${returnOrigin}/reset-password?code=sample`), 'sample');
  for (const suffix of [
    '/reports?code=sample', '/auth/callback?code=sample&code=', '/auth/callback?code=sample#error=expired',
    '/auth/callback?code=sample#access_token=legacy', '/auth/callback#refresh_token=legacy',
    '/auth/callback?code=sample#code=other', '/auth/callback#code=other', '/reset-password',
  ]) assert.equal(webAuthCode(`${returnOrigin}${suffix}`), null);
});

test('a provider token in either part of a return disqualifies an otherwise valid code', () => {
  for (const route of ['/', '/auth/callback', '/reset-password']) {
    for (const field of ['provider_token', 'provider_refresh_token']) {
      for (const separator of ['&', '#']) {
        const href = `${returnOrigin}${route}?code=sample${separator}${field}=fixture`;
        assert.equal(readAuthReturn(href).hasTokens, true);
        assert.equal(webAuthCode(href), null);
        assert.equal(cleanAuthReturn(href), route);
      }
    }
  }
});

test('auth return cleanup drops response parameters and leaves unrelated parameters intact', () => {
  assert.equal(
    cleanAuthReturn(`${returnOrigin}/auth/callback?flow=signup&attempt=sample&code=sample&source=test#access_token=sample&refresh_token=sample`),
    '/auth/callback?flow=signup&source=test',
  );
  assert.equal(
    cleanAuthReturn(`${returnOrigin}/reset-password?error=access_denied&error_description=sample`),
    '/reset-password',
  );
  assert.equal(cleanAuthReturn(`${returnOrigin}/#features`), '/#features');
});

test('invitation intent must match the return and expire on schedule', () => {
  const info = { flow: 'signup', attempt: 'example-attempt' };
  const serialized = JSON.stringify({ ...info, invite, expiresAt: 100 });
  assert.equal(readAuthIntent(serialized, info, 99), invite);
  assert.equal(readAuthIntent(serialized, info, 100), null);
  assert.equal(readAuthIntent(serialized, { ...info, attempt: 'other' }, 99), null);
  assert.equal(readAuthIntent(serialized, { ...info, flow: 'oauth' }, 99), null);
  assert.equal(readAuthIntent(JSON.stringify({ ...info, invite: '/reports', expiresAt: 100 }), info, 99), null);
  assert.equal(readAuthIntent('invalid local storage', info, 99), null);
});

test('new account and existing account password validation have different requirements', () => {
  assert.equal(validateAuthEmail('person@example.com '), undefined);
  assert.equal(validateAuthEmail('  '), 'Enter your email address.');
  assert.equal(validateAuthEmail('person@example'), 'Enter a valid email address.');
  assert.equal(validateAuthPassword('short', false), undefined);
  assert.equal(validateAuthPassword('short', true), 'Use at least 8 characters.');
  assert.equal(validateAuthPassword('long enough', true), undefined);
  assert.equal(validateAuthPassword('', true), 'Enter your password.');
});

test('keyboard submission keeps the field focused until authentication validates it', () => {
  assert.deepEqual(authKeyboardSubmission('web'), { blurOnSubmit: false });
  assert.deepEqual(authKeyboardSubmission('ios'), { submitBehavior: 'submit' });
  assert.deepEqual(authKeyboardSubmission('android'), { submitBehavior: 'submit' });
});


test('native production invitations open the browser review only for the release backend', () => {
  const token = 'a'.repeat(64);
  const backend = `https://${productionSupabase.projectRef}.supabase.co`;
  const url = productionFamilyInviteUrl(token, backend);
  assert.equal(url, `https://mintea-ai.app/family/accept#token=${token}`);
  assert.equal(productionFamilyInviteUrl(token, `${backend}/`), url);
  assert.equal(new URL(url).search, '');
  for (const other of [undefined, 'http://localhost:54321', 'https://another.supabase.co', `${backend}/rest/v1`, `${backend}?preview`, `${backend}.example.com`]) {
    assert.equal(productionFamilyInviteUrl(token, other), null);
  }
  assert.equal(productionFamilyInviteUrl('bad', backend), null);
});

test('browser invite continuations keep invitations in the fragment and separate from auth callbacks', () => {
  const token = 'b'.repeat(64);
  const approval = signedInDestination(token, null, true);
  assert.equal(approval, `/family/accept#token=${token}`);
  for (const path of ['/family/accept', '/(auth)/sign-in', '/(auth)/verify-mfa']) {
    const href = familyInviteDestination(path, token, true);
    const url = new URL(href, 'https://example.test');
    assert.equal(url.search, '');
    assert.equal(familyInviteFromFragment(url.hash), token);
    assert.deepEqual(readAuthReturn(url.href), {
      flow: null, attempt: null, hasCode: false, hasTokens: false, hasError: false,
    });
  }
  assert.equal(familyInviteFromFragment(`token=${token}`), token);
  assert.equal(familyInviteFromFragment(`token=${token}&code=other`), null);
  assert.deepEqual(familyInviteDestination('/(auth)/verify-mfa', token, false), {
    pathname: '/(auth)/verify-mfa', params: { invite: token },
  });
});
