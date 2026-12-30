import { createHmac, randomBytes } from 'node:crypto';
import { canonicalMinteaOrigin as origin } from '../../apps/mintea/lib/siteUrl.js';
import { authOrigin, serveWebFile } from './isolatedWebExport.mjs';

export const authStorageKey = 'sb-' + new URL(authOrigin).hostname.split('.')[0] + '-auth-token';
export const clock = new Date('2028-01-24T18:00:00Z');
export const viewer = '77000000-0000-4000-8000-000000000001';
export const household = '77000000-0000-4000-8000-000000000002';

function session() {
  const metadata = { provider: 'email', providers: ['email'] };
  const now = Math.floor(clock.getTime() / 1000);
  const expires = now + 3600;
  const user = {
    id: viewer, role: 'authenticated', aud: 'authenticated', email: 'fixture-reader@example.test',
    email_confirmed_at: clock.toISOString(), created_at: clock.toISOString(), app_metadata: metadata,
    user_metadata: {}, factors: [],
  };
  const encode = data => Buffer.from(JSON.stringify(data)).toString('base64url');
  const header = encode({ alg: 'HS256', typ: 'JWT' });
  const payload = encode({
    iss: authOrigin + '/auth/v1', aud: user.aud, sub: viewer, email: user.email, role: user.role,
    app_metadata: metadata, aal: 'aal1', amr: [{ method: 'password', timestamp: now }],
    session_id: '77000000-0000-4000-8000-000000000003', iat: now, exp: expires,
  });
  const signature = createHmac('sha256', randomBytes(32)).update(header + '.' + payload).digest('base64url');
  return {
    user, token_type: 'bearer', access_token: [header, payload, signature].join('.'),
    refresh_token: 'fictional-fixture-refresh', expires_at: expires, expires_in: 3600,
  };
}

// Keep every request inside this disposable context. Each feature supplies only
// its own read responses. A reload after sign-out must stay signed out.
export async function installSignedInWebExport(context, respond) {
  const saved = session();
  const rejected = [];
  const requests = [];
  await context.addInitScript(({ origin, key, saved }) => {
    if (location.origin !== origin || sessionStorage.getItem('signed-in-fixture-loaded')) return;
    localStorage.setItem(key, JSON.stringify(saved));
    sessionStorage.setItem('signed-in-fixture-loaded', '1');
  }, { origin, key: authStorageKey, saved });
  await context.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    const method = request.method();
    // WebKit routes the SVG object URL through this handler before PNG
    // conversion. Its origin matches the page, but its bytes live in the
    // browser's blob store. Only the local browser can resolve it.
    if (url.protocol === 'blob:' && url.origin === origin && method === 'GET') return route.continue();
    if (url.origin === origin && ['GET', 'HEAD'].includes(method)) return serveWebFile(route, url);
    const reject = () => { rejected.push([method, url.origin, url.pathname]); return route.abort(); };
    if (url.origin !== authOrigin) return reject();
    const headers = {
      'access-control-allow-origin': origin,
      'access-control-allow-headers': request.headers()['access-control-request-headers'] ??
        'authorization, apikey, content-type, x-client-info, accept-profile, content-profile, range',
      'access-control-allow-methods': 'GET, HEAD, OPTIONS, POST',
    };
    if (method === 'OPTIONS') return route.fulfill({ status: 204, headers });
    const reply = (json, status = 200) => {
      if (Array.isArray(json)) {
        headers['access-control-expose-headers'] = 'Content-Range';
        headers['content-range'] = json.length ? `0-${json.length - 1}/${json.length}` : '*/0';
      }
      return route.fulfill({ json, status, headers });
    };
    const endpoint = url.pathname;
    requests.push([method, endpoint]);
    if (method === 'POST' && endpoint === '/rest/v1/rpc/mintea_signup_open' && request.postData() === '{}') return reply(false);
    if (request.headers().authorization !== 'Bearer ' + saved.access_token) return reject();
    if (method === 'GET') {
      switch (endpoint) {
        case '/auth/v1/user': return reply(saved.user);
        case '/rest/v1/household_members': return reply([{ household_id: household, user_id: viewer, role: 'owner' }]);
        case '/rest/v1/profiles':
          return reply({ id: viewer, household_id: household, display_name: 'Fictional reader', timezone: 'UTC' });
        case '/rest/v1/households': return reply({ timezone: 'UTC' });
      }
    }
    return respond({ endpoint, method, request, url, reply }) ?? reject();
  });
  return { rejected, requests };
}
