import assert from 'node:assert/strict';
import test from 'node:test';
import { checkPublishedStorePages } from '../scripts/check-client-export.mjs';

const origin = 'https://mintea.example.com';
const support = 'support@mintea.example.com';
const publisher = 'Mintea Publishing';
const settings = {
  EXPO_PUBLIC_MINTEA_SITE_URL: origin,
  EXPO_PUBLIC_MINTEA_PUBLISHER_NAME: publisher,
  EXPO_PUBLIC_MINTEA_SUPPORT_EMAIL: support,
  EXPO_PUBLIC_SUPABASE_ANON_KEY: 'private-fixture-value',
};
const deletionReviewPath = '/security/delete-account';
const routes = ['/', '/help', '/privacy', '/delete-account', deletionReviewPath];
const entryScript = '/_expo/static/js/web/release.js';
const entryStyle = '/_expo/static/css/release.css';

function markup(path, {
  canonical = origin + path,
  byline = publisher,
  email = support,
  mailbox = 'mailto:' + email,
  shell = false,
  deletionReviewLink = '<a href="/security/delete-account">Open the private review</a>',
  script = entryScript,
  style = entryStyle,
  extraHead = '',
} = {}) {
  const contact = `<a href="${mailbox}">${email}</a>`;
  const fallback = path === '/'
    ? `<main class="mintea-resource"><section id="about"><p data-mintea-publisher-contact>Mintea is operated by ${byline}.</p>${contact}</section></main>`
    : `<main class="mintea-resource" data-mintea-resource="${path.slice(1)}">
        <section data-mintea-publisher-contact><p>Published by ${byline}</p>${contact}</section>
        ${path === '/delete-account' ? deletionReviewLink : ''}</main>`;
  const content = path === deletionReviewPath ? '' : shell
    ? `<!-- <noscript>${fallback}</noscript> -->` : `<noscript>${fallback}</noscript>`;
  return `<html><head><link rel="canonical" href="${canonical}" />
    <link rel="stylesheet" href="${style}" />${extraHead}</head>
    <body>${content}<div id="root"></div><script src="${script}"></script></body></html>`;
}

function html(content) {
  return new Response(content, { headers: { 'content-type': 'text/html; charset=utf-8' } });
}

function asset(path) {
  return path.endsWith('.css')
    ? new Response('.flex-row { display: flex }', { headers: { 'content-type': 'text/css; charset=UTF-8' } })
    : new Response('globalThis.mintea = {};', { headers: { 'content-type': 'application/javascript' } });
}

test('checks the public pages, deletion review shell and app assets on the configured HTTPS origin without authentication', async () => {
  const seen = [];
  const lazyScript = '/_expo/static/js/web/module.js';
  const lazyStyle = '/_expo/static/css/print.css';
  let deadline;
  await checkPublishedStorePages(settings, async (url, options) => {
    const { origin: site, pathname, search, hash } = new URL(url);
    const page = routes.includes(pathname);
    assert.equal(site, origin);
    assert.equal(search + hash, '');
    assert.equal(options.redirect, page ? 'error' : 'manual');
    assert.equal(options.cache, 'no-store');
    assert.equal(options.credentials, 'omit');
    assert.equal(options.referrerPolicy, 'no-referrer');
    assert.equal(options.method ?? 'GET', 'GET');
    assert.deepEqual(options.headers, { Accept: page ? 'text/html' : pathname.endsWith('.css') ? 'text/css' : 'text/javascript, application/javascript' });
    assert.ok(options.signal instanceof AbortSignal);
    deadline ??= options.signal;
    assert.equal(options.signal, deadline);
    seen.push(pathname);
    if (!page) return asset(pathname);
    return html(markup(pathname, {
      script: pathname === '/help' ? '.' + entryScript : entryScript,
      extraHead: `<link href=${origin + lazyScript} rel="modulepreload">
        <link rel="preload" as="script" href="${entryScript}">
        <link rel="stylesheet" media="print" href="${lazyStyle}">
        <link rel="preload" as="style" href="${lazyStyle}">
        <script>const inline = '<script src="https://outside.example.com/ignored.js">';</script>
        <!-- <script src="https://outside.example.com/ignored.js"></script> -->
        <template><template></template><link rel="stylesheet" href="https://outside.example.com/ignored.css"></template>`,
    }));
  });
  assert.deepEqual(seen, [...routes, entryStyle, lazyScript, entryScript, lazyStyle]);
});

