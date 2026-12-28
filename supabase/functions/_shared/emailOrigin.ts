const canonicalMinteaOrigin = 'https://mintea-ai.app';
export const legacyMinteaOrigin = 'https://mintea-seven.vercel.app';
export const emailPreferencesPath = '/notifications?pane=preferences';
export const emailWithdrawalPagePath = '/static/email/withdrawal';
export const emailWithdrawalPageFile = `${emailWithdrawalPagePath.slice(1)}.html`;
const reservedSuffixes = new Set(['example', 'home', 'internal', 'invalid', 'lan', 'local', 'localhost', 'onion', 'test']);

// Keep the default and origin format in sync with apps/mintea/lib/siteUrl.js.
// Validate the input before URL parsing could discard a port or path.
export function emailOrigin(value?: string): string {
  if (value === undefined || value === '') return canonicalMinteaOrigin;
  const invalid = 'Set MINTEA_APP_URL to an HTTPS DNS origin without a port, path, query or fragment.';
  if (value.length > 262 || /[^\x21-\x7e]/.test(value)) throw new Error(invalid);
  const host = /^https:\/\/([a-z0-9.-]+)\/?$/i.exec(value)?.[1]?.toLowerCase();
  if (!host || host.length > 253) throw new Error(invalid);
  const labels = host.split('.');
  const suffix = labels.at(-1) ?? '';
  if (labels.length < 2 || !/^(?:[a-z]{2,63}|xn--[a-z0-9-]{2,59})$/.test(suffix) || reservedSuffixes.has(suffix) ||
      labels.some((label) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) throw new Error(invalid);
  const origin = `https://${host}`;
  let normalized: string | undefined;
  try {
    normalized = new URL(origin).origin;
  } catch {
    // The parser can reject an invalid internationalized hostname.
  }
  if (normalized !== origin) throw new Error(invalid);
  return origin;
}
