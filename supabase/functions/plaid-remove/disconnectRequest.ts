import { HttpError } from '../_shared/http.ts';

export type Mode = 'keep' | 'remove';
type Body = { itemId?: unknown; mode?: unknown; expectedLastAccountId?: unknown };

const UUID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;

export function parseDisconnectRequest(body: Body | null) {
  const { itemId, mode, expectedLastAccountId } = body ?? {};
  if (typeof itemId !== 'string' || !UUID.test(itemId)) throw new HttpError(400, 'Choose a bank connection to disconnect.');
  if (mode === undefined) {
    throw new HttpError(409, 'Reopen Mintea or update the app to choose what to do with the accounts before disconnecting this bank.');
  }
  if (mode !== 'keep' && mode !== 'remove') throw new HttpError(400, 'Choose how to handle the disconnected accounts.');
  if (expectedLastAccountId !== undefined &&
    (typeof expectedLastAccountId !== 'string' || !UUID.test(expectedLastAccountId))) {
    throw new HttpError(400, 'Choose the reviewed last account.');
  }
  return { itemId, mode, expectedLastAccountId };
}
