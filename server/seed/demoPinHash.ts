/**
 * The demo accounts share one public PIN (shown on the sign-in page, because every account and every number in the demo
 * is invented). Only its hash is stored here, so start-up does not spend a second hashing it. Produced by
 * `node scripts/make-pin-hash.mjs`.
 */
export const DEMO_PIN_HASH =
  'pbkdf2-sha256$600000$e3b9985b112963100504c204562d8bf8$bdab55e4569207980a9bd6f9e6e5f51a641a04270ae7f99d4f2a232b6906a15d';
