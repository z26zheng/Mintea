const EXPO_PUSH = 'https://exp.host/--/api/v2/push';
const TICKET = /^[A-Za-z0-9_-]{1,128}$/;
export const NATIVE_PUSH_CHANNEL = 'mintea-alerts';

export type PushHandoff =
  | { outcome: 'ticketed'; ticketId: string }
  | { outcome: 'retry' | 'unregistered' | 'suppressed' | 'unknown'; ticketId: null };

export type PushReceipt = 'delivered' | 'pending' | 'unregistered' | 'suppressed';

type ExpoResult = { status?: unknown; id?: unknown; details?: { error?: unknown } };

export function nativePushMessage(token: string, deliveryId: string) {
  return {
    to: token,
    title: 'Mintea',
    body: 'Open Mintea to check your alerts.',
    channelId: NATIVE_PUSH_CHANNEL,
    priority: 'normal',
    ttl: 300,
    data: { deliveryId },
  };
}

function providerPost(path: string, accessToken: string, body: unknown, request: typeof fetch) {
  return request(`${EXPO_PUSH}/${path}`, {
    method: 'POST',
    redirect: 'error',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(5_000),
  });
}

export async function handoffNativePush(
  accessToken: string, token: string, deliveryId: string, request = fetch,
): Promise<PushHandoff> {
  try {
    const response = await providerPost('send', accessToken, nativePushMessage(token, deliveryId), request);
    if (response.status === 429) return { outcome: 'retry', ticketId: null };
    if (!response.ok) return { outcome: 'unknown', ticketId: null };
    const { data } = await response.json() as { data?: ExpoResult };
    if (data?.status === 'ok' && typeof data.id === 'string' && TICKET.test(data.id)) {
      return { outcome: 'ticketed', ticketId: data.id };
    }
    if (data?.status !== 'error') return { outcome: 'unknown', ticketId: null };
    if (data.details?.error === 'DeviceNotRegistered') return { outcome: 'unregistered', ticketId: null };
    if (data.details?.error === 'MessageRateExceeded') return { outcome: 'retry', ticketId: null };
    return { outcome: 'suppressed', ticketId: null };
  } catch {
    // The request may have made it to Expo. Repeating it could deliver twice.
    return { outcome: 'unknown', ticketId: null };
  }
}

export async function readNativePushReceipts(
  accessToken: string, ticketIds: string[], request = fetch,
): Promise<Map<string, PushReceipt>> {
  const result = new Map<string, PushReceipt>();
  if (!ticketIds.length) return result;
  try {
    const response = await providerPost('getReceipts', accessToken, { ids: ticketIds }, request);
    if (!response.ok) return result;
    const { data } = await response.json() as { data?: Record<string, ExpoResult> };
    for (const ticketId of ticketIds) {
      const receipt = data && Object.hasOwn(data, ticketId) ? data[ticketId] : undefined;
      const status = receipt?.status === 'ok' ? 'delivered'
        : receipt?.status !== 'error' ? 'pending'
        : receipt.details?.error === 'DeviceNotRegistered' ? 'unregistered' : 'suppressed';
      result.set(ticketId, status);
    }
  } catch {
    // Receipt checks are safe to repeat and do not create another notification.
  }
  return result;
}
