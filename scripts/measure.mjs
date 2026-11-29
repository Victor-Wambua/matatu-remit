// Lab measurements for docs/ACCEPTANCE.md: bundle sizes, and load and interaction timing on a
// throttled profile (CPU 4x slower, Slow 4G, then offline). Needs `npm run build` and a running
// `npm run preview` on :4317. Usage: CHROME_PATH=... node scripts/measure.mjs
import { chromium } from '@playwright/test';
import { readdirSync, readFileSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

const URL_BASE = process.env.BASE_URL ?? 'http://localhost:4317';
const exe = process.env.CHROME_PATH;

// ---- bundle sizes ---------------------------------------------------------------------------------
const files = [];
(function walk(dir, prefix = '') {
  for (const name of readdirSync(dir)) {
    const p = `${dir}/${name}`;
    if (statSync(p).isDirectory()) walk(p, `${prefix}${name}/`);
    else files.push({ name: `${prefix}${name}`, path: p });
  }
})(new globalThis.URL('../dist', import.meta.url).pathname);
const sized = files
  .filter((f) => !f.name.endsWith('.map'))
  .map((f) => {
    const buf = readFileSync(f.path);
    return { name: f.name, raw: buf.length, gzip: gzipSync(buf).length };
  });
const sum = (xs, k) => xs.reduce((s, x) => s + x[k], 0);
const js = sized.filter((f) => f.name.endsWith('.js') && f.name !== 'sw.js');
const css = sized.filter((f) => f.name.endsWith('.css'));
const wasm = sized.filter((f) => f.name.endsWith('.wasm'));
const html = sized.filter((f) => f.name === 'index.html');
// The sign-in screen needs no database engine: the 337 KB SQLite WebAssembly is fetched when the visitor first touches the form.
const signInLoad = [
  ...html,
  ...js,
  ...css,
  ...sized.filter((f) => ['favicon.svg', 'manifest.webmanifest'].includes(f.name)),
];
const bundle = {
  shellJsGzip: sum(js, 'gzip'),
  shellJsRaw: sum(js, 'raw'),
  cssGzip: sum(css, 'gzip'),
  wasmGzip: sum(wasm, 'gzip'),
  htmlGzip: sum(html, 'gzip'),
  signInFirstLoadGzip: sum(signInLoad, 'gzip'),
  withEngineGzip: sum(signInLoad, 'gzip') + sum(wasm, 'gzip'),
};

// ---- timing ---------------------------------------------------------------------------------------
const PROFILES = {
  unthrottled: { cpu: 1, net: null },
  'cpu4x-slow4g': {
    cpu: 4,
    net: {
      offline: false,
      latency: 150,
      downloadThroughput: (1.6 * 1024 * 1024) / 8,
      uploadThroughput: (750 * 1024) / 8,
    },
  },
};

const browser = await chromium.launch(exe ? { executablePath: exe } : {});
const results = {};

async function observe(page) {
  await page.addInitScript(() => {
    window.__m = { lcp: 0, cls: 0, inp: 0, events: [] };
    new PerformanceObserver((l) => {
      for (const e of l.getEntries()) window.__m.lcp = e.startTime;
    }).observe({ type: 'largest-contentful-paint', buffered: true });
    new PerformanceObserver((l) => {
      for (const e of l.getEntries()) if (!e.hadRecentInput) window.__m.cls += e.value;
    }).observe({ type: 'layout-shift', buffered: true });
    new PerformanceObserver((l) => {
      for (const e of l.getEntries()) {
        if (e.interactionId) window.__m.events.push(e.duration);
      }
      window.__m.inp = Math.max(0, ...window.__m.events);
    }).observe({ type: 'event', durationThreshold: 16, buffered: true });
  });
}

for (const [name, prof] of Object.entries(PROFILES)) {
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
  });
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: prof.cpu });
  if (prof.net) {
    await cdp.send('Network.enable');
    await cdp.send('Network.emulateNetworkConditions', prof.net);
  }
  await observe(page);
  const t0 = Date.now();
  await page.goto(URL_BASE + '/', { waitUntil: 'commit' });
  await page.getByRole('heading', { name: 'Sign in' }).waitFor();
  const signInPainted = Date.now() - t0;
  // First load: what the page fetched for the sign-in screen alone, before anyone touches it.
  await page.waitForTimeout(2500);
  const transferSignIn = await page.evaluate(() =>
    performance.getEntriesByType('resource').reduce((s, r) => s + (r.encodedBodySize || 0), 0),
  );
  const tTouch = Date.now();
  await page.getByLabel('Username').focus();
  await page.getByText('Ready.', { exact: true }).waitFor({ timeout: 120000 });
  const demoReady = Date.now() - tTouch;
  const marks = await page.evaluate(() =>
    Object.fromEntries(
      performance.getEntriesByType('mark').map((m) => [m.name, Math.round(m.startTime)]),
    ),
  );
  const transfer = await page.evaluate(() =>
    performance.getEntriesByType('resource').reduce((s, r) => s + (r.encodedBodySize || 0), 0),
  );
  const tSign = Date.now();
  await page.getByLabel('Username').fill('owner');
  await page.getByLabel('PIN').fill('135790');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('heading', { name: 'Vehicles today' }).waitFor({ timeout: 120000 });
  const signInToOverview = Date.now() - tSign;
  // navigate between screens: how long a tap takes to show the next screen
  const nav = [];
  for (const [name, heading] of [
    ['Days', 'Days'],
    ['Approvals', 'Approvals'],
    ['Statements', 'Statements'],
    ['Today', 'Today'],
  ]) {
    const t = Date.now();
    await page.getByRole('link', { name, exact: true }).first().click();
    await page.getByRole('heading', { name: heading, level: 1 }).waitFor({ timeout: 60000 });
    nav.push(Date.now() - t);
  }
  await page.waitForTimeout(500);
  const vitals = await page.evaluate(() => ({
    lcp: Math.round(window.__m.lcp),
    cls: Number(window.__m.cls.toFixed(4)),
    inp: Math.round(window.__m.inp),
  }));
  results[name] = {
    signInPaintedMs: signInPainted,
    engineReadyAfterFirstTouchMs: demoReady,
    signInToOverviewMs: signInToOverview,
    screenChangeMs: nav,
    vitals,
    marks,
    transferBytesSignInScreen: transferSignIn,
    transferBytesWithEngine: transfer,
  };
  if (name === 'cpu4x-slow4g') {
    // offline: the service worker must already hold the app
    await page.waitForFunction(
      async () => (await navigator.serviceWorker.getRegistration())?.active?.state === 'activated',
    );
    await cdp.send('Network.emulateNetworkConditions', {
      offline: true,
      latency: 0,
      downloadThroughput: 0,
      uploadThroughput: 0,
    });
    const t = Date.now();
    await page.reload({ waitUntil: 'commit' });
    await page.locator('.who strong').waitFor({ timeout: 120000 });
    results.offlineReloadWithSessionMs = Date.now() - t;
  }
  await ctx.close();
}
await browser.close();

const out = {
  measuredAt: new Date().toISOString(),
  viewport: '390x844 @2x, mobile emulation',
  bundle,
  results,
};
mkdirSync(new globalThis.URL('../docs/measurements', import.meta.url).pathname, {
  recursive: true,
});
writeFileSync(
  new globalThis.URL(
    process.env.BASE_URL
      ? '../docs/measurements/performance-live.json'
      : '../docs/measurements/performance.json',
    import.meta.url,
  ).pathname,
  JSON.stringify(out, null, 2),
);
console.log(JSON.stringify(out, null, 2));
