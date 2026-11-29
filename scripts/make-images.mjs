// Renders the app icons (192 and 512) and the 1280x640 social preview from small SVG sources with the Chromium that
// Playwright drives. Run: CHROME_PATH=... node scripts/make-images.mjs
import { chromium } from '@playwright/test';
import { readFileSync } from 'node:fs';

const exe = process.env.CHROME_PATH;
const browser = await chromium.launch(exe ? { executablePath: exe } : {});
const icon = readFileSync(new URL('../web/public/favicon.svg', import.meta.url), 'utf8');

async function render(html, width, height, out) {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
  await page.setContent(html);
  await page.screenshot({ path: out });
  await page.close();
}

for (const size of [192, 512]) {
  await render(
    `<body style="margin:0">${icon.replace('<svg ', `<svg width="${size}" height="${size}" `)}</body>`,
    size,
    size,
    new URL(`../web/public/icon-${size}.png`, import.meta.url).pathname,
  );
}

const rows = [
  ['KZA 104D', 'Githurai to CBD', '2,800', '1,400', 'bad'],
  ['KZA 101A', 'Kawangware to CBD', '3,200', '3,200', 'ok'],
  ['KZA 102B', 'Ngong Road to CBD', '3,200', '3,200', 'ok'],
  ['KZA 103C', 'Rongai to CBD', '5,500', '5,000', 'warn'],
];
const social = `<!doctype html><html><body style="margin:0;width:1280px;height:640px;background:#f3f4ee;font-family:'Iowan Old Style','Palatino Linotype',Palatino,Georgia,serif;color:#14201c;position:relative;overflow:hidden">
<div style="position:absolute;left:72px;top:60px;display:flex;align-items:center;gap:20px">
  ${icon.replace('<svg ', '<svg width="84" height="84" ')}
  <div style="font-size:60px;font-weight:700;letter-spacing:-0.02em">Matatu <span style="color:#0b6150">Remit</span></div>
</div>
<div style="position:absolute;left:72px;top:190px;width:600px;font-size:52px;line-height:1.14;font-weight:600">The daily target, remitted by M-Pesa prompt, in one clear ledger.</div>
<div style="position:absolute;left:72px;top:470px;width:560px;font-family:system-ui,sans-serif;font-size:25px;line-height:1.4;color:#43524b">Shortfalls, fuel and repair deductions, disputes and the weekly settlement. A demo with invented data.</div>
<div style="position:absolute;left:72px;bottom:44px;font-family:ui-monospace,Menlo,monospace;font-size:22px;color:#43524b">TypeScript · Hono · SQLite in the browser</div>
<div style="position:absolute;right:64px;top:92px;width:520px;font-family:system-ui,sans-serif;font-variant-numeric:tabular-nums">
  <div style="font-size:18px;letter-spacing:.06em;text-transform:uppercase;color:#43524b;border-bottom:2px solid #14201c;padding-bottom:8px">Today, by vehicle</div>
  <table style="width:100%;margin-top:10px;border-collapse:collapse;font-size:22px">
    ${rows
      .map(
        ([p, r, e, got, k]) =>
          `<tr style="border-bottom:1px solid #cfd5c9"><td style="padding:12px 0"><span style="font-family:ui-monospace,Menlo,monospace;font-weight:700;background:#f5c400;color:#111;border:2px solid #111;border-radius:4px;padding:0 8px">${p}</span><div style="font-size:16px;color:#43524b;margin-top:4px">${r}</div></td><td style="text-align:right;color:#43524b">of ${e}</td><td style="text-align:right;font-weight:700;color:${k === 'ok' ? '#17603a' : k === 'warn' ? '#7a4f00' : '#a1252b'}">${got}</td></tr>`,
      )
      .join('')}
  </table>
  <div style="margin-top:18px;font-size:20px;color:#a1252b;font-weight:700">Short today: KES 2,300</div>
</div>
</body></html>`;
await render(social, 1280, 640, new URL('../docs/social-preview.png', import.meta.url).pathname);
await browser.close();
