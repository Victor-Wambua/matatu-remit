// Runs Lighthouse (mobile profile, its default simulated Slow 4G and 4x CPU slowdown) on the public page and writes
// docs/measurements/lighthouse-<tag>.json and .md. Lighthouse is a dev dependency, so the numbers are reproducible with
// `npm run lighthouse` (against `npm run preview`) or `LH_URL=https://victor-wambua.github.io/matatu-remit/ npm run lighthouse`.
// The app's other views are behind a sign-in and a database that exists only in a browser profile, so they are covered by
// axe, the layout specs and scripts/measure.mjs instead. Needs CHROME_PATH when the system has no Chrome.
import { mkdirSync, writeFileSync } from 'node:fs';
import * as chromeLauncher from 'chrome-launcher';
import lighthouse from 'lighthouse';

const url = process.env.LH_URL ?? 'http://localhost:4317/';
const tag = /localhost|127\.0\.0\.1/.test(url) ? 'local' : 'live';
const chrome = await chromeLauncher.launch({
  chromePath: process.env.CHROME_PATH,
  chromeFlags: ['--headless=new', '--no-sandbox'],
});
const rows = [];
const summary = [];
try {
  for (let run = 1; run <= 3; run += 1) {
    const result = await lighthouse(url, {
      port: chrome.port,
      output: 'json',
      onlyCategories: ['performance', 'accessibility', 'best-practices', 'seo'],
      logLevel: 'error',
    });
    const lhr = result?.lhr;
    if (!lhr) throw new Error('Lighthouse returned no result');
    const score = (k) => Math.round((lhr.categories[k]?.score ?? 0) * 100);
    const metric = (id) => lhr.audits[id]?.displayValue ?? '';
    const numeric = (id) => lhr.audits[id]?.numericValue;
    const below = Object.values(lhr.audits)
      .filter(
        (a) =>
          a.score !== null &&
          a.score < 0.9 &&
          !['informative', 'notApplicable', 'manual'].includes(a.scoreDisplayMode),
      )
      .map((a) => `${a.id} (${a.score})`);
    summary.push({
      run,
      performance: score('performance'),
      accessibility: score('accessibility'),
      bestPractices: score('best-practices'),
      seo: score('seo'),
      lcpMs: Math.round(numeric('largest-contentful-paint')),
      cls: Number((numeric('cumulative-layout-shift') ?? 0).toFixed(4)),
      tbtMs: Math.round(numeric('total-blocking-time')),
      transferBytes: Math.round(numeric('total-byte-weight')),
      auditsBelow90: below,
    });
    rows.push(
      `| ${run} | ${score('performance')} | ${score('accessibility')} | ${score('best-practices')} | ${score('seo')} | ${metric('largest-contentful-paint')} | ${metric('cumulative-layout-shift')} | ${metric('total-blocking-time')} | ${metric('total-byte-weight').replace('Total size was ', '')} |`,
    );
  }
} finally {
  await chrome.kill();
}
mkdirSync('docs/measurements', { recursive: true });
writeFileSync(
  `docs/measurements/lighthouse-${tag}.json`,
  JSON.stringify({ url, measuredAt: new Date().toISOString(), runs: summary }, null, 2),
);
const md = `# Lighthouse (mobile), ${tag}

${url}, three runs. Lighthouse's own mobile profile (simulated Slow 4G, 4x CPU slowdown). Lab numbers, not field data.

| Run | Performance | Accessibility | Best practices | SEO | LCP | CLS | TBT | Transfer |
|---|---|---|---|---|---|---|---|---|
${rows.join('\n')}
`;
writeFileSync(`docs/measurements/lighthouse-${tag}.md`, md);
console.log(md);
