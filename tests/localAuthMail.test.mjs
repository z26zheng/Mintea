import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { checkMail } from '../scripts/local-auth-mail.mjs';
import { verifyHistory } from '../scripts/test-local-auth-email.mjs';
import { authEmailTemplatePatch } from '../scripts/sync-auth-email-templates.mjs';
import { authActionUrl } from '../scripts/auth-email-action.mjs';

const recipient = 'test@example.test';
const origin = 'http://127.0.0.1:8001';
const help = 'https://mintea-ai.app/help';
const templates = await authEmailTemplatePatch('https://mintea-ai.app');
const options = { origin, help, templates };
const signup = 'auth/callback?flow=signup&attempt=mail.00000000-0000-4000-8000-000000000000';
const raw = origin + '/auth/v1/verify?token=pkce_' + 'a'.repeat(56) + '&type=signup';
const link = raw + '&redirect_to=' + encodeURIComponent(origin + '/' + signup);
const wrap = value => authActionUrl + '#' + encodeURIComponent(value);
const confirmation = {
  to: [recipient], from: ['auth@example.test'], private: true, presentation: true,
  subject: templates.mailer_subjects_confirmation, links: [wrap(link)],
};

test('local Auth mail requires a single matching inbox, rendered template and one loopback action', () => {
  const message = (patch, address = recipient) => checkMail({ ...confirmation, ...patch }, address, options);
  assert.deepEqual(message({}), { to: recipient, kind: 'confirmation', link });
  for (const target of [origin + '/' + signup, 'mintea://' + signup]) {
    assert.equal(message({ links: [wrap(raw + '&redirect_to=' + encodeURIComponent(target))] }).kind, 'confirmation');
  }
  const invalid = [
    { private: false }, { presentation: false }, { subject: 'Generic sign in' },
    { from: ['sender@example.test'] }, { to: [recipient, 'second@example.test'] },
    { links: [wrap(link), help] }, { links: [] }, { links: [help] }, { links: [wrap(link.replace('signup', 'recovery'))] },
    { links: [wrap(link.replace('127.0.0.1', 'example.test'))] }, { links: [wrap(link.replace('127.0.0.1', 'user@127.0.0.1'))] },
    { links: [wrap(link + '&token=second')] }, { links: [wrap(raw + '&redirect_to=https://example.test')] },
    { links: [wrap(raw + '&redirect_to=mintea://other')] }, { links: [wrap(link + '#sensitive')] },
    { links: ['not a URL'] }, { links: [link] }, { links: [wrap(link).replace('/auth/confirm', '/auth/callback')] },
  ];
  for (const patch of invalid) assert.throws(() => message(patch), { message: 'Unexpected Auth email content or recipient.' });
  assert.throws(() => message({}, 'other@example.test'));
});

test('an email change includes the exact support link after its one protected action', () => {
  const action = raw.replace('type=signup', 'type=email_change') + '&redirect_to=' + encodeURIComponent(origin + '/auth/email-change');
  const check = links => checkMail({ ...confirmation, subject: templates.mailer_subjects_email_change, links }, recipient, options);
  assert.deepEqual(check([wrap(action), help]), { to: recipient, kind: 'email_change', link: action });
  for (const links of [[wrap(action)], [help, wrap(action)], [wrap(action), help + '?extra'], [wrap(action), help, help],
    [wrap(link), help], [wrap(action), wrap(action)], [wrap(action), 'https://example.test/help']]) {
    assert.throws(() => check(links), { message: 'Unexpected Auth email content or recipient.' });
  }
});

test('a security notice may link only to the reviewed support page', () => {
  const notice = { ...confirmation, subject: templates.mailer_subjects_password_changed_notification, links: [help] };
  assert.deepEqual(checkMail(notice, recipient, options), { to: recipient, kind: 'password_changed_notification' });
  for (const links of [[link], [help + '?action=extra'], [help, help], []]) {
    assert.throws(() => checkMail({ ...notice, links }, recipient, options));
  }
});

