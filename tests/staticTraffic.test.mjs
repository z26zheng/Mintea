import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { brotliCompressSync, constants as zlib, gzipSync } from 'node:zlib';
import test from 'node:test';
import { authActionHtml } from '../scripts/auth-email-action.mjs';
import { estimateStaticTraffic } from '../scripts/static-traffic.mjs';
import { canonicalMinteaOrigin } from '../apps/mintea/lib/siteUrl.js';

const home = 'static/resources/home.html';
const authConfirmation = 'static/auth/confirm.html';
const script = '_expo/static/js/web/entry.js';
const css = '_expo/static/css/entry.css';
const importedCss = '_expo/static/css/import.css';
const icon = 'favicon.ico';
const font = 'assets/font.woff2';
const image = 'assets/fixture-image.png';
const landing = 'static/landing/leaf.webp';
const lazy = '_expo/static/js/web/[id]-lazy.js';
const association = '.well-known/apple-app-site-association';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'mintea-static-traffic-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = new Map();
  function write(file, data) {
    const path = join(root, file);
    mkdirSync(dirname(path), { recursive: true });
    const bytes = Buffer.from(data);
    writeFileSync(path, bytes);
    source.set(file, bytes);
  }
  write('_redirects', '/ /static/resources/home.html 200!\n/auth/confirm /static/auth/confirm.html 200!\n');
  write('_headers', '/*\n  Cache-Control: no-store\n');
  write(home, `<!doctype html><html><head>
    <link rel="canonical" href="https://example.test/ignored">
    <script type="module" src="/${script}?version=1"></script>
    <link rel="modulepreload" href="/${script}#entry">
    <link rel="stylesheet" href="${canonicalMinteaOrigin}/${css}">
    <link rel="icon" href="/${icon}">
    <script src="https://example.test/ignored.js"></script>
    </head><body><img src="/${image}"><noscript><img src="/fallback-not-included"></noscript></body></html>`);
  write('index.html', `<script src="/${script}"></script>`);
  write(authConfirmation, authActionHtml());
  write(script, 'export const example = true;\n'.repeat(300));
  write(css, `/* url('/ignore-comment') */ @import './import.css'; .a { background: url("data:image/svg+xml,%3Csvg%3E"); content: 'url(/ignore-string)' }`);
  write(importedCss, `@import url("./entry.css"); @font-face {src:url('../../../${font}')} .b {background-image: url('/${image}#svg')}`);
  write(icon, Buffer.alloc(80, 1));
  write(font, Buffer.alloc(1000, 2));
  write(image, Buffer.alloc(800, 3));
  write(landing, Buffer.alloc(1700, 4));
  write(lazy, 'export const lazy = true;\n'.repeat(100));
  write(association, '{"applinks":{"details":[]}}');
  write('404.html', '<h1>Not found</h1>');
  return { root, source, write };
}

test('measures real first-visit assets, an artwork case, and the entire package without fetching', (t) => {
  const { root, source } = fixture(t);
  const report = estimateStaticTraffic(root);
  const { entryReferences, entryWithLandingAssets, entirePackage } = report.scenarios;
  const raw = files => files.reduce((sum, file) => sum + source.get(file).length, 0);
  const text = [home, script, css, importedCss];
  const binaries = [icon, font, image];
  const compressed = compress => text.reduce((sum, path) => {
    const bytes = source.get(path);
    return sum + Math.min(bytes.length, compress(bytes).length);
  }, raw(binaries));
  assert.equal(entryReferences.externalReferenceCount, 1);
  assert.equal(entryReferences.requests, 7);
  assert.equal(entryReferences.encodings.raw.bytes, raw([...text, ...binaries]));
  assert.equal(entryReferences.encodings.gzip.bytes, compressed(bytes => gzipSync(bytes, { level: 6 })));
  assert.equal(entryReferences.encodings.brotli.bytes,
    compressed(bytes => brotliCompressSync(bytes, { params: { [zlib.BROTLI_PARAM_QUALITY]: 4 } })));
  assert.equal(entryWithLandingAssets.requests, 8);
  assert.equal(entryWithLandingAssets.encodings.gzip.bytes, entryReferences.encodings.gzip.bytes + raw([landing]));
  assert.equal(entirePackage.requests, source.size - 2);
  assert.equal(entirePackage.encodings.raw.bytes, raw([...source.keys()].filter(name => name !== '_headers' && name !== '_redirects')));
  assert.equal(report.modeledVisits, null);
  assert.equal(entryReferences.encodings.raw.modeledTrafficCredits, null);
  assert.equal(entryReferences.encodings.raw.fitsModeledVisits, null);
});

