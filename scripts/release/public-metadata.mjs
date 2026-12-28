export async function metadata(response) {
  // Read only small JSON replies. Cancel on oversized, broken or unexpected
  // bodies. Nothing returned by a remote server is printed verbatim.
  if (response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') return;
  const chunks = [];
  let size = 0;
  for await (const bytes of response.body) {
    size += bytes.length;
    if (size > 32 * 1024) return;
    chunks.push(bytes);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