test('uses a configured personal publisher, approved alternate origin, and encoded mailbox', async () => {
  const personalOrigin = 'https://family.example.com';
  await checkPublishedStorePages({
    EXPO_PUBLIC_MINTEA_SITE_URL: personalOrigin + '/',
    EXPO_PUBLIC_MINTEA_PUBLISHER_NAME: "Ziyou & Family's Budget",
    EXPO_PUBLIC_MINTEA_SUPPORT_EMAIL: 'support+mintea@family.example.com',
  }, async (url) => {
    const { origin: site, pathname } = new URL(url);
    assert.equal(site, personalOrigin);
    if (!routes.includes(pathname)) return asset(pathname);
    return html(markup(pathname, {
      canonical: personalOrigin + pathname,
      byline: 'Ziyou &amp; Family&#39;s Budget',
      email: 'support+mintea@family.example.com',
      mailbox: 'mailto:support%2Bmintea@family.example.com',
    }));
  });
});

test('rejects unsafe or malformed app references before requesting any app asset', async () => {
  for (const [extraHead, reason] of [
    [`<script src="https://external.example.com${entryScript}"></script>`, /JavaScript reference.*same-origin Expo asset/],
    [`<script src="https://secret-user:private-value@mintea.example.com${entryScript}"></script>`, /JavaScript reference.*same-origin Expo asset/],
    [`<script src="//mintea.example.com${entryScript}"></script>`, /JavaScript reference.*same-origin Expo asset/],
    [`<script src="https://[invalid-host${entryScript}"></script>`, /JavaScript reference.*same-origin Expo asset/],
    [`<script src="${entryScript}?private=private-value"></script>`, /JavaScript reference.*same-origin Expo asset/],
    [`<script src="${entryScript}#private-value"></script>`, /JavaScript reference.*same-origin Expo asset/],
    [`<script src="/_expo/static/js/web/private-value/../release.js"></script>`, /JavaScript reference.*same-origin Expo asset/],
    [`<script src="/_expo/static/js/web/%2E/release.js"></script>`, /JavaScript reference.*same-origin Expo asset/],
    ['<link rel="stylesheet">', /CSS reference.*same-origin Expo asset/],
    [`<link rel="stylesheet" href="${entryScript}">`, /CSS reference.*same-origin Expo asset/],
    ['<base href="https://external.example.com/private-value">', /changes the base URL/],
  ]) {
    const seen = [];
    await assert.rejects(checkPublishedStorePages(settings, async (url) => {
      const { pathname } = new URL(url);
      seen.push(pathname);
      return html(markup(pathname, { extraHead: pathname === '/help' ? extraHead : '' }));
    }), (error) => /published \/help/.test(error.message) && reason.test(error.message) &&
      !/external\.example\.com|private-value|secret-user|invalid-host/.test(error.message));
    assert.deepEqual(seen, routes);
  }
});

test('a whitespace-only media list still applies the published stylesheet to every screen', async () => {
  await checkPublishedStorePages(settings, async (url) => {
    const path = new URL(url).pathname;
    if (!routes.includes(path)) return asset(path);
    const page = markup(path);
    return html(path === '/help' ? page.replace('rel="stylesheet"', 'rel="stylesheet" media=" \t\n"') : page);
  });
});

