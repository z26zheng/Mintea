/** Page a scoped PostgREST read by immutable UUID, including short gateway pages. */
export async function readDatabasePages<Row extends { id: string }>(
  load: (cursor: string | null, size: number) => Promise<Row[]>,
): Promise<Row[]> {
  const rows: Row[] = [];
  let cursor: string | null = null;
  for (;;) {
    const page = await load(cursor, 500);
    if (!page.length) return rows;
    for (const row of page) {
      if (cursor !== null && row.id <= cursor) throw new Error('Database pages are out of order.');
      rows.push(row);
      cursor = row.id;
    }
  }
}
