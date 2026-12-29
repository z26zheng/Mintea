import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { fillAuthPreview, renderEmailGallery, sampleEmailMessages } from '../scripts/preview-email.mjs';
import { channels, policyFor } from '../scripts/financial-notices/policy.mjs';

const entry = fileURLToPath(new URL('../scripts/preview-email.mjs', import.meta.url));

test('all standalone Auth and product templates share one dark palette and retain inline fallbacks', async () => {
  const samples = await sampleEmailMessages();
  const styles = new Set();
  for (const { html, label } of samples) {
    assert.match(html, /<meta name="color-scheme" content="light dark">/, label);
    const appearance = html.match(/<style>\s*(@media \(prefers-color-scheme:dark\)[^<]+)<\/style>/)?.[1];
    assert.ok(appearance, label);
    styles.add(appearance.replace(/\s+/g, ''));
    assert.match(html, /class="email-card[^"]*"[^>]*style="[^"]*width:100%/i, label);
    assert.match(html, /class="email-brand" style="[^"]*color:#006342/i, label);
    assert.match(html, /class="email-footer"/, label);
    if (html.includes('mso-padding-alt')) assert.match(html, /class="email-action"/, label);
  }
  assert.equal(styles.size, 1);
});

test('the offline gallery includes every message and disables email actions', async () => {
  const html = await renderEmailGallery();
  const frames = Array.from(html.matchAll(/<iframe\b[^>]*\bsandbox\b[^>]*\bsrcdoc="([^"]+)"/g), ([, frame]) => frame);
  assert.equal(frames.length, 19);
  assert.equal(Array.from(html.matchAll(/<dt>Subject<\/dt>/g)).length, 19);
  assert.equal(Array.from(html.matchAll(/<dt>Preview text<\/dt>/g)).length, 19);
  assert.equal(Array.from(html.matchAll(/<summary>Plain text<\/summary>/g)).length, 8);
  for (const label of ['Email change · Current address', 'Email change · New address', 'Welcome to Mintea',
    'Verification method added', 'Verification method removed', 'Sign-in method linked', 'Sign-in method unlinked',
    'Family role changed', 'New reader of shared accounts', 'Mintea security notice',
    'Family change', 'Connection alert', 'Budget update', 'General alert fallback', 'You have a Mintea alert', 'Review your week in Mintea']) {
    assert.ok(html.includes(label), label);
  }
  assert.match(html, /<h2 id="email-3-title">Mintea account invitation<\/h2>/);
  assert.match(html, /Set or reset a password/);
  assert.match(html, /New signups, account invitations and Family invitations are paused/);
  assert.doesNotMatch(html, /Family owners share their invitation links directly/);
  assert.match(html, /name="width" value="desktop" checked/);
  assert.match(html, /name="width" value="phone" id="phone"/);
  assert.match(html, /frame-src about:/);
  assert.doesNotMatch(html, /\{\{|supabase\.co|mintea-ai\.app|mintea\.example\.com|token=|https?:\/\/(?!mintea\.example\/)/i);
  for (const frame of frames) {
    assert.match(frame, /Content-Security-Policy.*default-src &#39;none&#39;/);
    assert.doesNotMatch(frame, /&lt;a(?:\s|&gt;)|\b(?:href|src)\s*=|allow-scripts|allow-same-origin/i);
  }
});

test('optional previews use the signed-out withdrawal and reviewed sender in both message formats', async () => {
  const samples = await sampleEmailMessages();
  const optional = new Map([
    ['Connection alert', ['You have a Mintea alert', 'Review connections']],
    ['Budget update', ['You have a Mintea alert', 'Open budget']],
    ['Family change', ['You have a Mintea alert', 'Review Family']],
    ['General alert fallback', ['You have a Mintea alert', 'Open Alerts']],
    ['Weekly review', ['Review your week in Mintea', 'Open weekly review']],
  ]);
  const fromAddress = 'support@example.test';
  const address = '100 Example Avenue, Sample City, NY 00000, USA';
  for (const { label, subject, from, html, text } of samples) {
    const expected = optional.get(label);
    if (!expected) {
      assert.equal(from, undefined, label);
      assert.doesNotMatch(html + (text ?? ''), /Turn off optional alert emails|support@example\.test|\/static\/email\/withdrawal/, label);
      continue;
    }
    const [expectedSubject, action] = expected;
    assert.equal(subject, expectedSubject, label);
    assert.equal(from, 'Mintea <' + fromAddress + '>', label);
    const actions = [...html.matchAll(/<a href="([^"]+)"[^>]*>([^<]+)<\/a>/g)];
    assert.deepEqual(actions.map(([, , copy]) => copy), [
      action, 'Turn off optional alert emails', 'Manage email preferences', fromAddress,
    ], label);
    const [, withdrawalUrl] = actions[1];
    assert.match(withdrawalUrl, /^https:\/\/mintea\.example\.com\/static\/email\/withdrawal#token=[0-9a-f]{64}$/, label);
    assert.equal(actions[3][1], 'mailto:' + fromAddress, label);
    for (const content of [html, text]) {
      assert.ok(content.includes('Requested messages, account security emails and Family access notices are separate.'), label);
      assert.ok(content.includes('Unsubscribe for free without signing in.'), label);
      assert.ok(content.includes('at least 60 days while the receiving address is your sign-in address'), label);
      assert.ok(content.includes('Example Finance LLC'), label);
      assert.ok(content.includes(address), label);
    }
    assert.ok(text.includes('Turn off optional alert emails: ' + withdrawalUrl), label);
    optional.delete(label);
  }
  assert.equal(optional.size, 0);

  const gallery = await renderEmailGallery();
  assert.equal([...gallery.matchAll(/<dt>From<\/dt><dd>Mintea &lt;support@example\.test&gt;<\/dd>/g)].length, 5);
  assert.equal([...gallery.matchAll(/Turn off optional alert emails: https:\/\/mintea\.example\/static\/email\/withdrawal/g)].length, 5);
  assert.match(gallery, /Turn off optional email for free without signing in/);
  assert.doesNotMatch(gallery, /mailto:|#token=|https:\/\/mintea\.example\.com/i);
});

test('the same offline week separates account mail, quiet hours and both optional limits', async () => {
  const html = await renderEmailGallery();
  const example = html.match(/<details id="cadence">([\s\S]*?)<\/details>/)?.[1];
  assert.match(example, /name="cadence" value="held" checked/);
  assert.match(example, /only email in this example is the reset link.*separate security notice/);
  assert.match(example, /other three views assume Family access email is available/);
  assert.match(example, /Each optional alert is checked at the time shown/);
  assert.match(example, /10 PM to 7 AM/);
  assert.match(example, /When a check hits a limit, that alert stays in the app if its in-app topic is on/);
  assert.match(example, /Messages already on their way can still arrive during quiet hours/);
  assert.doesNotMatch(example, /<(?:script|form|iframe|img)\b|https?:/i);
  const expected = new Map([
    ['held', ['Reset link']],
    ['off', ['Reset link', 'Essential access notice']],
    ['weekly', ['Review reminder', 'Reset link', 'Essential access notice']],
    ['all', ['Review reminder', 'Reset link', 'Connection alert', 'Budget alert', 'Essential access notice']],
  ]);
  const panels = Array.from(example.matchAll(/<section class="week (\w+)">([\s\S]*?)<\/section>/g));
  assert.equal(panels.length, expected.size);
  for (const [, key, panel] of panels) {
    const sent = [...panel.matchAll(/<span>Email · ([^<]+)<\/span>/g)].map(([, label]) => label);
    assert.deepEqual(sent, expected.get(key));
    const total = sent.length === 1 ? '1 email' : sent.length + ' emails';
    assert.ok(panel.includes(total + ' this week'));
    assert.ok(example.includes(total + ' in this example'));
    assert.equal([...panel.matchAll(/<li class=/g)].length, 9);
    if (key === 'held') {
      assert.match(panel, /0 optional · 1 reset link · Family changes in Alerts/);
      assert.match(panel, /Your Family role changes[\s\S]*?No email · See the change in Alerts/);
      assert.doesNotMatch(panel, /Topic off|Essential access notice|Already sent/);
    } else assert.ok(panel.includes((sent.length - 2) + ' optional'));
    assert.match(panel, /40 purchases imported[\s\S]*?No email · Purchases stay in the app/);
    if (key === 'all') {
      assert.match(panel, /No email · Already sent a reminder within 24 hours/);
      assert.match(panel, /No email · Quiet hours[\s\S]*?Thu · 7:15 AM[\s\S]*?Email · Connection alert/);
      assert.match(panel, /No email · Already sent three alerts within seven days/);
    }
    expected.delete(key);
  }
  assert.equal(expected.size, 0);
});

test('the offline financial review covers every proposed event without sending or duplicating seller mail', async () => {
  const html = await renderEmailGallery();
  assert.match(html, /Only if you opt in.*Mintea starts sending at most one new optional email in any 24 hours and three in any seven days across all four topics\. Emails can reach your inbox later/);
  assert.match(html, /Weekly reminders are eligible once per household week, starting Monday at 9 AM in your household’s time zone/);
  assert.match(html, /Standalone welcome mail is off for launch/);
  assert.match(html, /52 proposed messages across 6 delivery channels/);
  assert.match(html, /Web subscription · \d+<\/summary>\s*<dl>.*Proposed sender<\/dt><dd>Mintea via Stripe<\/dd>/);
  assert.match(html, /These drafts are on hold.*should not send a second copy/);
  const entries = Array.from(html.matchAll(/<li data-notice="([^"]+)">([\s\S]*?)<\/li>/g));
  assert.equal(entries.length, 52);
  const cards = new Map(entries.map(([, event, copy]) => [event, copy]));
  assert.equal(cards.size, entries.length);
  for (const channel of channels) {
    for (const [key, notice] of Object.entries(policyFor(channel).notices)) {
      const label = channel + '-' + key;
      const card = cards.get(label);
      assert.ok(card, label);
      assert.ok(card.includes(notice.timing === 'before_execution' ? 'Before the debit' : 'After confirmation'), label);
      for (const text of [notice.subject, notice.preview, notice.body, notice.action]) {
        assert.ok(card.includes(text.replaceAll('&', '&amp;').replaceAll("'", '&#39;')), label);
      }
      assert.doesNotMatch(card, /<(?:a|script|button|form|input|iframe|img)\b/i);
    }
  }
});

test('the Auth preview refuses unknown Go template fields and directives', () => {
  assert.equal(fillAuthPreview('href="{{ .ConfirmationURL }}"'), 'href="#preview-action"');
  for (const template of ['{{ .Email }}', '{{ .NewEmail }}', '{{ .Token }}', '{{ .ConfirmationURL | html }}', '{{ if .Email }}']) {
    assert.throws(() => fillAuthPreview(template), /field the offline preview cannot render/);
  }
});

test('the preview CLI supports stdout and creates only new local files', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'mintea-email-preview-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, 'preview file.html');
  const run = (...args) => spawnSync(process.execPath, ['--experimental-strip-types', entry, ...args], {
    encoding: 'utf8', env: { EXPO_PUBLIC_MINTEA_SITE_URL: 'https://unexpected.example.com', SUPABASE_ACCESS_TOKEN: 'fixture-secret' },
  });
  const stdout = run();
  assert.equal(stdout.status, 0, stdout.stderr);
  assert.match(stdout.stdout, /^<!doctype html>/);
  assert.doesNotMatch(stdout.stdout, /fixture-secret|unexpected\.example\.com/);
  const saved = run('--output', path);
  assert.equal(saved.status, 0, saved.stderr);
  assert.equal(saved.stdout, '');
  assert.equal(await readFile(path, 'utf8'), stdout.stdout);
  const overwrite = run('--output', path);
  assert.equal(overwrite.status, 1);
  assert.match(overwrite.stderr, /Choose a new local path/);
  assert.equal(await readFile(path, 'utf8'), stdout.stdout);
  assert.match(run('--help').stdout, /Usage:/);
  assert.equal(run('--unknown').status, 1);
  assert.equal(run('--output', '--help').status, 1);
});
