type Storage = {
  getItem(key: string): string | null | Promise<string | null>;
  setItem(key: string, value: string): void | Promise<void>;
  removeItem(key: string): void | Promise<void>;
};

type Marker = { scope: string; requestId: string; expiresAt: number };
const KEY = 'mintea.manual-recording-check-v1';
const LIFETIME_MS = 24 * 60 * 60 * 1000;
const MAX_MARKERS = 8;
const validRequest = /^[A-Za-z0-9-]{16,96}$/;

function liveMarkers(raw: string | null, now: number): Marker[] {
  if (!raw || raw.length > 4096) return [];
  try {
    const list: unknown = JSON.parse(raw);
    if (!Array.isArray(list)) return [];
    return list.flatMap((marker) => {
      if (!marker || typeof marker.scope !== 'string' || marker.scope.length > 120 ||
          typeof marker.requestId !== 'string' || !validRequest.test(marker.requestId) ||
          !Number.isSafeInteger(marker.expiresAt) || marker.expiresAt <= now || marker.expiresAt > now + LIFETIME_MS) return [];
      const { scope, requestId, expiresAt } = marker as Marker;
      return [{ scope, requestId, expiresAt }];
    }).slice(0, MAX_MARKERS);
  } catch {
    return [];
  }
}

/** Keeps only short-lived lookup keys. All mutations are serialized per tab or device. */
export function createManualRecordingStore(storage: Storage, now = Date.now) {
  let queued = Promise.resolve();

  function update(change: (markers: Marker[], at: number) => Marker[]) {
    const operation = queued.then(async () => {
      const raw = await storage.getItem(KEY);
      const at = now();
      const markers = change(liveMarkers(raw, at), at);
      if (markers.length) {
        const value = JSON.stringify(markers);
        if (raw !== value) await storage.setItem(KEY, value);
      } else if (raw !== null) {
        await storage.removeItem(KEY);
      }
      return markers;
    });
    queued = operation.then(() => {}, () => {});
    return operation;
  }

  return {
    async remember(scope: string, requestId: string) {
      if (!scope || scope.length > 120 || !validRequest.test(requestId)) return;
      await update((markers, at) => markers.some((marker) => marker.scope === scope && marker.requestId === requestId)
        ? markers : [{ scope, requestId, expiresAt: at + LIFETIME_MS }, ...markers].slice(0, MAX_MARKERS));
    },
    async latest(scope: string) {
      return (await update((markers) => markers)).find((marker) => marker.scope === scope) ?? null;
    },
    async forget(scope: string, requestId: string) {
      await update((markers) => markers.filter((marker) => marker.scope !== scope || marker.requestId !== requestId));
    },
    async forgetReviewed(reviewed: Marker, isCurrent: () => boolean) {
      await update((markers) => isCurrent() ? markers.filter((marker) =>
        marker.scope !== reviewed.scope || marker.requestId !== reviewed.requestId || marker.expiresAt !== reviewed.expiresAt) : markers);
    },
  };
}
