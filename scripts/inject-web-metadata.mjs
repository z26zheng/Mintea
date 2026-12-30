import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import expoEnv from '@expo/env';
import appConfig from '../apps/mintea/app.json' with { type: 'json' };
import { creditProtectionDirectory, creditReportSite } from '../packages/core/src/domain/creditJournal.ts';
import { checkBuiltWebRevision, stampWebRelease } from './check-client-export.mjs';
import { authActionFile, authActionHtml } from './auth-email-action.mjs';
import { escapeHtml } from './web-html.mjs';
import { writeIosAssociation } from './plaid-ios-association.mjs';
import { writeOptionalEmailWithdrawalPage } from './optional-email-withdrawal-page.mjs';
import { guides } from '../apps/mintea/lib/guideTopics.ts';
import { httpsSiteOrigin, legacyMinteaOrigin, publishedMinteaOrigin } from '../apps/mintea/lib/siteUrl.js';
import {
  connectAppleEula, connectTermsPrices, connectTermsSections, connectTermsTax,
  deletionSections, getPublicSupportContact, landingSiteTitle, privacyPolicyRevision, publicContactCopy, publicContactSafety, publicContactVerification, publicProviderNotice,
  publicIssueScope, publicIssueTracker, publicResources,
} from '../apps/mintea/lib/publicResources.ts';

// The postexport runs in a separate process. Match the production Expo export's
// dotenv precedence and its offline preview switch.
expoEnv.loadProjectEnv(process.cwd(), { mode: 'production' });
const offlinePreview = /^(?:1|true)$/i.test(process.env.EXPO_NO_CLIENT_ENV_VARS ?? '');
const accountReviewAvailable = !offlinePreview &&
  Boolean(process.env.EXPO_PUBLIC_SUPABASE_URL && process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY);
const contact = offlinePreview ? null : getPublicSupportContact();

const indexPath = path.resolve(process.cwd(), 'dist/index.html');
await writeIosAssociation(path.dirname(indexPath), offlinePreview ? {} : process.env);
const description =
  'Track net worth, plan a budget, spot recurring bills and set savings goals for free. Explore Mintea with sample data. No bank login needed.';
function demoPreviewOrigin(env) {
  // Only use Vercel's deployment hostname in an explicit Preview environment.
  // A local or independently hosted export has no approved sharing origin yet.
  const host = env.VERCEL_URL;
  const productionHost = env.VERCEL_PROJECT_PRODUCTION_URL?.toLowerCase();
  if (env.VERCEL_ENV !== 'preview' || !productionHost || !/^[a-z0-9.-]+\.vercel\.app$/i.test(host ?? '')) return null;
  const origin = httpsSiteOrigin('https://' + host);
  return origin && origin !== legacyMinteaOrigin && origin !== 'https://' + productionHost ? origin : null;
}

const siteOrigin = offlinePreview ? demoPreviewOrigin(process.env) : publishedMinteaOrigin();
const siteUrl = siteOrigin ? siteOrigin + '/' : null;
const socialImage = siteUrl ? siteUrl + 'og.png' : null;
const socialImageAlt = 'Mintea — Your money, in a minute. A phone showing a sample balance beside a cup of mint tea.';

function pageMetadata(pageTitle, pageDescription, url = null) {
  const title = escapeHtml(pageTitle);
  const description = escapeHtml(pageDescription);
  const pageUrl = url ? `\n    <meta property="og:url" content="${escapeHtml(url)}" />` : '';
  const canonical = url && !offlinePreview ? `\n    <link rel="canonical" href="${escapeHtml(url)}" />` : '';
  const appName = escapeHtml(appConfig.expo.name);
  const demoMode = offlinePreview ? '\n    <meta name="mintea-build-mode" content="demo" />' : '';
  const imageMetadata = socialImage ? `
    <meta property="og:image" content="${escapeHtml(socialImage)}" />
    <meta property="og:image:width" content="1200" />
    <meta property="og:image:height" content="630" />
    <meta property="og:image:alt" content="${socialImageAlt}" />` : '';
  const twitterImage = socialImage ? `
    <meta name="twitter:image" content="${escapeHtml(socialImage)}" />
    <meta name="twitter:image:alt" content="${socialImageAlt}" />` : '';
  return `
    <title>${title}</title>${canonical}${demoMode}
    <meta name="description" content="${description}" />
    <meta name="application-name" content="${appName}" />
    <meta name="apple-mobile-web-app-title" content="${appName}" />
    <meta property="og:type" content="website" />
    <meta property="og:site_name" content="${appName}" />
    <meta property="og:title" content="${title}" />
    <meta property="og:description" content="${description}" />${pageUrl}${imageMetadata}
    <meta name="twitter:card" content="${socialImage ? 'summary_large_image' : 'summary'}" />
    <meta name="twitter:title" content="${title}" />
    <meta name="twitter:description" content="${description}" />${twitterImage}`;
}

