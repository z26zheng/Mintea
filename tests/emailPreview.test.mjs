import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { fillAuthPreview, renderEmailGallery } from '../scripts/preview-email.mjs';

const entry = fileURLToPath(new URL('../scripts/preview-email.mjs', import.meta.url));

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
    'Family change', 'Connection alert', 'Budget update', 'General alert', 'You have a Mintea alert', 'Your Mintea weekly review is ready']) {
    assert.ok(html.includes(label), label);
  }
  assert.match(html, /name="width" value="desktop" checked/);
  assert.match(html, /name="width" value="phone" id="phone"/);
  assert.match(html, /frame-src about:/);
  assert.doesNotMatch(html, /\{\{|supabase\.co|mintea-ai\.app|mintea\.example\.com|token=|https?:\/\/(?!mintea\.example\/)/i);
  for (const frame of frames) {
    assert.match(frame, /Content-Security-Policy.*default-src &#39;none&#39;/);
    assert.doesNotMatch(frame, /&lt;a(?:\s|&gt;)|\b(?:href|src)\s*=|allow-scripts|allow-same-origin/i);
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
