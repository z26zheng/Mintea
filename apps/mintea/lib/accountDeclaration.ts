import type { MinteaClient } from '@mintea/core';
import { withQueryDeadline, withRequestDeadline } from './requestDeadline';

type Declaration = 'US' | 'CA-excluding-QC' | 'withdrawn' | 'none';
type Reader = { client: MinteaClient; isCurrentSession: () => boolean };
const unavailable = 'Couldn’t check the signup declaration. Please try again.';
const uncertain = 'We couldn’t confirm the withdrawal. Check the saved declaration before trying again.';

export async function readSignupDeclaration({ client, isCurrentSession }: Reader, signal: AbortSignal): Promise<Declaration> {
  return withQueryDeadline(signal, async current => {
    if (!isCurrentSession()) throw new Error(unavailable);
    const { data, error } = await client.rpc('read_mintea_declaration').abortSignal(current);
    if (!isCurrentSession() || error || (data !== 'US' && data !== 'CA-excluding-QC' && data !== 'withdrawn' && data !== 'none')) {
      throw new Error(unavailable);
    }
    return data;
  }, unavailable);
}

// A timed-out save may have committed. Read the signed-in reader's saved
// choice before treating any response, including an empty 204, as success.
export async function withdrawSignupDeclaration(reader: Reader) {
  if (!reader.isCurrentSession()) throw new Error(uncertain);
  try {
    await withRequestDeadline(async signal => {
      const { error } = await reader.client.rpc('withdraw_mintea_declaration').abortSignal(signal);
      if (error) throw new Error(uncertain);
    }, uncertain);
  } catch {
    // Reconcile once, without sending a second write.
  }
  if (!reader.isCurrentSession() ||
      await readSignupDeclaration(reader, new AbortController().signal) !== 'withdrawn') throw new Error(uncertain);
}
