import { chunkKey, joinChunks, splitIntoChunks } from '@mintea/core';

export type PlanStorage = {
  read: (key: string) => Promise<string | null>;
  write: (key: string, value: string) => Promise<void>;
  remove: (key: string) => Promise<void>;
};

const MAX_CHUNKS = 8;
const BANKS = ['a', 'b'] as const;
type Bank = (typeof BANKS)[number];

function manifest(value: string | null): { bank: Bank; count: number } | null {
  if (!value?.startsWith('chunks:')) return null;
  const match = /^chunks:([ab]):([1-9]\d*)$/.exec(value);
  const count = Number(match?.[2]);
  if (!match || !Number.isSafeInteger(count) || count > MAX_CHUNKS) throw new Error('Saved plans could not be read.');
  return { bank: match[1] as Bank, count };
}

export async function readDevicePlanningValue(storage: PlanStorage, key: string) {
  const raw = await storage.read(key);
  const active = manifest(raw);
  if (!active) return raw;
  const chunks = await Promise.all(Array.from({ length: active.count }, (_, index) => storage.read(chunkKey(`${key}.${active.bank}`, index))));
  const value = joinChunks(chunks);
  if (value === null) throw new Error('Saved plans could not be read.');
  return value;
}

/** Write into the inactive bank, then switch the manifest once the full value is durable. */
export async function writeDevicePlanningValue(storage: PlanStorage, key: string, value: string) {
  const active = manifest(await storage.read(key));
  const chunks = splitIntoChunks(value);
  if (chunks.length > MAX_CHUNKS) throw new Error('These plans exceed the supported device storage size.');
  const next = chunks.length === 1 ? null : active?.bank === 'a' ? 'b' : 'a';
  if (!next) {
    await storage.write(key, value);
  } else {
    for (const [index, chunk] of chunks.entries()) {
      await storage.write(chunkKey(`${key}.${next}`, index), chunk);
    }
    await storage.write(key, `chunks:${next}:${chunks.length}`);
  }
  // The new value is already committed. A cleanup failure must not report a failed save.
  if (active || next) await Promise.allSettled(BANKS.flatMap((bank) => {
    const kept = bank === next ? chunks.length : 0;
    return Array.from({ length: MAX_CHUNKS - kept }, (_, index) => storage.remove(chunkKey(`${key}.${bank}`, kept + index)));
  }));
}

export async function removeDevicePlanningValue(storage: PlanStorage, key: string) {
  await storage.remove(key);
  // Sweep both banks to remove chunks left by an interrupted write as well.
  const removed = await Promise.allSettled(BANKS.flatMap((bank) =>
    Array.from({ length: MAX_CHUNKS }, (_, index) => storage.remove(chunkKey(`${key}.${bank}`, index)))));
  const failure = removed.find((result) => result.status === 'rejected');
  if (failure) throw failure.reason;
}
