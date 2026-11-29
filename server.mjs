// Local and self-hosted CartBatch: a Node HTTP server with SQLite storage. Netlify uses netlify/functions instead.
import { createServer } from 'node:http';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { createApp, loadConfig, seedDemo } from './app.mjs';
import { openStore } from './store-sqlite.mjs';

const root = dirname(fileURLToPath(import.meta.url));
const demo = process.argv.includes('--demo');
const host = process.env.CARTBATCH_HOST || '127.0.0.1';
const config = loadConfig(process.env, { demo, listen: { host } });
const { port, publicUrl, production, retentionDays } = config;
const trustProxy = ['1', 'true', 'yes'].includes(String(process.env.CARTBATCH_TRUST_PROXY).toLowerCase());
const accessLog = production || process.env.CARTBATCH_ACCESS_LOG === '1';

const dataPath = resolve(process.env.CARTBATCH_DATA || join(root, 'data'), demo ? 'demo.sqlite' : 'cartbatch.sqlite');
mkdirSync(dirname(dataPath), { recursive: true });
const store = openStore(dataPath);
if (demo) await seedDemo(store, config.minutes);
const app = createApp(config, store);

// Behind a TLS proxy every request comes from the proxy; it appends the real peer to X-Forwarded-For.
function clientAddress(req) {
  const forwarded = trustProxy && String(req.headers['x-forwarded-for'] ?? '').split(',').at(-1).trim();
  return forwarded || req.socket.remoteAddress;
}

const contentTypes = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.png': 'image/png', '.webp': 'image/webp', '.ttf': 'font/ttf', '.svg': 'image/svg+xml' };
const fileCache = new Map();

function staticFile(res, pathname) {
  const file = pathname === '/' ? 'index.html' : /^\/(?:terms|privacy)\/?$/.test(pathname) ? `${pathname.replace(/\//g, '')}.html` : /^\/(?:signin|campus|universities|profile)(?:\/[-a-z0-9]+)?\/?$/i.test(pathname) ? 'app.html' :
    /^\/(?:assets\/)?[a-z][a-z0-9.-]*\.(?:css|js|webp|png|ttf|svg)$/.test(pathname) ? pathname.slice(1) : '';
  let data = file && fileCache.get(file);
  if (file && !data) {
    try { data = readFileSync(join(root, 'public', file)); } catch { data = null; }
    if (data && production) fileCache.set(file, data);
  }
  if (!data) return false;
  // Fonts and images never change in place; pages, styles and scripts revalidate so deploys take effect.
  const cache = production && file.startsWith('assets/') ? 'public, max-age=86400' : 'no-cache';
  res.writeHead(200, { 'Content-Type': contentTypes[extname(file)], 'Content-Length': data.length, 'Cache-Control': cache });
  res.end(data);
  return true;
}

async function handle(req, res) {
  let url;
  try { url = new URL(req.url, `http://${req.headers.host || 'invalid'}`); } catch { url = null; }
  if (!url || req.headers.host !== url.host) {
    res.writeHead(400, { 'Content-Type': 'text/plain' });
    return res.end('Bad request');
  }
  const isApi = url.pathname.startsWith('/api/') || url.pathname === '/healthz';
  if (!isApi) {
    // Pages share the API's hostname check.
    const hostOk = config.localOnly ? ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) : url.host === publicUrl.host;
    if (hostOk && req.method === 'GET' && staticFile(res, url.pathname)) return;
    res.writeHead(hostOk ? (req.method === 'GET' ? 404 : 405) : 403, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify({ error: hostOk ? 'This page couldn’t be found.' : 'This hostname isn’t configured.' }));
  }
  const request = new Request(url, {
    method: req.method,
    headers: Object.entries(req.headers).flatMap(([name, value]) => [value].flat().map(entry => [name, entry])),
    body: ['GET', 'HEAD'].includes(req.method) ? undefined : Readable.toWeb(req),
    duplex: 'half',
  });
  const response = await app.handle(request, { ip: clientAddress(req) });
  if (!req.complete) res.setHeader('Connection', 'close');
  res.writeHead(response.status, Object.fromEntries(response.headers));
  if (response.body && req.method !== 'HEAD') for await (const chunk of response.body) res.write(chunk);
  res.end();
}

let shuttingDown = false;
const server = createServer({ headersTimeout: 15_000, requestTimeout: 60_000, keepAliveTimeout: 5_000 }, (req, res) => {
  const started = performance.now();
  if (accessLog && req.url !== '/healthz') res.on('finish', () => console.log(JSON.stringify({
    at: new Date().toISOString(), method: req.method, path: req.url.split('?')[0], status: res.statusCode,
    ms: Math.round(performance.now() - started),
  })));
  for (const [name, value] of Object.entries(app.headers)) res.setHeader(name, value);
  if (shuttingDown) {
    res.setHeader('Connection', 'close');
    if (req.url === '/healthz') { res.writeHead(503); return res.end(); }
  }
  handle(req, res).catch(error => {
    console.error(error);
    if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(res.headersSent ? undefined : JSON.stringify({ error: 'Something went wrong. Try again.' }));
  });
});

function housekeeping() {
  try {
    const now = Date.now();
    const removed = store.purge(now, retentionDays ? now - retentionDays * 86_400_000 : 0);
    if (removed.batches) console.log(`Removed ${removed.batches} batch(es) inactive for over ${retentionDays} days.`);
  } catch (error) {
    console.error('Housekeeping failed:', error);
  }
}
housekeeping();
const housekeepingTimer = setInterval(housekeeping, 3_600_000);
housekeepingTimer.unref();

server.listen(port, host, () => console.log(`CartBatch ${demo ? 'demo ' : ''}is ready at ${config.origin}`));

function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`Received ${signal}. Finishing open requests…`);
  clearInterval(housekeepingTimer);
  setTimeout(() => { console.error('Shutdown timed out; exiting.'); process.exit(1); }, 10_000).unref();
  server.close(() => { store.close(); process.exit(0); });
  server.closeIdleConnections();
}
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => shutdown(signal));
