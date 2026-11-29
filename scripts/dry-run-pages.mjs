// Deploy dry run: serves the built `dist` under the GitHub Pages sub-path (/matatu-remit/) and checks that the page, every
// script, stylesheet, icon, the manifest and the service worker it refers to answer 200 with a sensible type, and that no
// reference is to the site root (which would break under the sub-path). Usage: node scripts/dry-run-pages.mjs (after `npm run build`)
import { createServer } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';

const dist = new URL('../dist', import.meta.url).pathname;
const BASE = '/matatu-remit/';
const types = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.wasm': 'application/wasm',
  '.webmanifest': 'application/manifest+json',
  '.txt': 'text/plain',
};

const server = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://x');
  if (!url.pathname.startsWith(BASE)) {
    res.writeHead(404).end();
    return;
  }
  let file = normalize(join(dist, url.pathname.slice(BASE.length) || 'index.html'));
  if (!file.startsWith(dist)) return void res.writeHead(403).end();
  if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html');
  if (!existsSync(file)) return void res.writeHead(404).end();
  res
    .writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' })
    .end(readFileSync(file));
});
await new Promise((r) => server.listen(0, r));
const port = server.address().port;
const origin = `http://localhost:${port}`;

const problems = [];
const check = async (path, expectType) => {
  const res = await fetch(`${origin}${path}`);
  const type = res.headers.get('content-type') ?? '';
  console.log(`${res.status} ${path} ${type}`);
  if (res.status !== 200) problems.push(`${path} answered ${res.status}`);
  else if (expectType && !type.includes(expectType))
    problems.push(`${path} has type ${type}, expected ${expectType}`);
  return res.status === 200 ? await res.text() : '';
};

const html = await check(BASE, 'text/html');
const refs = [...html.matchAll(/(?:src|href)="([^"]+)"/g)]
  .map((m) => m[1])
  .filter((r) => !/^(https?:|#|data:)/.test(r));
for (const r of refs) {
  if (r.startsWith('/')) problems.push(`index.html refers to the site root: ${r}`);
  const path = new URL(r, `${origin}${BASE}`).pathname;
  await check(path);
}
await check(`${BASE}sw.js`, 'javascript');
await check(`${BASE}manifest.webmanifest`, 'manifest');
await check(`${BASE}icon-192.png`, 'image/png');
await check(`${BASE}icon-512.png`, 'image/png');
const manifest = JSON.parse(await check(`${BASE}manifest.webmanifest`));
for (const icon of manifest.icons) await check(new URL(icon.src, `${origin}${BASE}`).pathname);
if (!/Content-Security-Policy/i.test(html))
  problems.push('index.html has no content security policy');
server.close();
if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log('deploy dry run: the site works under the sub-path');
