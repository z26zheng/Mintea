import { pathToFileURL } from 'node:url';
import { FinicityReadError, finicityReadErrorCode, readFinicitySandboxTransactions } from './bank-feed/finicity-sandbox.ts';

// Use an existing short-lived token. This operator check creates no customers,
// starts no refresh, and exposes only counts for an already linked test account.
export async function summarizeFinBankActivity(env, request = fetch) {
  const {
    MINTEA_FINICITY_SANDBOX_QA: enabled, MINTEA_FINICITY_SANDBOX_APP_KEY: key,
    MINTEA_FINICITY_SANDBOX_APP_TOKEN: token, MINTEA_FINICITY_TEST_CUSTOMER: customerId,
    MINTEA_FINICITY_TEST_ACCOUNT: accountId, MINTEA_FINICITY_TEST_INSTITUTION: institutionId,
    MINTEA_FINICITY_TEST_USERNAME: testUsername,
    MINTEA_FINICITY_TEST_LOGIN: institutionLoginId, MINTEA_FINICITY_FIRST_DATE: firstDate,
    MINTEA_FINICITY_THROUGH_DATE: throughDate,
  } = env;
  if (enabled !== '1' || env.NODE_TLS_REJECT_UNAUTHORIZED === '0' ||
      ![key, token].every(value => typeof value === 'string' && /^[\x21-\x7e]{1,4096}$/.test(value))) {
    throw new FinicityReadError('invalid_request');
  }
  const routes = new Set([
    '/aggregation/v1/customers',
    `/aggregation/v2/customers/${customerId}/accounts/${accountId}`,
    `/aggregation/v4/customers/${customerId}/accounts/${accountId}/transactions`,
  ]);
  const observed = await readFinicitySandboxTransactions({
    customerId, testUsername, accountId, institutionId, institutionLoginId, firstDate, throughDate,
    transport(url, init) {
      if (url.origin !== 'https://api.finicity.com' || url.username || url.password || url.hash ||
          !routes.has(url.pathname) || (url.pathname === '/aggregation/v1/customers' &&
            (url.searchParams.get('type') !== 'testing' || url.searchParams.get('username') !== testUsername)) ||
          init.method !== 'GET' || !init.signal || init.signal.aborted) {
        throw new Error('Unexpected Sandbox route.');
      }
      return request(url.href, {
        method: 'GET', signal: init.signal, redirect: 'error', cache: 'no-store',
        credentials: 'omit', referrerPolicy: 'no-referrer',
        headers: { Accept: 'application/json', 'Finicity-App-Key': key, 'Finicity-App-Token': token },
      });
    },
  });
  return {
    posted: observed.postings.length,
    credits: observed.postings.filter(row => row.amountCents > 0).length,
    debits: observed.postings.filter(row => row.amountCents < 0).length,
    shadows: observed.shadows, zeroAmounts: observed.zeroAmounts, outsideWindow: observed.outsideWindow,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const counts = await summarizeFinBankActivity(process.env);
    console.log('Observed by transaction date (UTC). Posted includes settlements outside the window. No ledger changes.', JSON.stringify(counts));
  } catch (error) {
    console.error(JSON.stringify({ error: finicityReadErrorCode(error) }));
    process.exitCode = 1;
  }
}
