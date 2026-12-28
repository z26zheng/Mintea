#!/usr/bin/env node
import { constants, lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { brotliCompressSync, constants as zlib, gzipSync } from 'node:zlib';
import { parse } from 'parse5';
import { canonicalMinteaOrigin } from '../apps/mintea/lib/siteUrl.js';

const prices = Object.freeze({
  asOf: '2026-12-27', plan: 'Netlify Free', monthlyCredits: 300,
  productionPublishCredits: 15, creditsPerGb: 20, creditsPerTenThousandRequests: 2,
  bytesPerGb: 1_000_000_000,
});
const pages = new Map([
  ['home', ['static/resources/home.html', '/']],
  ['help', ['static/resources/help.html', '/help']],
  ['privacy', ['static/resources/privacy.html', '/privacy']],
  ['terms', ['static/resources/terms.html', '/terms']],
  ['delete-account', ['static/resources/delete-account.html', '/delete-account']],
  ['app', ['index.html', '/accounts']],
]);
const routingFiles = ['_headers', '_redirects'];
const appleAssociation = '.well-known/apple-app-site-association';
const maxAssetBytes = 25 * 1024 * 1024;

function publicFile(file) {
  return ['index.html', '404.html', 'favicon.ico', 'og.png', 'static/auth/confirm.html', appleAssociation].includes(file) ||
    /^static\/resources\/(?:home|help|privacy|terms|delete-account)\.html$/.test(file) ||
    /^_expo\/static\/(?:css\/[^/]+\.css|js\/web\/[^/]+\.js)$/.test(file) ||
    /^assets\/.+\.(?:png|jpe?g|gif|webp|svg|woff2?|ttf|otf)$/.test(file) ||
    /^static\/landing\/[^/]+\.(?:webp|glb)$/.test(file) ||
    /^static\/pdfjs\/\d+\.\d+\.\d+\/(?:.*\.(?:js|wasm|ttf|pfb|icc|bcmap)|(?:[^/]+\/)*LICENSE(?:_[A-Z0-9_]+)?)$/.test(file);
}

function packageFiles(directory) {
  const files = new Map();
  const config = new Set();
  for (const entry of readdirSync(directory, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() && !entry.isDirectory()) throw new Error('Use a verified package without links or special files.');
    const file = relative(directory, join(entry.parentPath, entry.name)).split(sep).join('/');
    if (file.split('/').some((part, index) => !/^[a-zA-Z0-9_.+@\[\]-]+$/.test(part) ||
        (part.startsWith('.') && !(index === 0 && part === '.well-known')))) {
      throw new Error('Use a verified package without hidden or unexpected paths.');
    }
    if (entry.isDirectory()) continue;
    if (routingFiles.includes(file)) {
      config.add(file);
      continue;
    }
    if (!publicFile(file)) throw new Error('Use an output directory from a Mintea static hosting packager.');
    const stat = lstatSync(join(directory, file));
    if (!stat.isFile() || stat.size > maxAssetBytes) throw new Error('Use regular package files within the 25 MiB package limit.');
    files.set(file, stat.size);
  }
  if (config.size !== routingFiles.length || !files.has('index.html') || !files.has('static/resources/home.html')) {
    throw new Error('Pass the verified output of the Netlify or Pages packager.');
  }
  return files;
}

function readAsset(directory, file) {
  const full = join(directory, file);
  if (realpathSync(full) !== full) throw new Error('Use a verified package without linked assets.');
  const bytes = readFileSync(full, { flag: constants.O_RDONLY | constants.O_NOFOLLOW });
  if (bytes.length > maxAssetBytes) throw new Error('Use regular package files within the 25 MiB package limit.');
  return bytes;
}

// Skip comments and string content. Model CSS url() and quoted @import
// references when their URL can be read directly from the exported text.
function cssReferences(css) {
  const references = /\/\*[\s\S]*?\*\/|@import\s+(?:"([^"]*)"|'([^']*)')|\burl\(\s*(?:"([^"]*)"|'([^']*)'|([^\s'"()]+))\s*\)|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/gi;
  return [...css.matchAll(references)].flatMap(([, ...values]) => values.find(value => value !== undefined) ?? []);
}

function htmlReferences(html) {
  const references = [];
  const nodes = [parse(html)];
  while (nodes.length) {
    const node = nodes.pop();
    const attrs = new Map(node.attrs?.map(({ name, value }) => [name, value]));
    const tag = node.tagName;
    if (tag === 'base' && attrs.has('href')) throw new Error('The package document changes its resource base URL.');
    if ((tag === 'script' && attrs.has('src') && !attrs.has('nomodule')) || tag === 'img') references.push(attrs.get('src'));
    if (tag === 'video') references.push(attrs.get('poster'));
    if (tag === 'link' && attrs.get('rel')?.toLowerCase().split(/\s+/)
      .some(rel => ['stylesheet', 'icon', 'preload', 'modulepreload'].includes(rel))) references.push(attrs.get('href'));
    if (tag === 'style') references.push(...cssReferences(node.childNodes.map(child => child.value ?? '').join('')));
    if (attrs.has('style')) references.push(...cssReferences(attrs.get('style')));
    nodes.push(...(node.childNodes ?? []));
  }
  return references.filter(Boolean);
}

