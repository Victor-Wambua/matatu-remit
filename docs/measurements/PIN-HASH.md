# PIN hashing cost

PBKDF2-HMAC-SHA-256, 16-byte random salt, **600,000 iterations** (OWASP's current guidance for this primitive). The parameters
are stored with each hash (`pbkdf2-sha256$iterations$salt$hash`), so the cost can be raised later and old hashes still verify.

Measured with `node scripts/make-pin-hash.mjs` (Web Crypto, the same API the browser build uses), five runs, one derivation each:

| Machine                                   | Runs (ms)          |
| ----------------------------------------- | ------------------ |
| Builder's laptop (Apple silicon, Node 26) | 47, 47, 47, 53, 76 |

A sign-in does one derivation, so about 50 ms here. A phone will be several times slower; it was **not measured on a phone**.
A wrong user name still performs one derivation against a dummy hash, so the two failures take the same time.

Platform limit: a Cloudflare Workers free plan allows 10 ms of CPU a request, which this cost exceeds. A Worker deployment would need
a paid plan or a lower iteration count; see [OPERATIONS.md](../OPERATIONS.md).
