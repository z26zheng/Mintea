import { parseSimplefinAccess, type SimplefinAccess, SimplefinBridgeError } from '../_shared/simplefinBridge.ts';

export type Scope = { ownerId: string; householdId: string };
const encoder = new TextEncoder();
const encode = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const decode = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

// This key lives only in the Edge secret store. A disabled deployment can
// still check connection status and forget a link without opening its envelope.
export async function connectionKey(secret: string | undefined): Promise<CryptoKey | null> {
  if (!secret || !/^[A-Za-z0-9+/]{43}=$/.test(secret)) return null;
  const raw = decode(secret);
  if (encode(raw) !== secret || raw.byteLength !== 32) return null;
  try {
    return await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
  } finally {
    raw.fill(0);
  }
}

function binding(scope: Scope, connection: string) {
  return encoder.encode(JSON.stringify(['mintea:simplefin:v1', scope.ownerId, scope.householdId, connection]));
}

export async function seal(key: CryptoKey, scope: Scope, connection: string, access: SimplefinAccess): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plaintext = encoder.encode(JSON.stringify(parseSimplefinAccess(access)));
  try {
    const ciphertext = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: binding(scope, connection) }, key, plaintext,
    );
    return ['v1', encode(iv), encode(new Uint8Array(ciphertext))].join(':');
  } finally {
    plaintext.fill(0);
  }
}

export async function open(key: CryptoKey, scope: Scope, connection: string, envelope: string): Promise<SimplefinAccess> {
  try {
    if (envelope.length > 4096 || !/^v1:[A-Za-z0-9+/]{16}:[A-Za-z0-9+/]+={0,2}$/.test(envelope)) throw new Error();
    const [, nonce, payload] = envelope.split(':');
    const iv = decode(nonce);
    const ciphertext = decode(payload);
    if (encode(ciphertext) !== payload) throw new Error();
    const plaintext = new Uint8Array(await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv, additionalData: binding(scope, connection) }, key, ciphertext,
    ));
    try {
      return parseSimplefinAccess(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(plaintext)));
    } finally {
      plaintext.fill(0);
    }
  } catch {
    throw new SimplefinBridgeError('invalid_access');
  }
}
