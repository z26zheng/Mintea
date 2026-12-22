import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const indexPath = path.resolve(process.cwd(), 'dist/index.html');
const title = 'Mintea — Free budgeting and personal finance';
const description =
  'Track net worth, plan a budget, spot recurring bills and set savings goals for free. Try Mintea with sample data before connecting an account.';
const siteUrl = 'https://mintea-seven.vercel.app/';
const socialImage = `${siteUrl}og.png`;

const metadata = `
    <meta property="og:type" content="website" />
    <meta property="og:site_name" content="Mintea" />
    <meta property="og:title" content="${title}" />
    <meta property="og:description" content="${description}" />
    <meta property="og:url" content="${siteUrl}" />
    <meta property="og:image" content="${socialImage}" />
    <meta property="og:image:width" content="1200" />
    <meta property="og:image:height" content="630" />
    <meta property="og:image:alt" content="Mintea — Your whole financial life, in focus." />
    <meta name="twitter:card" content="summary_large_image" />
    <meta name="twitter:title" content="${title}" />
    <meta name="twitter:description" content="${description}" />
    <meta name="twitter:image" content="${socialImage}" />`;

let html = await readFile(indexPath, 'utf8');
html = html.replace(/<title>.*?<\/title>/, `<title>${title}</title>`);
html = html.replace(
  /<meta name="description" content="[^"]*"\s*\/?>/,
  `<meta name="description" content="${description}" />`,
);

if (!html.includes('property="og:title"')) {
  html = html.replace('</head>', `${metadata}\n  </head>`);
}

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
      html[data-mintea-opening-theme="light"] { background: #f5f7f6; color-scheme: light; }
      html[data-mintea-opening-theme="dark"] { background: #0d1411; color-scheme: dark; }
    </style>`;
  html = html.replace('<head>', `<head>${theme}`);
  const opening = `
    <style>
      #mintea-opening {
        position: fixed; inset: 0; z-index: 10; display: grid; place-content: center;
        justify-items: center; gap: 14px; padding: 24px; text-align: center;
        font: 500 16px/1.4 system-ui, sans-serif; background: #f5f7f6; color: #17382c;
      }
      #mintea-opening img { border-radius: 14px; }
      #mintea-opening a {
        color: inherit; text-decoration: underline; padding: 12px 16px;
        visibility: hidden; animation: mintea-slow-start 0s 8s forwards;
      }
      @keyframes mintea-slow-start { to { visibility: visible; } }
      html.dark #mintea-opening { background: #0d1411; color: #edfaf3; }
      @media (prefers-color-scheme: dark) {
        html:not([data-mintea-opening-theme]) #mintea-opening { background: #0d1411; color: #edfaf3; }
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

await writeFile(indexPath, html);
