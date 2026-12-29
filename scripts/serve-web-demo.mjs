import { once } from 'node:events';
import { constants, readFileSync, realpathSync } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import vercel from '../vercel.json' with { type: 'json' };
import { authActionFile, authActionHtml } from './auth-email-action.mjs';
import { emailWithdrawalPageFile } from '../supabase/functions/_shared/withdrawalPaths.mjs';
import { optionalEmailWithdrawalHtml } from './optional-email-withdrawal-page.mjs';
import { checkDemoWebFiles } from './check-client-export.mjs';

const host = '127.0.0.1';
const demoMarker = '<meta name="mintea-build-mode" content="demo" />';
const rewrites = vercel.rewrites.map(({ source, destination }) => ({
  match: new RegExp(`^(?:${source})$`), destination,
}));
const contentTypes = {
  '.css': 'text/css; charset=utf-8',
  '.glb': 'model/gltf-binary',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json',
  '.mjs': 'text/javascript; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

function requestPath(target) {
  let path;
  try {
    path = decodeURIComponent(target.split('?', 1)[0]);
  } catch {
    return null;
  }
  if (!path.startsWith('/') || path.includes('//') || /[\\?#\x00-\x1f\x7f]/.test(path)) return null;
  if (path.split('/').some((part, index) => part.startsWith('.') && !(index === 1 && part === '.well-known'))) {
    return null;
  }
  return path;
}

async function serveFile(directory, path, request, response) {
  const filename = join(directory, path.slice(1));
  try {
    // Reject symbolic links added after the startup check as well.
    if (await realpath(filename) !== filename) return response.writeHead(404).end();
    const file = await open(filename, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = await file.stat();
      if (!info.isFile()) return response.writeHead(404).end();
      const body = request.method === 'HEAD' ? undefined : await file.readFile();
      response.writeHead(200, {
        'Content-Type': contentTypes[extname(filename).toLowerCase()] ?? 'application/octet-stream',
        'Content-Length': body?.length ?? info.size,
      }).end(body);
    } finally {
      await file.close();
    }
  } catch (error) {
    if (response.headersSent) return response.destroy();
    const missing = ['ENOENT', 'ENOTDIR', 'ELOOP'].includes(error.code);
    response.writeHead(missing ? 404 : 500).end();
  }
}

export async function serveWebDemo(directory) {
  const root = realpathSync(directory);
  checkDemoWebFiles(root);
  for (const { destination } of rewrites) {
    const file = destination.slice(1);
    const html = readFileSync(join(root, file), 'utf8');
    if (file === authActionFile) {
      if (html !== authActionHtml({ preview: true })) throw new Error('The demo must serve an inert confirmation page.');
    } else if (file === emailWithdrawalPageFile) {
      if (html !== optionalEmailWithdrawalHtml()) throw new Error('The demo must serve an inert email withdrawal page.');
    } else if (!html.includes(demoMarker)) {
      throw new Error('Use an extracted web-dist demo or run sh scripts/build-web-demo.sh first.');
    }
  }

  const server = createServer((request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    if (request.headers.host !== `${host}:${server.address().port}`) return response.writeHead(421).end();
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return response.writeHead(405, { Allow: 'GET, HEAD' }).end();
    }
    const path = requestPath(request.url);
    if (path === null) return response.writeHead(400).end();
    const destination = rewrites.find(({ match }) => match.test(path))?.destination ?? path;
    void serveFile(root, destination, request, response);
  });
  server.listen(0, host);
  await once(server, 'listening');
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [, , directory = fileURLToPath(new URL('../apps/mintea/dist', import.meta.url)), ...extra] = process.argv;
    if (extra.length) throw new Error('Usage: node scripts/serve-web-demo.mjs [demo-directory]');
    const server = await serveWebDemo(directory);
    console.log(`Mintea web demo at http://${host}:${server.address().port}`);
  } catch (error) {
    console.error(error.code === 'ENOENT' ? 'Select the demo directory containing index.html, _expo and static.' : error.message);
    process.exitCode = 1;
  }
}
