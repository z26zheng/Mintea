export const EXPORT_ROW_LIMIT = 50_000;
export const EXPORT_PAGE_SIZE = 1_000;

export function ensurePageReadActive(signal?: { readonly aborted: boolean }) {
  if (signal?.aborted) throw Object.assign(new Error('Read canceled.'), { name: 'AbortError' });
}

export async function readExportPages<Row extends { id: string }>(
  load: (afterId: string | undefined, size: number) => Promise<Row[]>,
  onProgress?: (loaded: number) => void,
  options: { limit?: number; pageSize?: number; signal?: { readonly aborted: boolean } } = {},
): Promise<Row[]> {
  const pageSize = options.pageSize ?? EXPORT_PAGE_SIZE;
  const limit = options.limit ?? EXPORT_ROW_LIMIT;
  const rows: Row[] = [];
  let cursor: string | undefined;

  for (;;) {
    ensurePageReadActive(options.signal);
    let page: Row[];
    try {
      page = await load(cursor, pageSize);
    } catch (error) {
      ensurePageReadActive(options.signal);
      throw error;
    }
    ensurePageReadActive(options.signal);
    if (page.length === 0) return rows;
    for (const row of page) {
      if (cursor !== undefined && row.id <= cursor) throw new Error('Could not read a complete export. Try again.');
      cursor = row.id;
      rows.push(row);
    }
    if (rows.length > limit) {
      throw new Error(`More than ${limit.toLocaleString()} records match. Choose a shorter date range or a single account.`);
    }
    onProgress?.(rows.length);
  }
}
