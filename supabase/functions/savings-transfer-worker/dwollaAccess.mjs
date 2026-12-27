// @ts-check
export const sandboxOrigin = 'https://api-sandbox.dwolla.com';
export const sandboxMediaType = 'application/vnd.dwolla.v1.hal+json';
const accountPrefix = `${sandboxOrigin}/accounts/`;
const accountId = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;

/** @param {unknown} value @returns {value is string} */
function credential(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 4096 && !/[^\x21-\x7e]/.test(value);
}

/** @param {Response} response @param {string} mediaType */
async function readJson(response, mediaType) {
  const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (response.redirected || response.status !== 200 || type !== mediaType) return null;
  return await response.json();
}

/** @param {{ key?: string, secret?: string, request?: (url: string, init: RequestInit) => Promise<Response> }} options */
export function createDwollaSandboxAccess({ key, secret, request = fetch }) {
  /** @type {{ headers: Record<string, string>, expiresAt: number } | undefined} */
  let verifiedSession;

  /** @param {string} path @param {RequestInit} [init] */
  function send(path, init = {}) {
    return request(sandboxOrigin + path, {
      ...init,
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      signal: AbortSignal.timeout(6500),
    });
  }

  async function exchange() {
    if (!credential(key) || key.includes(':') || !credential(secret)) return { error: 'invalid_configuration' };
    const issuedAfter = Date.now();
    try {
      const response = await send('/token', {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          Authorization: 'Basic ' + btoa(`${key}:${secret}`),
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: 'grant_type=client_credentials',
      });
      if (!response.redirected && [401, 403].includes(response.status)) return { error: 'sandbox_credentials_rejected' };
      const token = await readJson(response, 'application/json');
      if (credential(token?.access_token) && typeof token.token_type === 'string' &&
          token.token_type.toLowerCase() === 'bearer' && Number.isSafeInteger(token.expires_in) && token.expires_in >= 1) {
        return {
          headers: { Accept: sandboxMediaType, Authorization: 'Bearer ' + token.access_token },
          expiresAt: issuedAfter + token.expires_in * 1000,
        };
      }
    } catch {
      // Provider responses and exceptions can contain credentials.
    }
    return { error: 'sandbox_authentication_failed' };
  }

  /** @param {string} [expectedAccountId] */
  async function verifyAccess(expectedAccountId) {
    verifiedSession = undefined;
    if (expectedAccountId && !accountId.test(expectedAccountId)) return { error: 'invalid_configuration' };
    const session = await exchange();
    if (!session.headers) return { error: session.error };
    try {
      const root = await readJson(await send('/', { method: 'GET', headers: session.headers }), sandboxMediaType);
      const href = root?._links?.account?.href;
      // Match the account in the root metadata without following the link.
      if (typeof href === 'string' && href.startsWith(accountPrefix)) {
        const id = href.slice(accountPrefix.length);
        if (accountId.test(id) && session.expiresAt > Date.now()) {
          if (expectedAccountId && id.toLowerCase() !== expectedAccountId.toLowerCase()) {
            return { error: 'sandbox_account_mismatch' };
          }
          verifiedSession = session;
          return { environment: 'sandbox', status: 'verified' };
        }
      }
    } catch {
      // Keep the root data and provider diagnostics out of the result.
    }
    return { error: 'sandbox_root_failed' };
  }

  async function sessionHeaders() {
    const session = verifiedSession ?? await exchange();
    if (!session.headers || session.expiresAt <= Date.now()) throw new Error('Dwolla Sandbox session unavailable');
    return session.headers;
  }

  return { send, verifyAccess, sessionHeaders };
}