test('a preload or non-executing reference cannot stand in for an active script or stylesheet', async () => {
  for (const [from, to] of [
    ['<script src=', '<script type="application/json" src='],
    ['<script src=', '<script nomodule src='],

    ['<script src=', '<script language="python" src='],

    ['<script src=', '<script type="text/plain" language="javascript" src='],
    ['rel="stylesheet"', 'rel="preload" as="style"'],
    ['rel="stylesheet"', 'rel="stylesheet" type="text/plain"'],
    ['rel="stylesheet"', 'rel="stylesheet" media="print"'],
    ['rel="stylesheet"', 'rel="stylesheet" disabled'],

    ['rel="stylesheet"', 'rel="alternate stylesheet" title="Optional stylesheet"'],
  ]) {
    await assert.rejects(checkPublishedStorePages(settings, async (url) => {
      const { pathname } = new URL(url);
      assert.ok(routes.includes(pathname));
      const page = markup(pathname, {
        extraHead: '<script type="module" src="/_expo/static/js/web/runtime.js"></script>' +
          '<link rel="stylesheet" href="/_expo/static/css/runtime.css">',
      });
      return html(pathname === '/privacy' ? page.replace(from, to) : page);
    }), /privacy page does not load the same web client/);
  }
});

test('reports missing assets, fallback HTML, content type mismatches and redirects without exposing response details', async () => {
  for (const [path, invalid, reason] of [
    [entryScript, () => new Response('private-value', { status: 404 }), /JavaScript reference 1 returned HTTP 404/],
    [entryStyle, () => new Response('private-value', { status: 404 }), /CSS reference 1 returned HTTP 404/],
    [entryStyle, () => html('<html>private-value</html>'), /CSS reference 1 returned fallback HTML/],
    [entryScript, () => new Response('\ufeff<!-- private-value --><!DOCTYPE html><html>…</html>', {
      headers: { 'content-type': 'text/javascript' },
    }), /JavaScript reference 1 returned fallback HTML/],
    [entryStyle, () => new Response('<h1>private-value</h1>', { headers: { 'content-type': 'text/css' } }), /CSS reference 1 returned fallback HTML/],
    [entryStyle, () => new Response('private-value', { headers: { 'content-type': 'application/private-value' } }), /CSS reference 1.*content type/],
    [entryScript, () => Response.redirect(origin + '/help?private=private-value'), /JavaScript reference 1 redirected/],
    [entryStyle, () => Response.redirect('https://external.example.com/private-value'), /CSS reference 1 redirected/],
    [entryStyle, () => { throw new Error('private-value'); }, /CSS reference 1 could not be reached/],
  ]) {
    const seen = [];
    await assert.rejects(checkPublishedStorePages(settings, async (url, options) => {
      const { pathname } = new URL(url);
      seen.push(pathname);
      if (routes.includes(pathname)) return html(markup(pathname));
      assert.equal(options.redirect, 'manual');
      return pathname === path ? invalid() : asset(pathname);
    }), (error) => reason.test(error.message) && !/private-value|external\.example\.com/.test(error.message));
    assert.deepEqual(seen, [...routes, entryStyle, entryScript]);
  }
});

test('caps the distinct assets to probe and reads only the start of an asset', async () => {
  const extraHead = Array.from({ length: 25 }, (_, index) => `<link rel="modulepreload" href="/_expo/static/js/web/chunk-${index}.js">`).join('');
  const seen = [];
  await assert.rejects(checkPublishedStorePages(settings, async (url) => {
    const { pathname } = new URL(url);
    seen.push(pathname);
    return html(markup(pathname, { extraHead }));
  }), /too many distinct app assets/);
  assert.deepEqual(seen, routes);

  let cancelled = false;
  const script = new ReadableStream({
    start(controller) { controller.enqueue(new TextEncoder().encode('const asset = ' + '1'.repeat(2048))); },
    cancel() { cancelled = true; },
  });
  await checkPublishedStorePages(settings, async (url) => {
    const { pathname } = new URL(url);
    if (routes.includes(pathname)) return html(markup(pathname));
    return pathname === entryScript ? new Response(script, { headers: { 'content-type': 'text/javascript' } }) : asset(pathname);
  });
  assert.ok(cancelled);
});

