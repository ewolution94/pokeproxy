// Production server: serves the built page from ../dist, the API (api.mjs: the catalogue's
// search and the link reader) and the Census forwarder, and puts Dashboard's defaults into the page
// (Folio's config-server; the manifest is public/ewo.config.json). No dependencies and no state of
// its own: the catalogue is read from TCGSL into memory, and every sheet lives on its device.
//
//   PORT=8080 HOST=0.0.0.0 node server/server.mjs
//
// The environment variables are in the README.

import http from 'node:http';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, readFileSync } from 'node:fs';
import { stat, readFile } from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { createApi } from './api.mjs';
import { createCatalog } from './catalog.mjs';
import { createCensus } from './census.mjs';
import { createFeedback } from './feedback.mjs';
import { createLocalized } from './localized.mjs';
import { createConfig } from '../vendor/ewo/elements/config-server.js';

const portFlag = process.argv.indexOf('--port');
const PORT = Number(portFlag > -1 ? process.argv[portFlag + 1] : (process.env.PORT ?? 8080));
const HOST = process.env.HOST ?? '0.0.0.0';
const DIST = path.resolve(fileURLToPath(new URL('../dist', import.meta.url)));

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};
const COMPRESSIBLE = new Set(['.html', '.js', '.mjs', '.css', '.json', '.webmanifest', '.svg', '.txt']);

// The build writes the pre-paint script (public/boot.js) into the page; the policy allows it by its hash.
const built = path.join(DIST, 'index.html');
const inline = [...(existsSync(built) ? readFileSync(built, 'utf8') : '').matchAll(/<script>([\s\S]*?)<\/script>/g)].map(
  ([, code]) => `'sha256-${createHash('sha256').update(code).digest('base64')}'`,
);

// The card pictures come from TCGSL, the ones in other languages from TCGdex.
const PICTURES = `${new URL(process.env.POKEPROXY_TCGSL_IMAGES ?? 'https://tcgsl.ewolution.cloud').origin} https://assets.tcgdex.net`;

const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  // https only from the first secure visit on (browsers ignore it over plain http, where the page
  // moves itself over: main.ts).
  'strict-transport-security': 'max-age=31536000',
  'referrer-policy': 'no-referrer',
  'cross-origin-opener-policy': 'same-origin',
  'permissions-policy': 'camera=(), microphone=(), geolocation=(), interest-cohort=()',
  'content-security-policy': [
    "default-src 'self'",
    `script-src 'self' ${inline.join(' ')}`,
    // Svelte writes style="" attributes for each card's place on the sheet, and the print size
    // goes into a <style> of its own; the shared elements use constructable stylesheets.
    "style-src 'self' 'unsafe-inline'",
    // Uploads and fetched links are blob: URLs on the device.
    `img-src 'self' data: blob: ${PICTURES}`,
    "font-src 'self'",
    // The page keeps the sheet's pictures for offline (src/lib/offline.svelte.ts).
    `connect-src 'self' ${PICTURES}`,
    "manifest-src 'self'",
    "worker-src 'self'",
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "form-action 'self'",
  ].join('; '),
};

const census = createCensus({ target: process.env.POKEPROXY_CENSUS ?? '', site: 'pokeproxy' });
// The feedback button's script and its reports, relayed to Dashboard (server/feedback.mjs).
const feedback = createFeedback({ target: process.env.DASHBOARD_URL ?? '', site: 'pokeproxy' });
const catalog = createCatalog({
  origin: process.env.POKEPROXY_TCGSL ?? 'https://tcgsl.ewolution.cloud',
  images: process.env.POKEPROXY_TCGSL_IMAGES ?? 'https://tcgsl.ewolution.cloud',
  refreshHours: Number(process.env.POKEPROXY_REFRESH) || 24,
});
if (process.env.POKEPROXY_REFRESH !== 'off') catalog.start();
const api = createApi({ catalog, localized: createLocalized({ catalog }) });
const compressed = new Map();

// Dashboard's values for this app (the language and theme a device that hasn't picked starts
// from), checked against the manifest. Until Dashboard answers, and whenever it's down, the
// built-in ones: the page as it ships. Never part of /healthz.
const config = createConfig({
  manifest: JSON.parse(await readFile(path.join(DIST, 'ewo.config.json'), 'utf8')),
  url: process.env.DASHBOARD_URL ?? '',
});
config.start();

