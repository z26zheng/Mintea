import { constants, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { parse } from 'parse5';
import { canonicalMinteaOrigin } from '../apps/mintea/lib/siteUrl.js';
import { authActionFile, authActionPath } from './auth-email-action.mjs';
import { emailWithdrawalPageFile as emailWithdrawalFile, emailWithdrawalPagePath as emailWithdrawalPath } from '../supabase/functions/_shared/withdrawalPaths.mjs';
import { checkBuiltWebRevision, checkClientExport, checkProductionWebSettings } from './check-client-export.mjs';
import { isStoreBuild } from './public-client.cjs';

const pages = {
  '/': 'home', '/help': 'help', '/privacy': 'privacy', '/terms': 'terms', '/delete-account': 'delete-account',
};
const resources = Object.values(pages).map((page) => `static/resources/${page}.html`);
const authActionDocument = authActionFile.slice(0, -'.html'.length);
const htmlFiles = ['index.html', ...resources, authActionFile, emailWithdrawalFile];
const association = '.well-known/apple-app-site-association';
const deletionReviewPath = '/security/delete-account';
const maxAssetBytes = 25 * 1024 * 1024;
const privacyHeaders = '/*\n  Cache-Control: no-store\n  Referrer-Policy: no-referrer\n  X-Content-Type-Options: nosniff\n';
const authConfirmationHeaders = [authActionPath, `/${authActionDocument}`, `/${authActionFile}`, emailWithdrawalPath, `/${emailWithdrawalFile}`]
  .map(path => `${path}\n  X-Frame-Options: DENY\n  Content-Security-Policy: frame-ancestors 'none'\n`).join('');

function publicRewrites(extension, status) {
  return Object.entries(pages).map(([path, page]) => `${path} /static/resources/${page}${extension} ${status}`);
}

const cloudflareRules = [...publicRewrites('', '200'), `${authActionPath} /${authActionDocument} 200`];
// Force the public rewrites so the root's index.html cannot shadow Home.
// Private and missing-asset rules allow existing files to take precedence.
const netlifyRules = [
  ...publicRewrites('.html', '200!'),
  `${authActionPath} /${authActionFile} 200!`,
  `${emailWithdrawalPath} /${emailWithdrawalFile} 200!`,
  `${deletionReviewPath} /index.html 200`,
  '/auth/* /index.html 200',
  '/link/* /index.html 200',
  ...['/_expo/*', '/assets/*', '/static/*', '/.well-known/*', '/favicon.ico', '/og.png']
    .map((path) => `${path} /404.html 404`),
  '/* /index.html 200',
];
const notFoundPage = '<!doctype html><html lang="en"><meta charset="utf-8"><title>Not found</title><h1>Not found</h1></html>\n';

class PackageError extends Error {}

function allowedFile(file) {
  return htmlFiles.includes(file) || ['favicon.ico', 'og.png', association].includes(file) ||
    /^_expo\/static\/(?:css\/[^/]+\.css|js\/web\/[^/]+\.js)$/.test(file) ||
    /^assets\/.+\.(?:png|jpe?g|gif|webp|svg|woff2?|ttf|otf)$/.test(file) ||
    /^static\/landing\/[^/]+\.(?:webp|glb)$/.test(file) ||
    /^static\/pdfjs\/\d+\.\d+\.\d+\/(?:.*\.(?:js|wasm|ttf|pfb|icc|bcmap)|(?:[^/]+\/)*LICENSE(?:_[A-Z0-9_]+)?)$/.test(file);
}

function exportFiles(directory) {
  const files = [];
  for (const entry of readdirSync(directory, { recursive: true, withFileTypes: true })) {
    const file = relative(directory, join(entry.parentPath, entry.name)).split(sep).join('/');
    if (entry.isSymbolicLink() || (!entry.isFile() && !entry.isDirectory())) {
      throw new PackageError('Use a regular web export without links or special files.');
    }
    if (file.split('/').some((part, index) => !/^[a-zA-Z0-9_.+@\[\]-]+$/.test(part) ||
        (part.startsWith('.') && !(index === 0 && part === '.well-known')))) {
      throw new PackageError('The export contains a hidden or unexpected path. Use a clean production web export.');
    }
    if (entry.isDirectory() || file === 'metadata.json') continue;
    if (/\.map$/i.test(file)) throw new PackageError('Remove source maps by rebuilding the web export without source maps.');
    if (!allowedFile(file)) throw new PackageError('The export contains an unexpected file. Use a clean production web export.');
    files.push(file);
  }
  return files;
}

function checkPublicSources(bytes, file, env) {
  const text = bytes.toString('utf8');
  if (/\.(?:html|js|css)$/.test(file) && /(?:\/\/[#@]|\/\*[#@])\s*sourceMappingURL\s*=/i.test(text)) {
    throw new PackageError('The export references a source map. Rebuild it without source maps.');
  }
  const secrets = [
    /\b(?:sb_secret_|whsec_)[A-Za-z0-9_+/=-]{8,}|\bsbp_[a-f0-9]{40}\b/i,
    // Resend's prefix is lowercase. Three.js uses RE_ for shader functions.
    /\bre_[A-Za-z0-9_-]{18,}/,
    /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----|\baccess-(?:sandbox|development|production)-[a-f0-9-]{36}\b/i,
    /\bpostgres(?:ql)?:\/\/[^/\s:]+:[^@\s]+@/i,
  ];
  if (secrets.some((pattern) => pattern.test(text))) {
    throw new PackageError('The export contains a credential-shaped value. Rebuild it with only public settings.');
  }
  const publicKey = env.EXPO_PUBLIC_SUPABASE_ANON_KEY;
  const authHost = new URL(env.EXPO_PUBLIC_SUPABASE_URL).hostname;
  for (const [key] of text.matchAll(/\bsb_publishable_[A-Za-z0-9_-]+/g)) {
    if (key !== publicKey) throw new PackageError('The export contains an unexpected Supabase public key.');
  }
  for (const [, host] of text.matchAll(/https?:\/\/([a-z0-9]{20}\.supabase\.co)(?![a-z0-9.-])/gi)) {
    if (host.toLowerCase() !== authHost) throw new PackageError('The export contains an unexpected Supabase project.');
  }
  for (const [token, encoded] of text.matchAll(/\beyJ[A-Za-z0-9_-]+\.(eyJ[A-Za-z0-9_-]+)\.[A-Za-z0-9_-]+/g)) {
    let claims;
    try { claims = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')); } catch { continue; }
    if (['service_role', 'supabase_admin', 'authenticated', 'anon'].includes(claims?.role) && token !== publicKey) {
      throw new PackageError('The export contains an unexpected Supabase JWT.');
    }
  }
}

function checkRouteDocuments(directory) {
  for (const file of htmlFiles) {
    // A root-relative reference continues to load on nested app and Auth routes.
    const document = parse(readFileSync(join(directory, file), 'utf8'), { scriptingEnabled: false });
    let hasDeletionReview = false;
    const nodes = [document];
    while (nodes.length) {
      const node = nodes.pop();
      const attributes = new Map(node.attrs?.map(({ name, value }) => [name, value]));
      if (node.tagName === 'meta' && attributes.get('http-equiv')?.trim().toLowerCase() === 'refresh') {
        throw new PackageError('The route documents must preserve the requested browser address.');
      }
      for (const attribute of ['href', 'src']) {
        const value = attributes.get(attribute);
        if (value?.includes('_expo/') && !value.startsWith('/_expo/')) {
          throw new PackageError('The route documents must load Expo assets through root-relative paths.');
        }
      }
      if (node.tagName === 'a' && attributes.get('href') === deletionReviewPath && !attributes.has('download')) {
        hasDeletionReview = true;
      }
      nodes.push(...(node.childNodes ?? []));
    }
    if (file === 'static/resources/delete-account.html' && !hasDeletionReview) {
      throw new PackageError('The public account deletion page must link to the signed-in review.');
    }
  }
}

export function packageStaticHosting(provider, exportDirectory, outputDirectory, env) {
  const netlify = provider === 'netlify';
  if (!netlify && provider !== 'cloudflare-pages') throw new PackageError('Choose a supported static hosting provider.');
  if (!exportDirectory || !outputDirectory) throw new PackageError('Supply the production export directory and a new output directory.');
  if (env.EXPO_PUBLIC_MINTEA_SITE_URL !== canonicalMinteaOrigin) {
    throw new PackageError('Set EXPO_PUBLIC_MINTEA_SITE_URL to the canonical Mintea origin used by the approved production export.');
  }
  checkProductionWebSettings(env);

  const source = realpathSync(exportDirectory);
  const output = resolve(outputDirectory);
  const parent = realpathSync(dirname(output));
  const fromSource = relative(source, parent);
  if (!isAbsolute(fromSource) && fromSource !== '..' && !fromSource.startsWith('..' + sep)) {
    throw new PackageError('Choose an output directory outside the source export.');
  }
  const files = exportFiles(source);
  if (!files.includes(authActionFile)) {
    throw new PackageError('The production web export is missing the standalone email confirmation page.');
  }
  if (!files.includes(emailWithdrawalFile)) {
    throw new PackageError('The production web export is missing the optional email withdrawal page.');
  }
  try { mkdirSync(output); } catch (error) {
    if (error.code === 'EEXIST') throw new PackageError('Choose a new output directory.');
    throw error;
  }

  try {
    for (const file of files) {
      const input = join(source, file);
      if (realpathSync(input) !== input || lstatSync(input).size > maxAssetBytes) {
        throw new PackageError('The export contains a linked asset or an asset exceeding 25 MiB.');
      }
      const bytes = readFileSync(input, { flag: constants.O_RDONLY | constants.O_NOFOLLOW });
      if (bytes.length > maxAssetBytes) throw new PackageError('The export contains an asset exceeding 25 MiB.');
      checkPublicSources(bytes, file, env);
      const target = join(output, file);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, bytes, { flag: 'wx' });
    }
    checkClientExport('web', output, env, { productionWeb: true, storeWeb: isStoreBuild(env) });
    const { revision } = checkBuiltWebRevision(output, env);
    checkRouteDocuments(output);
    const rules = netlify ? netlifyRules : cloudflareRules;
    if (netlify) writeFileSync(join(output, '404.html'), notFoundPage, { flag: 'wx' });
    writeFileSync(join(output, '_redirects'), rules.join('\n') + '\n', { flag: 'wx' });
    writeFileSync(join(output, '_headers'), privacyHeaders + authConfirmationHeaders + (files.includes(association)
      ? `/${association}\n  Content-Type: application/json\n` : ''), { flag: 'wx' });
    return { revision };
  } catch (error) {
    rmSync(output, { recursive: true, force: true });
    throw error;
  }
}

export function runStaticHostingPackager(packageExport, script, provider) {
  try {
    const [, , input, output, ...extra] = process.argv;
    if (extra.length) throw new PackageError(`Usage: node scripts/${script} <production-export> <new-output-directory>.`);
    const { revision } = packageExport(input, output, process.env);
    console.log(`Verified the offline ${provider} package for revision ${revision}.`);
  } catch (error) {
    console.error(error instanceof PackageError ? error.message : 'Could not package the approved production export. Check its build settings, revision, and paths.');
    process.exitCode = 1;
  }
}
