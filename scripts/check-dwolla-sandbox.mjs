import { pathToFileURL } from 'node:url';
import { createDwollaSandboxAccess } from '../supabase/functions/savings-transfer-worker/dwollaAccess.mjs';

export async function checkDwollaSandbox(env, request = fetch) {
  const { MINTEA_DWOLLA_SANDBOX_KEY: key, MINTEA_DWOLLA_SANDBOX_SECRET: secret,
    MINTEA_DWOLLA_SANDBOX_ACCOUNT_ID: expectedAccountId } = env;
  if (env.MINTEA_DWOLLA_SANDBOX_CHECK !== '1' || env.NODE_TLS_REJECT_UNAUTHORIZED === '0') {
    return { error: 'invalid_configuration' };
  }
  return await createDwollaSandboxAccess({ key, secret, request }).verifyAccess(expectedAccountId);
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
