import { Buffer } from 'node:buffer';
import { createTellerSandboxEnrollment } from './teller-enrollment.ts';

type Configuration = Omit<Parameters<typeof createTellerSandboxEnrollment>[0], 'transportForToken'>;

/**
 * Server-only, opt-in Sandbox account check. Construct only with the signing
 * key for the operator's own application and a durable, private store.
 * The factory does not start Connect, save tokens, or enable transaction reads.
 */
export function createTellerSandboxAccountCheck(configuration: Configuration) {
  return createTellerSandboxEnrollment({
    signingKey: configuration.signingKey,
    store: configuration.store,
    transportForToken: (token) => async (url, init) => {
      // Only a verified Sandbox callback can reach this point. Development and
      // production share this hostname, but require client certificates.
      const target = url.href;
      if (!/^https:\/\/api\.teller\.io\/accounts\/[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(target) ||
          init.method !== 'GET' || !init.signal || init.signal.aborted ||
          !/^[\x21-\x39\x3B-\x7E]+$/.test(token)) {
        throw new Error('Could not check this Teller Sandbox account.');
      }
      const authorization = 'Basic ' + Buffer.from(token + ':', 'ascii').toString('base64');
      return fetch(target, {
        method: 'GET',
        signal: init.signal,
        redirect: 'error',
        credentials: 'omit',
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
        headers: { Accept: 'application/json', Authorization: authorization },
      });
    },
  });
}