test('budgets production publishes, bandwidth and requests with an exact whole-visit boundary', (t) => {
  const { root } = fixture(t);
  const options = { publishes: 2, reservedCredits: 37.25 };
  const estimate = estimateStaticTraffic(root, options);
  assert.deepEqual(estimate.monthlyBudget, {
    productionPublishes: 2, publishCredits: 30, reservedCredits: 37.25, remainingCredits: 232.75, exceedsBeforeTraffic: false,
  });
  const { requests, encodings } = estimate.scenarios.entryReferences;
  const raw = encodings.raw;
  assert.equal(raw.requestCreditsPerVisit, requests * 2 / 10000);
  assert.equal(raw.bandwidthCreditsPerVisit, raw.bytes * 20 / 1_000_000_000);
  assert.equal(raw.maxMonthlyVisits, Math.floor(232.75 / (raw.requestCreditsPerVisit + raw.bandwidthCreditsPerVisit)));
  for (const [visits, fits] of [[raw.maxMonthlyVisits, true], [raw.maxMonthlyVisits + 1, false]]) {
    const scenario = estimateStaticTraffic(root, { ...options, visits }).scenarios.entryReferences.encodings.raw;
    assert.equal(scenario.fitsModeledVisits, fits);
    assert.ok(scenario.modeledTrafficCredits > 0);
  }
  const exhausted = estimateStaticTraffic(root, { publishes: 20, visits: 0 });
  assert.equal(exhausted.monthlyBudget.remainingCredits, 0);
  assert.equal(exhausted.scenarios.entryReferences.encodings.raw.maxMonthlyVisits, 0);
  assert.equal(exhausted.scenarios.entryReferences.encodings.raw.fitsModeledVisits, true);
  const over = estimateStaticTraffic(root, { publishes: 21, visits: 0 });
  assert.equal(over.monthlyBudget.remainingCredits, -15);
  assert.equal(over.monthlyBudget.exceedsBeforeTraffic, true);
  assert.equal(over.scenarios.entryReferences.encodings.raw.fitsModeledVisits, false);
});

test('refuses to measure output with missing references, links, or unvetted files', (t) => {
  const { root, write } = fixture(t);
  write('metadata.json', '{}');
  assert.throws(() => estimateStaticTraffic(root), /packager/);
  rmSync(join(root, 'metadata.json'));
  symlinkSync(join(root, script), join(root, '_expo/static/js/web/linked.js'));
  assert.throws(() => estimateStaticTraffic(root), /without links/);
  rmSync(join(root, '_expo/static/js/web/linked.js'));
  write(home, '<script src="/_expo/static/js/web/missing.js?private-placeholder"></script>');
  assert.throws(() => estimateStaticTraffic(root), /local page asset is missing/);
});

test('CLI reports an app-shell scenario and rejects invalid options offline', (t) => {
  const { root } = fixture(t);
  const run = (...args) => spawnSync(process.execPath, ['scripts/static-traffic.mjs', root, ...args], { encoding: 'utf8' });
  const result = run('--page', 'app', '--publishes', '2', '--reserve-credits', '30', '--visits', '250');
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.scenarios.entryReferences.page, 'app');
  assert.equal(report.scenarios.entryReferences.requests, 2);
  assert.equal(report.scenarios.entryWithLandingAssets, undefined);
  assert.equal(report.monthlyBudget.remainingCredits, 240);
  assert.equal(report.modeledVisits, 250);
  assert.equal(report.scenarios.entryReferences.encodings.raw.fitsModeledVisits, true);
  for (const args of [['--page', '../private'], ['--publishes', '1.5'], ['--reserve-credits', '-1'],
    ['--reserve-credits', '1.001'], ['--visits', ''], ['--visits', 'Infinity'], ['--unknown', 'private-placeholder']]) {
    const failed = run(...args);
    assert.equal(failed.status, 1);
    assert.doesNotMatch(failed.stderr, /private-placeholder/);
  }
});
