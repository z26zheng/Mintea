import { pathToFileURL } from 'node:url';
import {
  FinicityReadError, finicityReadErrorCode, readFinicitySandboxAccounts, readFinicitySandboxTransactions,
} from './bank-feed/finicity-sandbox.ts';

// Use a short-lived token to read data for an existing testing customer.
function sandboxOperator(env, request, paths) {
  const {
    MINTEA_FINICITY_SANDBOX_QA: enabled, MINTEA_FINICITY_SANDBOX_APP_KEY: key,
    MINTEA_FINICITY_SANDBOX_APP_TOKEN: token, MINTEA_FINICITY_TEST_CUSTOMER: customerId,
    MINTEA_FINICITY_TEST_INSTITUTION: institutionId, MINTEA_FINICITY_TEST_USERNAME: testUsername,
    MINTEA_FINICITY_TEST_LOGIN: institutionLoginId,
  } = env;
  if (enabled !== '1' || env.NODE_TLS_REJECT_UNAUTHORIZED === '0' ||
      ![key, token].every(value => typeof value === 'string' && /^[\x21-\x7e]{1,4096}$/.test(value))) {
    throw new FinicityReadError('invalid_request');
  }
  const routes = new Set(['/aggregation/v1/customers', ...paths(customerId, institutionLoginId)]);
  return {
    customerId, testUsername, institutionId, institutionLoginId,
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
  };
}

export async function summarizeFinBankAccounts(env, request = fetch) {
  const operator = sandboxOperator(env, request, (customerId, loginId) => [
    `/aggregation/v1/customers/${customerId}/institutionLogins/${loginId}/accounts`,
  ]);
  return readFinicitySandboxAccounts(operator);
}

export async function summarizeFinBankActivity(env, request = fetch) {
  const { MINTEA_FINICITY_TEST_ACCOUNT: accountId, MINTEA_FINICITY_FIRST_DATE: firstDate,
    MINTEA_FINICITY_THROUGH_DATE: throughDate } = env;
  const operator = sandboxOperator(env, request, customerId => [
    `/aggregation/v2/customers/${customerId}/accounts/${accountId}`,
    `/aggregation/v4/customers/${customerId}/accounts/${accountId}/transactions`,
  ]);
  const observed = await readFinicitySandboxTransactions({ ...operator, accountId, firstDate, throughDate });
  return {
    posted: observed.postings.length,
    credits: observed.postings.filter(row => row.amountCents > 0).length,
    debits: observed.postings.filter(row => row.amountCents < 0).length,
    shadows: observed.shadows, zeroAmounts: observed.zeroAmounts, outsideWindow: observed.outsideWindow,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const args = process.argv.slice(2);
    if (args.length === 1 && args[0] === '--accounts') {
      const counts = await summarizeFinBankAccounts(process.env);
      console.log('Observed account types for one fictional login.', JSON.stringify(counts));
    } else if (args.length === 0) {
      const counts = await summarizeFinBankActivity(process.env);
      console.log('Observed by transaction date (UTC). Posted includes settlements outside the window. No ledger changes.', JSON.stringify(counts));
    } else {
      throw new FinicityReadError('invalid_request');
    }
  } catch (error) {
    console.error(JSON.stringify({ error: finicityReadErrorCode(error) }));
    process.exitCode = 1;
  }
}
