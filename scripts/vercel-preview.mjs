#!/usr/bin/env node
/**
 * Serves `.vercel/output` locally the way Vercel routes it (ADR-062): the
 * routes in config.json (headers, `continue`, `handle: filesystem`, `dest`,
 * `status`), static files, and the bundled function, called with the
 * rewritten `/api?__route=…` URL. Not a full Vercel emulation; enough to
 * check the deployment's routing, headers, and function before deploying.
 *
 *   node scripts/vercel-build.mjs && node scripts/vercel-preview.mjs [port]
 *
 * The function's environment comes from this process (FIREBASE_PROJECT_ID or
 * VITE_FIREBASE_PROJECT_ID, limits, ...). Plain HTTP on 127.0.0.1 only.
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { pathToFileURL, URL } from 'node:url';

const output = resolve('.vercel/output');
const port = Number(process.argv[2] ?? 3195);
const config = JSON.parse(readFileSync(join(output, 'config.json'), 'utf8'));
const staticDir = join(output, 'static');
const functionPath = join(output, 'functions/api.func/index.mjs');
const { default: handler } = await import(pathToFileURL(functionPath).href);

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.wasm': 'application/wasm',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
};

/** A file under static/ for this path, never outside it; `/` is index.html. */
function staticFile(pathname) {
  const relative = pathname === '/' ? 'index.html' : decodeURIComponent(pathname.slice(1));
  const file = normalize(join(staticDir, relative));
  if (!file.startsWith(staticDir + sep)) return null;
  return existsSync(file) && statSync(file).isFile() ? file : null;
}

function sendFile(response, file, status, headers) {
  response.writeHead(status, {
    ...headers,
    'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream',
  });
  response.end(readFileSync(file));
}

createServer((request, response) => {
  const url = new URL(request.url ?? '/', 'http://localhost');
  const headers = {};
  for (const route of config.routes) {
    if (route.handle === 'filesystem') {
      const file = staticFile(url.pathname);
      if (file) return sendFile(response, file, 200, headers);
      continue;
    }
    const match = new RegExp(route.src).exec(url.pathname);
    if (!match) continue;
    Object.assign(headers, route.headers ?? {});
    if (route.continue) continue;
    if (!route.dest) break;
    const dest = route.dest.replace(/\$(\d)/g, (_, index) => match[Number(index)] ?? '');
    if (dest.startsWith('/api')) {
      for (const [name, value] of Object.entries(headers)) response.setHeader(name, value);
      const destUrl = new URL(dest, 'http://localhost');
      for (const [name, value] of url.searchParams) destUrl.searchParams.append(name, value);
      request.url = `${destUrl.pathname}${destUrl.search}`;
      handler(request, response).catch((error) => {
        console.error(error);
        if (!response.headersSent) response.writeHead(500);
        response.end();
      });
      return;
    }
    const file = staticFile(dest);
    if (file) return sendFile(response, file, route.status ?? 200, headers);
    break;
  }
  response.writeHead(404, headers);
  response.end('Not found');
}).listen(port, '127.0.0.1', () => {
  console.log(`Vercel output preview on http://127.0.0.1:${port}`);
});