test('the rehearsal fails on an extra reminder, missing notice or recipient swap with the same totals', () => {
  const pair = id => [
    { kind: 'confirmation', to: 'previous-' + id },
    { kind: 'email_change', to: 'next-' + id },
    { kind: 'email_change', to: 'previous-' + id },
    { kind: 'email_changed_notification', to: 'previous-' + id },
  ];
  const history = [...pair(1), ...pair(2)];
  verifyHistory('EMAIL_CHANGE', history);
  for (const [i, item] of history.entries()) {
    assert.throws(() => verifyHistory('EMAIL_CHANGE', [...history, item]));
    assert.throws(() => verifyHistory('EMAIL_CHANGE', history.toSpliced(i, 1)));
    const other = item.to === 'next-1' ? 'previous-1' : 'next-1';
    assert.throws(() => verifyHistory('EMAIL_CHANGE', history.with(i, { ...item, to: other })));
  }
  assert.throws(() => verifyHistory('EMAIL_CHANGE', history.with(3, history[7]).with(7, history[3])));
  const reset = ['recovery', 'password_changed_notification'].map(kind => ({ kind, to: recipient }));
  assert.throws(() => verifyHistory('RESET', [...reset, ...reset, reset[0], reset[0]]));
});

test('two rejected retries leave just the original confirmation and recovery for one inbox', () => {
  const signup = { kind: 'confirmation', to: recipient };
  const recovery = { kind: 'recovery', to: recipient };
  verifyHistory('THROTTLE', [signup, recovery]);
  for (const history of [[signup], [recovery], [signup, signup, recovery], [signup, recovery, recovery],
    [signup, { ...recovery, to: 'another@example.test' }]]) {
    assert.throws(() => verifyHistory('THROTTLE', history));
  }
});

test('a signup pause preserves only the pending confirmation and requested recovery in the correct inbox', () => {
  const history = ['confirmation', 'recovery', 'password_changed_notification']
    .map(kind => ({ kind, to: 'fictional-owner@example.test' }));
  verifyHistory('HELD_RETURN', history);
  for (const [index, message] of history.entries()) {
    assert.throws(() => verifyHistory('HELD_RETURN', history.toSpliced(index, 1)));
    assert.throws(() => verifyHistory('HELD_RETURN', [...history, message]));
    assert.throws(() => verifyHistory('HELD_RETURN', history.with(index, { ...message, to: 'existing-reader@example.test' })));
  }
  assert.throws(() => verifyHistory('HELD_RETURN', history.map(message => ({ ...message, to: recipient }))));
  assert.throws(() => verifyHistory('HELD_RETURN', [history[1], history[0], history[2]]));
});

test('provider-only recovery sends exactly a recovery and password notice to the existing relay-shaped inbox', () => {
  const inbox = 'p4d8w2n7kv@example.test';
  const recovery = { kind: 'recovery', to: inbox };
  const notice = { kind: 'password_changed_notification', to: inbox };
  verifyHistory('HELD_PROVIDER', [recovery, notice]);
  for (const invalid of [
    [recovery], [notice], [notice, recovery], [recovery, recovery, notice],
    [{ kind: 'confirmation', to: inbox }, recovery, notice],
    [recovery, { ...notice, to: recipient }],
    [{ ...recovery, to: recipient }, { ...notice, to: recipient }],
  ]) {
    assert.throws(() => verifyHistory('HELD_PROVIDER', invalid));
  }
});

test('lost replies preserve exactly one requested email per action across signup, recovery and resend', () => {
  const confirmation = { kind: 'confirmation', to: recipient };
  const recovery = { kind: 'recovery', to: recipient };
  const second = { ...confirmation, to: 'second@example.test' };
  const history = [confirmation, recovery, second, second];
  verifyHistory('LOST_RESPONSE', history);
  for (const rejected of [[...history, recovery], [...history, second], history.slice(1), history.slice(0, 3),
    history.with(1, { ...recovery, to: second.to })]) {
    assert.throws(() => verifyHistory('LOST_RESPONSE', rejected));
  }
});

test('local Auth email rehearsal requires explicit opt-in and suppresses untrusted diagnostics', () => {
  const file = fileURLToPath(new URL('../scripts/test-local-auth-email.mjs', import.meta.url));
  for (const env of [{}, { MINTEA_LOCAL_AUTH_EMAIL_QA: '1' }, { MINTEA_LOCAL_AUTH_GOTRUE: 'do-not-print' }]) {
    const run = spawnSync(process.execPath, ['--no-warnings', '--experimental-strip-types', file], {
      env, encoding: 'utf8', timeout: 10_000,
    });
    assert.ifError(run.error);
    assert.equal(run.status, 1);
    assert.equal(run.stdout, '');
    assert.match(run.stderr, /Set MINTEA_LOCAL_AUTH_EMAIL_QA=1/);
    assert.doesNotMatch(run.stderr, /do-not-print|http:|password|token/i);
  }
});
