import { pathToFileURL } from 'node:url';
import {
  isMxIntegrationFixtureUrl, isMxIntegrationInstitutionUrl, isMxIntegrationTransactionsUrl, mxPlatformVersion,
  MxIntegrationReadError, readMxIntegrationCoverage, readMxIntegrationFixture, readMxIntegrationTransactions,
} from './bank-feed/mx-integration.ts';

export async function summarizeMxIntegration(env, request = fetch) {
  if (env.MINTEA_MX_INTEGRATION_CHECK !== '1' || env.NODE_TLS_REJECT_UNAUTHORIZED === '0') {
    throw new Error('Explicit opt-in and TLS verification are required for the MX Integration check.');
  }
  const { MINTEA_MX_INTEGRATION_CLIENT_ID: clientId, MINTEA_MX_INTEGRATION_API_KEY: apiKey,
    MINTEA_MX_INSTITUTION_NAME: name, MINTEA_MX_INSTITUTION_GUID: expectedGuid,
    MINTEA_MX_FIXTURE_USER_GUID: userGuid, MINTEA_MX_FIXTURE_MEMBER_GUID: memberGuid,
    MINTEA_MX_FIXTURE_INSTITUTION_CODE: institutionCode, MINTEA_MX_FIXTURE_ACCOUNT_GUID: accountGuid,
    MINTEA_MX_TRANSACTIONS_FIRST_DATE: firstDate, MINTEA_MX_TRANSACTIONS_THROUGH_DATE: throughDate } = env;
  if (typeof clientId !== 'string' || clientId.includes(':') || !/^[\x21-\x7e]{1,1024}$/.test(clientId) ||
      typeof apiKey !== 'string' || !/^[\x21-\x7e]{1,4096}$/.test(apiKey)) {
    throw new Error('Check the private MX Integration credential settings.');
  }
  const fixture = env.MINTEA_MX_INTEGRATION_FIXTURE_CHECK === '1';
  const transactions = env.MINTEA_MX_INTEGRATION_TRANSACTIONS_CHECK === '1';
  if (fixture && transactions) throw new Error('Choose one MX Integration check mode.');
  const activity = { userGuid, memberGuid, institutionCode, expectedGuid, accountGuid, firstDate, throughDate };
  const authorization = 'Basic ' + Buffer.from(`${clientId}:${apiKey}`, 'utf8').toString('base64');
  function transport(url, init) {
    const allowed = transactions ? isMxIntegrationTransactionsUrl(url, activity)
      : fixture ? isMxIntegrationFixtureUrl(url, userGuid, memberGuid) : isMxIntegrationInstitutionUrl(url);
    if (!allowed || init.method !== 'GET' || !init.signal || init.signal.aborted) {
      throw new Error('Unexpected MX Integration route.');
    }
    return request(url.href, {
      method: 'GET', signal: init.signal, redirect: 'error', cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer',
      headers: { Accept: 'application/json', 'Accept-Version': mxPlatformVersion, Authorization: authorization },
    });
  }
  if (transactions) return readMxIntegrationTransactions({ ...activity, transport });
  return fixture ? readMxIntegrationFixture({ userGuid, memberGuid, institutionCode, expectedGuid, transport })
    : readMxIntegrationCoverage({ name, expectedGuid, transport });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length !== 2) throw new Error('The MX Integration check only accepts environment settings.');
    const summary = await summarizeMxIntegration(process.env);
    console.log(JSON.stringify(summary));
  } catch (error) {
    console.error(error instanceof MxIntegrationReadError ? error.message
      : 'Could not run the MX Integration check. Check explicit opt-in, TLS verification and private environment settings.');
    process.exitCode = 1;
  }
}