function entryFiles(directory, files, page, route) {
  const selected = new Set([page]);
  const external = new Set();
  const queue = htmlReferences(readAsset(directory, page).toString('utf8')).map(ref => [ref, route]);
  for (const [ref, base] of queue) {
    if (!ref.trim() || ref.trim().startsWith('#')) continue;
    const url = new URL(ref, new URL(base, canonicalMinteaOrigin));
    if (!['http:', 'https:'].includes(url.protocol)) continue;
    if (url.origin !== canonicalMinteaOrigin) {
      external.add(url.href);
      continue;
    }
    const file = decodeURIComponent(url.pathname.slice(1));
    if (!files.has(file)) throw new Error('A local page asset is missing from the package.');
    if (selected.has(file)) continue;
    selected.add(file);
    if (file.endsWith('.css')) {
      const css = readAsset(directory, file).toString('utf8');
      for (const asset of cssReferences(css)) queue.push([asset, url.pathname]);
    }
  }
  return { selected, externalReferenceCount: external.size };
}

function fileBytes(directory, file, raw) {
  if (!/\.(?:html|css|js|svg|wasm)$/.test(file) && file !== appleAssociation) return { raw, gzip: raw, brotli: raw };
  const source = readAsset(directory, file);
  if (source.length !== raw) throw new Error('The package changed during measurement.');
  return {
    raw,
    gzip: Math.min(raw, gzipSync(source, { level: 6 }).length),
    brotli: Math.min(raw, brotliCompressSync(source, { params: { [zlib.BROTLI_PARAM_QUALITY]: 4 } }).length),
  };
}

function estimateProfile(files, measurements, budget, visits) {
  const requests = files.size;
  const encodings = {};
  const scale = BigInt(prices.bytesPerGb);
  const requestCredits = scale * BigInt(requests) * BigInt(prices.creditsPerTenThousandRequests) / 10_000n;
  for (const encoding of ['raw', 'gzip', 'brotli']) {
    const bytes = [...files].reduce((sum, file) => sum + measurements.get(file)[encoding], 0);
    const bandwidthCredits = BigInt(bytes) * BigInt(prices.creditsPerGb);
    const visitCredits = bandwidthCredits + requestCredits;
    const projected = visits === null ? null : visitCredits * BigInt(visits);
    encodings[encoding] = {
      bytes, bandwidthCreditsPerVisit: Number(bandwidthCredits) / Number(scale),
      requestCreditsPerVisit: Number(requestCredits) / Number(scale),
      creditsPerVisit: Number(visitCredits) / Number(scale),
      maxMonthlyVisits: budget > 0n ? Number(budget / visitCredits) : 0,
      modeledTrafficCredits: projected === null ? null : Number(projected) / Number(scale),
      fitsModeledVisits: projected === null ? null : projected <= budget,
    };
  }
  return { requests, encodings };
}

export function estimateStaticTraffic(directory, { page = 'home', publishes = 0, reservedCredits = 0, visits = null } = {}) {
  if (!pages.has(page)) throw new Error('Choose home, app, help, privacy, terms or delete-account.');
  if (!Number.isSafeInteger(publishes) || publishes < 0 || publishes > 1_000_000) throw new Error('Use a whole production publish count from 0 to 1000000.');
  if (!Number.isFinite(reservedCredits) || reservedCredits < 0 || reservedCredits > 1_000_000 ||
      Number(reservedCredits.toFixed(2)) !== reservedCredits) throw new Error('Use reserved credits from 0 to 1000000 with at most two decimal places.');
  if (visits !== null && (!Number.isSafeInteger(visits) || visits < 0)) throw new Error('Use a nonnegative whole visit count.');
  if (!directory || !lstatSync(directory).isDirectory()) throw new Error('Pass the verified package directory.');
  const root = realpathSync(directory);
  const files = packageFiles(root);
  const [document, route] = pages.get(page);
  if (!files.has(document)) throw new Error('The selected entry page is missing from the package.');
  const { selected, externalReferenceCount } = entryFiles(root, files, document, route);
  const measurements = new Map([...files].map(([file, size]) => [file, fileBytes(root, file, size)]));
  const publishCredits = publishes * prices.productionPublishCredits;
  const scale = BigInt(prices.bytesPerGb);
  const available = BigInt(prices.monthlyCredits - publishCredits) * scale - BigInt(Math.round(reservedCredits * 100)) * (scale / 100n);
  const scenarios = {
    entryReferences: { page, externalReferenceCount, ...estimateProfile(selected, measurements, available, visits) },
  };
  const art = [...files.keys()].filter(file => file.startsWith('static/landing/'));
  if (page === 'home' && art.length) {
    scenarios.entryWithLandingAssets = estimateProfile(new Set([...selected, ...art]), measurements, available, visits);
  }
  scenarios.entirePackage = estimateProfile(new Set(files.keys()), measurements, available, visits);
  return {
    pricingAssumptions: prices,
    monthlyBudget: { productionPublishes: publishes, publishCredits, reservedCredits,
      remainingCredits: Number(available) / Number(scale), exceedsBeforeTraffic: available < 0n },
    modeledVisits: visits, scenarios,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { values, positionals } = parseArgs({ allowPositionals: true, options: {
      page: { type: 'string' }, publishes: { type: 'string' }, 'reserve-credits': { type: 'string' }, visits: { type: 'string' },
    } });
    if (positionals.length !== 1 || Object.values(values).some(value => !value.trim())) {
      throw new Error('Use node scripts/static-traffic.mjs <package> [--page home] [--publishes 0] [--reserve-credits 0] [--visits N].');
    }
    const [directory] = positionals;
    const estimate = estimateStaticTraffic(directory, {
      page: values.page,
      publishes: Number(values.publishes ?? '0'),
      reservedCredits: Number(values['reserve-credits'] ?? '0'),
      visits: values.visits === undefined ? null : Number(values.visits),
    });
    console.log(JSON.stringify(estimate, null, 2));
  } catch (error) {
    const invalidInput = error.code || error instanceof URIError || error instanceof TypeError;
    console.error(invalidInput ? 'Could not read the package or options. Check the local path and traffic inputs.' : error.message);
    process.exitCode = 1;
  }
}