test('rejects a missing contact and an unusable website before requests', async () => {
  for (const overrides of [
    { EXPO_PUBLIC_MINTEA_SUPPORT_EMAIL: '' },
    { EXPO_PUBLIC_MINTEA_SITE_URL: 'https://mintea-seven.vercel.app' },
    { EXPO_PUBLIC_MINTEA_SITE_URL: 'https://mintea.example.com/?private=hidden' },
  ]) {
    let requests = 0;
    await assert.rejects(checkPublishedStorePages({ ...settings, ...overrides }, async () => { requests++; }),
      (error) => /EXPO_PUBLIC_MINTEA_/.test(error.message) && !/hidden|private-fixture-value/.test(error.message));
    assert.equal(requests, 0);
  }
});

test('rejects stale shells, incorrect publisher contact, canonical URLs, and stale linked files', async () => {
  for (const [path, override, reason] of [
    ['/help', { shell: true }, /\/help.*no-JavaScript/],
    ['/help', { byline: 'unexpected-private-publisher' }, /\/help.*publisher/],
    ['/privacy', { mailbox: 'mailto:unexpected-private-address@mintea.example.com' }, /\/privacy.*support email/],
    ['/privacy', { canonical: 'https://unexpected-private-origin.example.com/privacy' }, /\/privacy.*canonical/],
    ['/delete-account', { canonical: origin + '/help' }, /\/delete-account.*canonical/],
    ['/delete-account', { deletionReviewLink: '<a href="/download">Get the app</a>' }, /\/delete-account.*browser deletion review/],
    ['/help', { script: '/_expo/static/js/web/stale.js' }, /\/help.*same web client/],
  ]) {
    await assert.rejects(checkPublishedStorePages(settings, async (url) => {
      const { pathname } = new URL(url);
      return html(markup(pathname, pathname === path ? override : {}));
    }), (error) => reason.test(error.message) && !/unexpected-private|private-fixture-value|stale\.js/.test(error.message),
    `reject ${path} with ${Object.keys(override).join(', ')}`);
  }
});

test('rejects a deletion review URL that does not serve the signed-out Mintea client', async () => {
  for (const [response, reason] of [
    [() => new Response('unavailable', { status: 404 }), /must return HTTP 200 HTML/],
    [() => new Response('sign-in required', { status: 401 }), /must return HTTP 200 HTML/],
    [() => Response.redirect(origin + '/sign-in'), /must return HTTP 200 HTML/],
    [() => Response.redirect('https://outside.example.com/private-route'), /must return HTTP 200 HTML/],
    [() => Response.json({ error: 'unavailable' }), /must return HTTP 200 HTML/],
    [() => html('<div id="root"></div>'), /does not load the same web client/],
    [() => html(markup(deletionReviewPath, { script: '/_expo/static/js/web/stale.js' })), /does not load the same web client/],
    [() => html(markup(deletionReviewPath).replace('<div id="root"></div>', '<template><div id="root"></div></template>')), /app root/],
  ]) {
    await assert.rejects(checkPublishedStorePages(settings, async (url) => {
      const { pathname } = new URL(url);
      if (pathname === deletionReviewPath) return response();
      return routes.includes(pathname) ? html(markup(pathname)) : asset(pathname);
    }), (error) => error.message.includes(deletionReviewPath) && reason.test(error.message) &&
      !/outside\.example\.com|private-route|stale\.js/.test(error.message));
  }
});

