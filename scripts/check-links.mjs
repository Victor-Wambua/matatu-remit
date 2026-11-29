// Checks the links the project promises: every relative link in the Markdown files resolves to a file
// in the repository, and (with --online) the live demo, the source, the case study and the standards
// answer HTTP 200. Usage: node scripts/check-links.mjs [--online]
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const files = execFileSync('git', ['ls-files', '*.md'], { encoding: 'utf8' })
  .split('\n')
  .filter(Boolean);
const problems = [];
let checked = 0;
for (const f of files) {
  const text = readFileSync(f, 'utf8').replace(/```[\s\S]*?```/g, '');
  for (const m of text.matchAll(/\[[^\]]*\]\(([^)\s]+)\)/g)) {
    const target = m[1];
    if (/^(https?:|mailto:|#)/.test(target)) continue;
    const path = target.split('#')[0];
    if (!path) continue;
    checked += 1;
    if (!existsSync(resolve(dirname(f), path)))
      problems.push(`${f}: broken relative link ${target}`);
  }
}
// Source paths named in backticks (a test, a script, a module) must exist, so the documents cannot point at a file that is not there.
let named = 0;
for (const f of files) {
  const text = readFileSync(f, 'utf8');
  for (const m of text.matchAll(
    /`((?:tests|e2e|scripts|server|shared|web)\/[\w./-]+\.(?:ts|mjs|css|json))`/g,
  )) {
    named += 1;
    if (!existsSync(m[1])) problems.push(`${f}: names ${m[1]}, which does not exist`);
  }
}
console.log(
  `${checked} relative links and ${named} named source files checked in ${files.length} Markdown files`,
);

if (process.argv.includes('--online')) {
  const URLS = [
    'https://victor-wambua.github.io/matatu-remit/',
    'https://github.com/Victor-Wambua/matatu-remit',
    'https://github.com/Victor-Wambua/matatu-remit/blob/main/docs/CASE-STUDY.md',
    'https://github.com/Victor-Wambua/matatu-remit/blob/main/docs/DECISIONS.md',
    'https://github.com/Victor-Wambua/engineering-standards/blob/main/QUALITY-BAR.md',
    'https://github.com/Victor-Wambua/mpesa-gateway',
  ];
  // github.com sometimes answers 503 to a CI runner (rate limiting) for a page that exists. Retry with a pause, and for a blob page
  // fall back to the same file on raw.githubusercontent.com, saying so in the output.
  const get = async (u) => {
    try {
      return (await fetch(u, { redirect: 'follow' })).status;
    } catch {
      return 0;
    }
  };
  for (const u of URLS) {
    let status = 0;
    for (let attempt = 0; attempt < 4 && status !== 200; attempt += 1) {
      status = await get(u);
      if (status !== 200) await new Promise((r) => setTimeout(r, 6000));
    }
    let via = '';
    const blob = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/blob\/(.+)$/.exec(u);
    if (status !== 200 && blob) {
      const raw = `https://raw.githubusercontent.com/${blob[1]}/${blob[2]}`;
      const rawStatus = await get(raw);
      if (rawStatus === 200) {
        via = ` (github.com answered ${status}; the file answers 200 at ${raw})`;
        status = 200;
      }
    }
    console.log(`${status} ${u}${via}`);
    if (status !== 200) problems.push(`${u} answered ${status}`);
  }
}

if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
