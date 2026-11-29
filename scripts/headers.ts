// Prints the response headers the server code sets, from a request to its sign-in route, for docs/measurements/headers.txt.
// Usage: npm run headers
import { rig } from '../tests/httpHelpers.ts';

const r = await rig();
const c = await r.client();
const res = await c.signIn('manager', '246810');
console.log('Response headers of the app on POST /api/auth/login (the server code, run in tests):');
for (const [k, v] of [...res.headers.entries()].sort(([a], [b]) => a.localeCompare(b)))
  console.log(`${k}: ${v.replace(/remit_sid=[^;]+/, 'remit_sid=<token>')}`);