test('the public pages and deletion review have one reachable Expo mount point with scripts enabled', async () => {
  const verify = (target, root) => checkPublishedStorePages(settings, async (url) => {
    const path = new URL(url).pathname;
    if (!routes.includes(path)) return asset(path);
    const page = markup(path);
    return html(path === target ? page.replace('<div id="root"></div>', root) : page);
  });
  for (const path of routes) {
    const mount = '<div id="root"></div>';
    for (const invalid of [
      '', '<div hidden id="root"></div>' + mount,
      '<svg id="root"></svg>' + mount,
      '<span id="root"></span>' + mount,
      '<template id="root"></template>' + mount,
      '<div hidden>' + mount + '</div>',
      '<svg><foreignObject>' + mount + '</foreignObject></svg>',
      '<div style="min-height:100vh;display:none" id="root"></div>',
      '<details>' + mount + '</details>',
      '<div inert>' + mount + '</div>',
      '<object data="/logo.svg">' + mount + '</object>',
      '<datalist>' + mount + '</datalist>',
      '<canvas>' + mount + '</canvas>',
      '<progress>' + mount + '</progress>',
      '<meter>' + mount + '</meter>',
    ]) {
      await assert.rejects(verify(path, invalid), (error) => error.message.includes(path) && /web app root/.test(error.message));
    }
    await verify(path, '<template>' + mount + '</template><noscript>' + mount + '</noscript>' + mount);
    await verify(path, '<div id="root" style="min-height: 100vh;"></div>');
  }
});

