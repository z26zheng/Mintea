// Serve the reader from Mintea itself. Only a requested PDF preview loads it.
// The versioned path keeps a cached worker and its matching reader together.
import { copyFile, cp, mkdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const app = new URL('../apps/mintea/', import.meta.url);
const metadata = createRequire(new URL('package.json', app)).resolve('pdfjs-dist/package.json');
const source = dirname(metadata);
const { version } = JSON.parse(await readFile(metadata, 'utf8'));
if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('Use a stable PDF.js release.');
const destination = fileURLToPath(new URL('public/static/pdfjs/' + version + '/', app));
await mkdir(destination, { recursive: true });
for (const entry of ['pdf', 'pdf.worker']) {
  await copyFile(join(source, 'legacy/build', entry + '.min.mjs'), join(destination, entry + '.js'));
}
for (const name of ['cmaps', 'standard_fonts', 'iccs', 'wasm', 'LICENSE']) {
  await cp(join(source, name), join(destination, name), { recursive: true });
}
