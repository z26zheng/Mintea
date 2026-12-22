/** Offset by the rows returned, even when the server applies a smaller page cap. */
export async function readAccountPages<Row>(
  load: (offset: number, limit: number) => Promise<{ rows: Row[]; count: number | null }>,
  idOf: (row: Row) => string,
): Promise<Row[]> {
  const records: Row[] = [];
  const seen = new Set<string>();
  let expected: number | null = null;

  for (;;) {
    const page = await load(records.length, 1_000);
    if (page.count === null || !Number.isSafeInteger(page.count) || page.count < 0) {
      throw new Error('Could not verify the complete account records. Try again.');
    }
    expected ??= page.count;
    if (page.count !== expected || records.length + page.rows.length > expected) {
      throw new Error('Account records changed while loading. Try again.');
    }

    for (const row of page.rows) {
      const id = idOf(row);
      if (seen.has(id)) throw new Error('Account records changed while loading. Try again.');
      seen.add(id);
      records.push(row);
    }
    if (records.length === expected) return records;
    if (!page.rows.length) throw new Error('Account records changed while loading. Try again.');
  }
}