function isPageMetadata(tag) {
  if (/^<title(?=[\s>])/i.test(tag)) return true;
  const link = /^<link(?=[\s/>])/i.test(tag);
  if (!link && !/^<meta(?=[\s/>])/i.test(tag)) return false;
  const attributes = tag.matchAll(/\s+([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g);
  for (const [, name, doubleQuoted, singleQuoted, bare] of attributes) {
    const value = (doubleQuoted ?? singleQuoted ?? bare ?? '').trim().toLowerCase();
    if (link && /^rel$/i.test(name) && value.split(/\s+/).includes('canonical')) return true;
    if (!link && /^(name|property)$/i.test(name) &&
        (value === 'description' || value === 'mintea-build-mode' || value === 'application-name' || value === 'apple-mobile-web-app-title' ||
          value.startsWith('og:') || value.startsWith('twitter:'))) return true;
  }
  return false;
}

const headOpen = /<head(?=[\s>])(?:"[^"]*"|'[^']*'|[^"'>])*>/i;

function normalizeMetadata(html, metadata) {
  const opening = headOpen.exec(html);
  if (!opening) throw new Error('Missing Expo web head.');
  const start = opening.index + opening[0].length;
  const tail = html.slice(start);
  // Protect comments and raw/template content so examples of tags within
  // them aren't mistaken for page metadata. Quoted attributes may contain >.
  const tags = /[ \t]*(?:\r?\n[ \t]*)?(<!--[\s\S]*?-->|<(script|style|noscript|template)(?=[\s>])(?:"[^"]*"|'[^']*'|[^"'>])*>[\s\S]*?<\/\2\s*>|<title(?=[\s>])[^>]*>[\s\S]*?<\/title\s*>|<(?:meta|link)(?=[\s/>])(?:"[^"]*"|'[^']*'|[^"'>])*>|<\/head\s*>)/gi;
  let preserved = '';
  let cursor = 0;
  for (const token of tail.matchAll(tags)) {
    const [whole, tag] = token;
    const end = token.index + whole.length;
    if (/^<\/head\s*>$/i.test(tag)) {
      const content = (preserved + tail.slice(cursor, token.index)).trimEnd();
      return `${html.slice(0, start)}${content}${metadata}\n  ${tag}${tail.slice(end)}`;
    }
    if (isPageMetadata(tag)) {
      preserved += tail.slice(cursor, token.index);
      cursor = end;
    }
  }
  throw new Error('Missing closing Expo web head tag.');
}

// Expo also uses index.html for auth, private and unknown routes. Only the
// known public documents below can claim their exact page URL.
let html = normalizeMetadata(await readFile(indexPath, 'utf8'), pageMetadata(landingSiteTitle, description));

// Keep the initial state usable even if the network drops before the router
// loads. A manual reload preserves the current path and query. Never replay
// a sign-in callback automatically or echo the address in the page.
if (!html.includes('id="mintea-opening"')) {
  // Seed the same color class NativeWind uses, before any route code runs.
  const theme = `
    <script id="mintea-startup-theme">
      (() => {
        let preference;
        try { preference = localStorage.getItem('mintea.theme-preference'); } catch {}
        const dark = preference === 'dark' ||
          (preference !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches);
        const root = document.documentElement;
        root.classList.toggle('dark', dark);
        root.setAttribute('data-mintea-opening-theme', dark ? 'dark' : 'light');
      })();
    </script>
    <style>
      html[data-mintea-opening-theme="light"] { background: #fffcf4; color-scheme: light; }
      html[data-mintea-opening-theme="dark"] { background: #0d1810; color-scheme: dark; }
    </style>`;
  html = html.replace(headOpen, (open) => `${open}${theme}`);
  const opening = `
    <style>
      #mintea-opening {
        position: fixed; inset: 0; z-index: 10; display: grid; place-content: center;
        justify-items: center; gap: 14px; padding: 24px; text-align: center;
        font: 500 16px/1.4 system-ui, sans-serif; background: #fffcf4; color: #172e1c;
      }
      #mintea-opening img { border-radius: 14px; }
      #mintea-opening a {
        color: inherit; text-decoration: underline; padding: 12px 16px;
        visibility: hidden; animation: mintea-slow-start 0s 8s forwards;
      }
      @keyframes mintea-slow-start { to { visibility: visible; } }
      html.dark #mintea-opening { background: #0d1810; color: #fffcf4; }
      @media (prefers-color-scheme: dark) {
        html:not([data-mintea-opening-theme]) #mintea-opening { background: #0d1810; color: #fffcf4; }
      }
    </style>
    <noscript><style>#mintea-opening { display: none; }</style></noscript>
    <div id="mintea-opening">
      <img src="/favicon.ico" alt="" width="52" height="52" />
      <span role="status">Opening Mintea…</span>
      <a href="" referrerpolicy="no-referrer">Reload Mintea</a>
    </div>`;
  if (!html.includes('<div id="root">')) throw new Error('Missing Expo web root.');
  html = html.replace('<div id="root">', `${opening}\n    <div id="root">`);
}

const productionWeb = !offlinePreview && process.env.VERCEL_ENV === 'production';
if (productionWeb) {
  html = stampWebRelease(html, path.dirname(indexPath), process.env);
}
await writeFile(indexPath, html);

function section({ id, title, paragraphs, creditReportLinkLabel }) {
  const link = creditReportLinkLabel
    ? `<p><a href="${escapeHtml(creditReportSite)}" target="_blank" rel="noopener noreferrer">${escapeHtml(creditReportLinkLabel)}</a></p>` : '';
  const bureauLinks = id === 'credit-protection' ? creditProtectionDirectory.map(({ bureau, links }) =>
    `<h3>${escapeHtml(bureau)}</h3><ul>${links.map(({ url, label }) =>
      `<li><a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer" aria-label="${escapeHtml(`${label} · ${bureau}`)}">${escapeHtml(label)}</a></li>`
    ).join('')}</ul>`
  ).join('') : '';
  return `<section><h2>${escapeHtml(title)}</h2>${paragraphs.map((paragraph) => `<p>${escapeHtml(paragraph)}</p>`).join('')}${link}${bureauLinks}</section>`;
}

function contactSection(route) {
  if (!contact) return '';
  const { heading, description } = publicContactCopy[route];
  const verification = route === 'terms' ? '' : `<p>${escapeHtml(publicContactVerification)}</p>`;
  return `<section data-mintea-publisher-contact><h2>${escapeHtml(heading)}</h2><p>Published by ${escapeHtml(contact.publisher)}</p>
    <p>${escapeHtml(description)}</p>
    <p>${escapeHtml(publicProviderNotice)}</p>
    <p><a href="${escapeHtml(contact.href)}">${escapeHtml(contact.email)}</a></p>
    <p>${escapeHtml(publicContactSafety)}</p>${verification}</section>`;
}

const fallbackStyle = `<style>
      /* The interactive app scrolls inside #root. Without JavaScript the
         browser owns scrolling, including on long privacy pages. */
      html, body { height: auto; min-height: 100%; overflow: visible; background: #fffcf4; color-scheme: light; }
      #root { display: none; }
      .mintea-resource { max-width: 44rem; margin: 0 auto; padding: 2rem 1.25rem 4rem; font: 1rem/1.55 system-ui, sans-serif; color: #172e1c; overflow-wrap: anywhere; }
      .mintea-resource h1 { font-size: clamp(2rem, 6vw, 3rem); letter-spacing: -.045em; font-weight: 650; line-height: 1.1; }
      .mintea-resource p, .mintea-resource nav { margin-top: 1rem; }
      .mintea-resource nav { display: flex; flex-wrap: wrap; gap: .25rem 1rem; }
      .mintea-resource nav a { display: flex; align-items: center; min-height: 44px; }
      .mintea-resource a { color: #225330; text-decoration: underline; text-underline-offset: .18em; font-weight: 550; }
      .mintea-resource a:focus-visible { outline: 2px solid currentColor; outline-offset: 3px; }
      .mintea-resource h2 { margin-top: 1.8rem; font-size: 1.25rem; line-height: 1.3; font-weight: 600; }
      .mintea-resource #about { scroll-margin-top: 2rem; }
      @media (prefers-color-scheme: dark) {
        html, body { background: #0d1810; color-scheme: dark; }
        .mintea-resource { color: #fffcf4; }
        .mintea-resource a { color: #c0e69e; }
      }
    </style>`;

function homeFallback() {
  const intro = contact ? `<section id="about" tabindex="-1" aria-labelledby="about-title">
        <h1 id="about-title">About Mintea</h1>
        <p data-mintea-publisher-contact>Mintea is operated by ${escapeHtml(contact.publisher)}.</p>`
    : '<section><h1>Mintea</h1>';
  const support = contact ? `<p>${escapeHtml(publicProviderNotice)}</p>
        <p><a href="${escapeHtml(contact.href)}">${escapeHtml(contact.email)}</a></p>
        <p>${escapeHtml(publicContactSafety)}</p>` : '';
  return `<noscript>${fallbackStyle}
    <main class="mintea-resource">
      ${intro}
        <p>Mintea is a free personal finance app for tracking balances and spending, creating budgets, and planning for bills and savings. You can enter balances and transactions yourself. New accounts and new bank connections are paused.</p>
        <p>Enable JavaScript to ${offlinePreview ? 'try the demo with sample data' : 'sign in or try the demo'}. You can read the pages below without it.</p>
        <h2>Support and account information</h2>
        ${support}
        <nav aria-label="Mintea resources">
          <a href="/help">Help center</a><a href="/privacy">Privacy policy</a><a href="/terms">Connect terms</a><a href="/delete-account">Delete your Mintea account</a>
        </nav>
      </section>
    </main>
  </noscript>`;
}

function resourceDescription(route, page) {
  return route === 'delete-account' && !accountReviewAvailable
    ? 'To open the review, use the Mintea app or website where you created your account.' : page.description;
}

function resourceFallback(route, page) {
  const deletion = route === 'delete-account';
  const terms = route === 'terms';
  const topics = deletion ? deletionSections : terms ? connectTermsSections : guides[route];
  const introduction = resourceDescription(route, page);
  const reviewLink = deletion && accountReviewAvailable
    ? '<p>Use the Mintea app or enable JavaScript to <a href="/security/delete-account">open the signed-in deletion review</a>.</p>' : '';
  const revision = route === 'privacy'
    ? `<p>Policy revision <time datetime="${privacyPolicyRevision.date}">${privacyPolicyRevision.displayDate}</time></p>` : '';
  const related = Object.entries(publicResources).filter(([slug]) => slug !== route)
    .map(([slug, resource]) => `<a href="/${slug}">${escapeHtml(resource.heading)}</a>`).join('');
  const pricing = terms ? `<section><h2>Proposed pricing</h2><dl>${connectTermsPrices.map(({ label, price, period }) =>
    `<dt>${escapeHtml(label)}</dt><dd>${escapeHtml(price + ' ' + period)}</dd>`).join('')}</dl>
    <p>${escapeHtml(connectTermsTax)}</p></section>` : '';
  return `<noscript>${fallbackStyle}
    <main class="mintea-resource" data-mintea-resource="${route}">
      <nav aria-label="Mintea resources"><a href="/">Mintea</a>${related}</nav>
      <h1>${escapeHtml(page.heading)}</h1><p>${escapeHtml(introduction)}</p>
      ${revision}
      ${reviewLink}
      ${pricing}
      ${contactSection(route)}
      ${topics.map(section).join('\n')}
      ${terms ? `<p><a href="${escapeHtml(connectAppleEula)}">Apple Standard End User License Agreement</a></p>` : ''}
      ${route === 'help' ? `<section><h2>Known issues</h2><p>${escapeHtml(publicIssueScope)}</p><a href="${publicIssueTracker}">View public issues</a></section>` : ''}
    </main>
  </noscript>`;
}

// Keep the Expo SPA and its client navigation. Each public URL also gets
// accurate metadata and readable content when JavaScript is disabled.
const resourceDir = path.join(path.dirname(indexPath), 'static/resources');
await mkdir(resourceDir, { recursive: true });
// Leave Expo's script warning on routes without standalone content.
const publicHtml = html.replace(/<noscript>\s*You need to enable JavaScript to run this app\.\s*<\/noscript>/, '');
const home = normalizeMetadata(publicHtml, pageMetadata(landingSiteTitle, description, siteUrl));
await writeFile(path.join(resourceDir, 'home.html'), home.replace('<div id="root">', (root) => `${homeFallback()}\n    ${root}`));
await Promise.all(Object.entries(publicResources).map(([route, page]) => {
  const metadata = pageMetadata(`${page.title} · Mintea`, resourceDescription(route, page), siteUrl ? new URL(route, siteUrl).href : null);
  const resource = normalizeMetadata(publicHtml, metadata).replace('<div id="root">', `${resourceFallback(route, page)}\n    <div id="root">`);
  return writeFile(path.join(resourceDir, `${route}.html`), resource);
}));
// Preview deployments use the same rewrites. Serve an inert page without
// a verification endpoint instead of forwarding a fragment to the app.
const confirmation = path.join(path.dirname(indexPath), authActionFile);
await mkdir(path.dirname(confirmation), { recursive: true });
await writeFile(confirmation, authActionHtml({ preview: !productionWeb }));
await writeOptionalEmailWithdrawalPage(path.dirname(indexPath), productionWeb ? {
  projectUrl: accountReviewAvailable ? httpsSiteOrigin(process.env.EXPO_PUBLIC_SUPABASE_URL) : null,
  supportEmail: contact?.email,
} : {});
if (productionWeb) checkBuiltWebRevision(path.dirname(indexPath), process.env);