test('inert markup and quoted strings cannot supply canonical metadata, public contact or a deletion review', async () => {
  const cases = [
    [/<link rel="canonical"[^>]*>/, /canonical/],
    [/<noscript>[\s\S]*?<\/noscript>/, /no-JavaScript/],
    [/<section data-mintea-publisher-contact>[\s\S]*?<\/section>/, /no-JavaScript/],
    [/<p>Published by [^<]*<\/p>/, /no-JavaScript/],
    [/<a href="mailto:[^<]*<\/a>/, /no-JavaScript/],
    [/<a href="\/security\/delete-account">[^<]*<\/a>/, /browser deletion review/],
  ];
  for (const [target, reason] of cases) {
    for (const wrapper of [
      '<template><template></template>$&</template>',
      '<script>const example = `$&`;</script>',
      '<style>/* $& */</style>',
      '<textarea>$&</textarea>',
      '<!-- $& -->',
      '<div data-example=\'$&\'></div>',
      '<div hidden>$&</div>',
      '<div style="display: none">$&</div>',
      '<div style="visibility: hidden !important">$&</div>',
      '<div popover>$&</div>',
      '<dialog>$&</dialog>',
      '<details>$&</details>',
      '<audio>$&</audio>',
      '<video>$&</video>',
      '<object data="/logo.svg">$&</object>',
      '<datalist>$&</datalist>',
      '<progress>$&</progress>',
      '<meter>$&</meter>',
      '<svg style="display:none"><foreignObject>$&</foreignObject></svg>',
      '<svg visibility="hidden"><foreignObject>$&</foreignObject></svg>',
    ]) {
      await assert.rejects(checkPublishedStorePages(settings, async (url) => {
        const { pathname } = new URL(url);
        assert.ok(routes.includes(pathname));
        const body = markup(pathname);
        return html(pathname === '/delete-account' ? body.replace(target, wrapper) : body);
      }), (error) => error.message.includes('/delete-account') && reason.test(error.message),
      'ignore ' + target + ' inside ' + wrapper);
    }
  }
});

test('canvas fallback may contain public instructions when scripting is disabled', async () => {
  await checkPublishedStorePages(settings, async (url) => {
    const { pathname } = new URL(url);
    if (!routes.includes(pathname)) return asset(pathname);
    return html(markup(pathname).replace(/<noscript>[\s\S]*?<\/noscript>/, '<canvas>$&</canvas>'));
  });
});

test('inert copies before the real metadata and fallback do not interfere with a valid page', async () => {
  await checkPublishedStorePages(settings, async (url) => {
    const { pathname } = new URL(url);
    if (!routes.includes(pathname)) return asset(pathname);
    const page = markup(pathname, { extraHead: '<template><link rel="canonical" href="https://example.com" /></template>' });
    return html(page.replace('<body>', '<body><noscript><style>body { height: auto }</style></noscript>' +
      '<script>const example = \'<noscript><main class="mintea-resource"></main></noscript>\';</script>'));
  });
});

test('a stylesheet relation is a token regardless of casing, surrounding whitespace or other tokens', async () => {
  for (const rel of [' stylesheet ', '\nStyleSheet\t', 'preload\tstylesheet', 'stylesheet stylesheet']) {
    await checkPublishedStorePages(settings, async (url) => {
      const { pathname } = new URL(url);
      if (!routes.includes(pathname)) return asset(pathname);
      const page = markup(pathname);
      return html(pathname === '/privacy' ? page.replace('rel="stylesheet"', 'rel="' + rel + '"') : page);
    });
  }
});

test('foreign script and stylesheet references cannot replace active HTML entries', async () => {
  for (const namespace of ['svg', 'math']) {
    for (const target of [/<script src="[^"]+"><\/script>/, /<link rel="stylesheet"[^>]+>/]) {
      await assert.rejects(checkPublishedStorePages(settings, async (url) => {
        const { pathname } = new URL(url);
        assert.ok(routes.includes(pathname));
        const original = markup(pathname);
        const entry = original.match(target)[0];
        const foreign = '<' + namespace + '>' + entry + '</' + namespace + '>';
        return html(original.replace(entry, '').replace('</body>', foreign + '</body>'));
      }), /does not load the same web client/);
    }
  }
});

test('recognizes HTML JavaScript types on entry elements and asset responses', async () => {
  const types = [
    'application/ecmascript', 'application/javascript', 'application/x-ecmascript', 'application/x-javascript',
    'text/ecmascript', 'text/javascript', 'text/javascript1.0', 'text/javascript1.1', 'text/javascript1.2',
    'text/javascript1.3', 'text/javascript1.4', 'text/javascript1.5', 'text/jscript', 'text/livescript',
    'text/x-ecmascript', 'text/x-javascript',
  ];
  for (const type of types) {
    await checkPublishedStorePages(settings, async (url) => {
      const { pathname } = new URL(url);
      if (pathname === entryScript) {
        return new Response('globalThis.mintea = {};', { headers: { 'content-type': type + '; charset=utf-8' } });
      }
      if (!routes.includes(pathname)) return asset(pathname);
      const page = markup(pathname);
      return html(pathname === '/help' ? page.replace('<script src=', '<script type="' + type.toUpperCase() + '" src=') : page);
    });
  }
});

test('legacy script language is used only when the entry omits type', async () => {
  for (const attrs of ['language="JAVASCRIPT"', 'language="javascript1.5"', 'language=""', 'type="" language="python"', 'type="module" language="python"']) {
    await checkPublishedStorePages(settings, async (url) => {
      const { pathname } = new URL(url);
      if (!routes.includes(pathname)) return asset(pathname);
      const page = markup(pathname);
      return html(pathname === '/help' ? page.replace('<script src=', '<script ' + attrs + ' src=') : page);
    });
  }
});

test('rejects redirects, non-HTML responses, and request failures without echoing private details', async () => {
  for (const invalid of [
    () => Response.redirect(origin + '/privacy?private=unexpected-private-data'),
    () => Response.redirect('https://external.example.com/?private=unexpected-private-data'),
    () => Response.json({ details: 'unexpected-private-data' }),
    () => { throw new Error('unexpected-private-data'); },
  ]) {
    await assert.rejects(checkPublishedStorePages(settings, async (url) => {
      const { pathname } = new URL(url);
      return pathname === '/help' ? invalid() : html(markup(pathname));
    }), (error) => /published \/help page must return HTTP 200 HTML directly/.test(error.message) &&
      !/unexpected-private-data|external\.example\.com|private-fixture-value/.test(error.message));
  }
});
