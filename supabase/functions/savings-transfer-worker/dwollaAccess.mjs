// @ts-check
export const sandboxOrigin = 'https://api-sandbox.dwolla.com';
export const sandboxMediaType = 'application/vnd.dwolla.v1.hal+json';
const accountPrefix = `${sandboxOrigin}/accounts/`;
const accountId = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const timeoutMs = 6500;
const maximumReplyBytes = 64 * 1024;

/** @param {unknown} value @returns {value is string} */
function credential(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 4096 && !/[^\x21-\x7e]/.test(value);
}

/** @param {{ key?: string, secret?: string, request?: (url: string, init: RequestInit) => Promise<Response> }} options */
export function createDwollaSandboxAccess({ key, secret, request = fetch }) {
  /** @type {{ headers: Record<string, string>, expiresAt: number } | undefined} */
  let verifiedSession;

  /** @param {string} path @param {RequestInit} [init] @param {AbortSignal} [signal] */
  function send(path, init = {}, signal = AbortSignal.timeout(timeoutMs)) {
    return request(sandboxOrigin + path, {
      ...init,
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      signal,
    });
  }

  /**
   * @param {string} path
   * @param {RequestInit} init
   * @param {string[]} mediaTypes
   * @param {number[]} [bodyStatuses]
   */
  async function readReply(path, init, mediaTypes, bodyStatuses = [200]) {
    const signal = AbortSignal.timeout(timeoutMs);
    async function read() {
      signal.throwIfAborted();
      const response = await send(path, init, signal);
      const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
      if (signal.aborted || response.redirected || (response.url && response.url !== sandboxOrigin + path)) {
        void response.body?.cancel().catch(() => {});
        signal.throwIfAborted();
        return null;
      }
      const metadata = { status: response.status, location: response.headers.get('location') };
      if (!bodyStatuses.includes(response.status) || !type || !mediaTypes.includes(type) || !response.body ||
          Number(response.headers.get('content-length')) > maximumReplyBytes) {
        void response.body?.cancel().catch(() => {});
        return { ...metadata, body: null };
      }
      const reader = response.body.getReader();
      const cancel = () => { void reader.cancel().catch(() => {}); };
      const decoder = new TextDecoder('utf-8', { fatal: true });
      let size = 0;
      let text = '';
      signal.addEventListener('abort', cancel, { once: true });
      try {
        for (;;) {
          signal.throwIfAborted();
          const { done, value } = await reader.read();
          signal.throwIfAborted();
          if (done) break;
          size += value.byteLength;
          if (size > maximumReplyBytes) return { ...metadata, body: null };
          text += decoder.decode(value, { stream: true });
        }
        return { ...metadata, body: JSON.parse(text + decoder.decode()) };
      } finally {
        signal.removeEventListener('abort', cancel);
        cancel();
        reader.releaseLock();
      }
    }
    /** @type {() => void} */
    let timeout = () => {};
    /** @type {Promise<never>} */
    const interrupted = new Promise((_, reject) => { timeout = () => reject(new Error('Dwolla Sandbox request timed out')); });
    signal.addEventListener('abort', timeout, { once: true });
    try {
      return await Promise.race([read(), interrupted]);
    } finally {
      signal.removeEventListener('abort', timeout);
    }
  }

  async function exchange() {
    if (!credential(key) || key.includes(':') || !credential(secret)) return { error: 'invalid_configuration' };
    const issuedAfter = Date.now();
    try {
      const response = await readReply('/token', {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          Authorization: 'Basic ' + btoa(`${key}:${secret}`),
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: 'grant_type=client_credentials',
      }, ['application/json']);
      if (response && [401, 403].includes(response.status)) return { error: 'sandbox_credentials_rejected' };
      const token = response?.body;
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

  /** @param {unknown} [expectedAccountId] */
  async function verifyAccess(expectedAccountId) {
    verifiedSession = undefined;
    if (expectedAccountId !== undefined && (typeof expectedAccountId !== 'string' || !accountId.test(expectedAccountId))) {
      return { error: 'invalid_configuration' };
    }
    const session = await exchange();
    if (!session.headers) return { error: session.error };
    try {
      const response = await readReply('/', { method: 'GET', headers: session.headers }, [sandboxMediaType]);
      const root = response?.body;
      const href = root?._links?.account?.href;
      // Match the account in the root metadata without following the link.
      if (typeof href === 'string' && href.startsWith(accountPrefix)) {
        const id = href.slice(accountPrefix.length);
        if (accountId.test(id) && session.expiresAt > Date.now()) {
          if (expectedAccountId !== undefined && id.toLowerCase() !== expectedAccountId.toLowerCase()) {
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

  return { readReply, verifyAccess, sessionHeaders };
}
