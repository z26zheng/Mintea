import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { hasDuplicateFinicityFields } from './finicity-json.mjs';

// Keep the same input boundary for catalog comparisons and private partner reviews.
export async function readPartnerJson(path, label) {
  try {
    const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size > 2 * 1024 * 1024) throw new Error();
      const buffer = Buffer.alloc(stat.size + 1);
      const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
      if (bytesRead !== stat.size) throw new Error();
      const text = new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, bytesRead));
      const data = JSON.parse(text);
      if (hasDuplicateFinicityFields(text)) throw new Error();
      return data;
    } finally {
      await file.close();
    }
  } catch {
    throw new Error(`Could not read ${label} as a local JSON file up to 2 MiB.`);
  }
}

export async function readPartnerCatalog(path, label) {
  const list = await readPartnerJson(path, label);
  if (typeof list?.provider === 'string' && /^simple-?fin(?:-?bridge)?$/.test(list.provider) &&
      list.delivery !== 'reviewed-import') {
    throw new Error('SimpleFIN Bridge requires reviewed-import delivery.');
  }
  return list;
}
