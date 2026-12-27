import { pathToFileURL } from 'node:url';

const origin = 'https://api.finicity.com';

function credential(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 4096 && !/[^\x21-\x7e]/.test(value);
}

export async function checkFinicityAccess(env, request = fetch) {
  const {
    MINTEA_FINICITY_SANDBOX_APP_KEY: key,
    MINTEA_FINICITY_SANDBOX_PARTNER_ID: partnerId,
    MINTEA_FINICITY_SANDBOX_PARTNER_SECRET: partnerSecret,
    MINTEA_FINICITY_TEST_CUSTOMER: customerId,
    MINTEA_FINICITY_TEST_USERNAME: username,
  } = env;
  if (env.MINTEA_FINICITY_ACCESS_QA !== '1' || env.NODE_TLS_REJECT_UNAUTHORIZED === '0' ||
      ![key, partnerId, partnerSecret].every(credential) ||
      typeof customerId !== 'string' || !/^[1-9]\d{0,15}$/.test(customerId) ||
      !Number.isSafeInteger(Number(customerId)) ||
      typeof username !== 'string' || !/^[A-Za-z0-9_-]{6,255}$/.test(username)) {
    return { error: 'invalid_configuration' };
  }

  const signal = AbortSignal.timeout(15_000);
  async function send(url, init) {
    signal.throwIfAborted();
    const response = await request(url, {
      ...init,
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      signal,
    });
    const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
    if (signal.aborted || response.redirected || (response.url && response.url !== url) ||
        response.status !== 200 || type !== 'application/json') {
      void response.body?.cancel().catch(() => {});
      signal.throwIfAborted();
      return null;
    }
    const body = await response.json();
    signal.throwIfAborted();
    return body;
  }

  const headers = { Accept: 'application/json', 'Finicity-App-Key': key };
  let failure = 'sandbox_authentication_failed';
  try {
    // Mastercard locks the partner after repeated failures. Authenticate once.
    const auth = await send(origin + '/aggregation/v2/partners/authentication', {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ partnerId, partnerSecret }),
    });
    if (!credential(auth?.token)) return { error: failure };

    failure = 'testing_customer_unverified';
    const lookupUrl = new URL('/aggregation/v1/customers', origin);
    lookupUrl.search = new URLSearchParams({ type: 'testing', username }).toString();
    const page = await send(lookupUrl.href, {
      method: 'GET',
      headers: { ...headers, 'Finicity-App-Token': auth.token },
    });
    if (page?.displaying !== 1 || page.moreAvailable !== false || (page.found !== undefined && page.found !== 1) ||
        !Array.isArray(page.customers) || page.customers.length !== 1) return { error: failure };

    const [customer] = page.customers;
    if (customer?.id !== customerId || customer.username !== username || customer.type !== 'testing') {
      return { error: failure };
    }
    return { status: 'testing_customer_verified' };
  } catch {
    return { error: signal.aborted ? 'timeout' : failure };
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = process.argv.length === 2
    ? await checkFinicityAccess(process.env)
    : { error: 'invalid_configuration' };
  if ('error' in result) {
    console.error(JSON.stringify(result));
    process.exitCode = 1;
  } else {
    console.log(JSON.stringify(result));
  }
}
