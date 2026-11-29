// Writes server/seed/demoPinHash.ts (a PBKDF2 hash of the public demo PIN) and prints how long one verification takes,
// for docs/measurements/PIN-HASH.md. The demo PIN is public by design (the sign-in page shows it); only its hash is committed.
// Usage: node scripts/make-pin-hash.mjs [iterations]
import { webcrypto as crypto } from 'node:crypto';
import { writeFileSync } from 'node:fs';

const iterations = Number(process.argv[2] ?? 600_000);
const hex = (b) => Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, '0')).join('');
const enc = new TextEncoder();
const salt = crypto.getRandomValues(new Uint8Array(16));
const base = await crypto.subtle.importKey('raw', enc.encode('135790'), 'PBKDF2', false, [
  'deriveBits',
]);
const times = [];
let bits;
for (let i = 0; i < 5; i += 1) {
  const t = performance.now();
  bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
    base,
    256,
  );
  times.push(performance.now() - t);
}
const stored = `pbkdf2-sha256$${iterations}$${hex(salt)}$${hex(bits)}`;
writeFileSync(
  new URL('../server/seed/demoPinHash.ts', import.meta.url),
  `/**
 * The demo accounts share one public PIN (shown on the sign-in page, because every account and every number in the demo
 * is invented). Only its hash is stored here, so start-up does not spend a second hashing it. Produced by
 * \`node scripts/make-pin-hash.mjs\`.
 */
export const DEMO_PIN_HASH =
  '${stored}';
`,
);
console.log(
  `${iterations} iterations, five runs in ms: ${times.map((t) => t.toFixed(0)).join(', ')}`,
);
