import { pathToFileURL } from 'node:url';
import { isMxIntegrationInstitutionUrl, mxPlatformVersion, MxIntegrationReadError, readMxIntegrationCoverage } from './bank-feed/mx-integration.ts';

export async function summarizeMxIntegration(env, request = fetch) {
  if (env.MINTEA_MX_INTEGRATION_CHECK !== '1' || env.NODE_TLS_REJECT_UNAUTHORIZED === '0') {
    throw new Error('Explicit opt-in and TLS verification are required for the MX Integration check.');
  }
  const { MINTEA_MX_INTEGRATION_CLIENT_ID: clientId, MINTEA_MX_INTEGRATION_API_KEY: apiKey,
    MINTEA_MX_INSTITUTION_NAME: name, MINTEA_MX_INSTITUTION_GUID: expectedGuid } = env;
  if (typeof clientId !== 'string' || clientId.includes(':') || !/^[\x21-\x7e]{1,1024}$/.test(clientId) ||
      typeof apiKey !== 'string' || !/^[\x21-\x7e]{1,4096}$/.test(apiKey)) {
    throw new Error('Check the private MX Integration credential settings.');
  }
  const authorization = 'Basic ' + Buffer.from(`${clientId}:${apiKey}`, 'utf8').toString('base64');
  return readMxIntegrationCoverage({ name, expectedGuid, transport(url, init) {
    if (!isMxIntegrationInstitutionUrl(url) || init.method !== 'GET' || !init.signal || init.signal.aborted) {
      throw new Error('Unexpected MX Integration catalog route.');
    }
    return request(url.href, {
      method: 'GET', signal: init.signal, redirect: 'error', cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer',
      headers: { Accept: 'application/json', 'Accept-Version': mxPlatformVersion, Authorization: authorization },
    });
  } });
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
