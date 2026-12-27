import { pathToFileURL } from 'node:url';

const origin = 'https://api-sandbox.dwolla.com';
const hal = 'application/vnd.dwolla.v1.hal+json';
const accountPrefix = `${origin}/accounts/`;
const accountId = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;

function credential(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 4096 && !/[^\x21-\x7e]/.test(value);
}

async function readJson(response, mediaType) {
  const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (response.redirected || response.status !== 200 || type !== mediaType) return null;
  return await response.json();
}

export async function checkDwollaSandbox(env, request = fetch) {
  const { MINTEA_DWOLLA_SANDBOX_KEY: key, MINTEA_DWOLLA_SANDBOX_SECRET: secret } = env;
  if (env.MINTEA_DWOLLA_SANDBOX_CHECK !== '1' || env.NODE_TLS_REJECT_UNAUTHORIZED === '0' ||
      !credential(key) || key.includes(':') || !credential(secret)) {
    return { error: 'invalid_configuration' };
  }

  function send(path, init) {
    return request(origin + path, {
      ...init,
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      signal: AbortSignal.timeout(6500),
    });
  }

  let failure = 'sandbox_authentication_failed';
  try {
    const tokenResponse = await send('/token', {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        Authorization: 'Basic ' + Buffer.from(`${key}:${secret}`, 'utf8').toString('base64'),
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: 'grant_type=client_credentials',
    });
    if (!tokenResponse.redirected && [401, 403].includes(tokenResponse.status)) {
      return { error: 'sandbox_credentials_rejected' };
    }
    const token = await readJson(tokenResponse, 'application/json');
    if (!credential(token?.access_token) || typeof token.token_type !== 'string' ||
        token.token_type.toLowerCase() !== 'bearer' ||
        !Number.isSafeInteger(token.expires_in) || token.expires_in < 1) {
      return { error: failure };
    }

    failure = 'sandbox_root_failed';
    const root = await readJson(await send('/', {
      method: 'GET',
      headers: { Accept: hal, Authorization: 'Bearer ' + token.access_token },
    }), hal);
    // Validate the account link in the root metadata without requesting it.
    const href = root?._links?.account?.href;
    if (typeof href !== 'string' || !href.startsWith(accountPrefix) || !accountId.test(href.slice(accountPrefix.length))) {
      return { error: failure };
    }
    return { environment: 'sandbox', status: 'verified' };
  } catch {
    return { error: failure };
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = process.argv.length === 2
    ? await checkDwollaSandbox(process.env)
    : { error: 'invalid_configuration' };
  if ('error' in result) {
    console.error(JSON.stringify(result));
    process.exitCode = 1;
  } else {
    console.log(JSON.stringify(result));
  }
}