// The page carries the values, so its bodies are kept for the current values only.
let pages = { etag: '', bodies: new Map() };
async function page(entry, encoding) {
  if (pages.etag !== config.etag()) pages = { etag: config.etag(), bodies: new Map() };
  const key = `${entry.mtime.getTime()}:${encoding ?? 'identity'}`;
  let body = pages.bodies.get(key);
  if (!body) {
    const raw = Buffer.from(config.inject(await readFile(entry.file, 'utf8')));
    body = encoding === 'br' ? zlib.brotliCompressSync(raw) : encoding === 'gzip' ? zlib.gzipSync(raw) : raw;
    pages.bodies.set(key, body);
  }
  return body;
}

async function resolveFile(pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  const file = path.join(DIST, path.normalize(decoded));
  if (file !== DIST && !file.startsWith(DIST + path.sep)) return null;
  try {
    const info = await stat(file);
    if (info.isFile()) return { file, size: info.size, mtime: info.mtime };
  } catch {}
  return null;
}

async function serveStatic(req, res) {
  const { pathname } = new URL(req.url, 'http://localhost');
  let entry = await resolveFile(pathname);
  // The page is one document: / serves it, and so does any path without a file extension (an
  // old bookmark, a typo). A missing file with an extension stays a 404, so an old /assets/
  // name after a deploy never gets the HTML.
  if (!entry && !path.extname(pathname)) entry = await resolveFile('/index.html');
  if (!entry) {
    res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found');
    return;
  }

  const ext = path.extname(entry.file);
  const headers = {
    'content-type': MIME[ext] ?? 'application/octet-stream',
    'cache-control': pathname.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
    'last-modified': entry.mtime.toUTCString(),
  };

  const accept = req.headers['accept-encoding'] ?? '';
  const encoding = /\bbr\b/.test(accept) ? 'br' : /\bgzip\b/.test(accept) ? 'gzip' : null;

  // The page carries Dashboard's values (#ewo-config, a data block the CSP allows).
  if (entry.file === path.join(DIST, 'index.html')) {
    const body = await page(entry, encoding);
    res.writeHead(200, { ...headers, 'content-length': body.length, vary: 'accept-encoding', ...(encoding && { 'content-encoding': encoding }) });
    res.end(req.method === 'HEAD' ? undefined : body);
    return;
  }

  if (encoding && COMPRESSIBLE.has(ext) && entry.size < 8 * 1024 * 1024) {
    const key = `${entry.file}:${entry.mtime.getTime()}:${encoding}`;
    let body = compressed.get(key);
    if (!body) {
      const raw = await readFile(entry.file);
      body = encoding === 'br' ? zlib.brotliCompressSync(raw) : zlib.gzipSync(raw);
      compressed.set(key, body);
    }
    res.writeHead(200, { ...headers, 'content-encoding': encoding, 'content-length': body.length, vary: 'accept-encoding' });
    res.end(req.method === 'HEAD' ? undefined : body);
    return;
  }

  res.writeHead(200, { ...headers, 'content-length': entry.size });
  if (req.method === 'HEAD') return res.end();
  createReadStream(entry.file).pipe(res);
}

const server = http.createServer(async (req, res) => {
  if (req.url === '/healthz') return res.writeHead(200, { 'content-type': 'text/plain' }).end('ok');

  for (const [name, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(name, value);

  try {
    if (await census(req, res)) return;
    if (await feedback(req, res)) return;
    if (await api(req, res)) return;
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405).end();
      return;
    }
    await serveStatic(req, res);
  } catch (err) {
    console.error(err);
    if (!res.headersSent) res.writeHead(500).end('Internal error');
    else res.destroy();
  }
});

// Docker stops containers with SIGTERM, which Node ignores as PID 1 unless handled; without
// this, every Watchtower update waits out the 10 s grace period and then kills us.
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    catalog.stop();
    server.close(() => process.exit(0));
    server.closeAllConnections();
    setTimeout(() => process.exit(0), 2000).unref();
  });
}

server.listen(PORT, HOST, () => {
  console.log(`PokeProxy listening on http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`);
});
