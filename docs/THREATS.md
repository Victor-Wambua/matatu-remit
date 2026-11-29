# Threat model

STRIDE-lite for a product that moves money between an owner and a crew. Written before the code; the "Proof" column
names the test or file that shows each mitigation works, and the ASVS Level 1 checklist at the end maps items to proof.

## Assets

1. **The ledger**: what each crew owes, what was remitted, what was deducted or waived. Wrong numbers cost someone
   real money and the owner-crew relationship.
2. **Payment integrity**: a prompt that was approved must be recorded once, a prompt that was not must never be.
3. **Crew identity and phones**: names, masked phones, the keyed phone hash.
4. **Credentials**: PIN hashes, sessions, CSRF tokens.
5. **The audit log**: the answer to "who did that".

## Actors

| Actor                                     | Capability                                            | Intent                                                                       |
| ----------------------------------------- | ----------------------------------------------------- | ---------------------------------------------------------------------------- |
| Owner                                     | Everything                                            | Honest; the risk is mistakes, and pressure on a crew through waivers         |
| Manager (accountant)                      | Close, approve, settle; no waivers, no target changes | Could try to hide a shortfall or approve a friend's deduction                |
| Crew member                               | Own vehicle and balance only                          | Could try to read another vehicle, submit false deductions, replay a payment |
| Another crew on a shared phone            | Same device, different login                          | Could read the previous session                                              |
| Network attacker / forged callback sender | Can send requests to the gateway callback             | Could try to mark a payment paid                                             |
| Curious visitor of the demo               | Own browser only                                      | Could poke the API from the console; harm limited to their own copy          |

## Abuse cases and mitigations

| #   | Abuse case                                                                                                                     | Mitigation                                                                                                                                                                                                                            | Residual risk                                                                                  | Proof                                                                                             |
| --- | ------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| T1  | **Replayed callback or repeated success** records the money twice                                                              | `remittances.source_ref` is `UNIQUE` (`gw:<provider>:<gateway payment id>`); recording is idempotent by that key and returns the first entry                                                                                          | None known for the gateway path                                                                | `tests/remit.test.ts` (idempotent by source ref), `tests/payRequests.test.ts` (duplicate success) |
| T2  | **Double submit** (double tap on Pay, retry after a lost answer) creates two payments                                          | The request row with its idempotency key is committed before the gateway call; same key and body returns the same request; a second open request for the crew is refused; the HTTP layer replays the stored answer for a repeated key | A different key for the same intent is treated as a new intent (by design)                     | `tests/payRequests.test.ts`, `tests/http.test.ts` (idempotency), `e2e/crew.spec.ts` (double tap)  |
| T3  | **Race on the same resource**: two staff close the same day, approve the same deduction, or two crews pay at once              | `BEGIN IMMEDIATE` transactions; `daily_closes.date` unique; a decision on a deduction only applies while it is `pending`; the second actor gets a clear conflict                                                                      | A real multi-writer server needs the same transaction discipline; SQLite serialises it         | `tests/concurrency.test.ts`                                                                       |
| T4  | **Tampered amount**: a client sends a different amount than the request, or a success whose amount or reference does not match | Amounts are re-validated on the server (whole shillings, within what is owed); a success whose amount or reference differs from the request becomes `needs_review`, never applied                                                     | Relies on the gateway reporting the right amount                                               | `tests/payRequests.test.ts` (amount mismatch)                                                     |
| T5  | **A callback alone treated as proof**                                                                                          | Money is recorded only when the gateway's `payment.status` is `succeeded`, which the gateway sets after its own verification; "confirming" is shown until then                                                                        | The gateway is trusted                                                                         | `tests/payRequests.test.ts` (callback then query disagree)                                        |
| T6  | **Enumeration**: a crew reads another vehicle's ledger by changing an id                                                       | Every read and write goes through a scope check (`assertCrew`, `assertVehicle`); a crew is limited to their own crew id; a wrong id answers the same 404 as a missing one                                                             | None known                                                                                     | `tests/scope.test.ts`, `tests/http.test.ts` (crew cannot read other crew)                         |
| T7  | **Rate-limit evasion / PIN guessing**                                                                                          | PINs are 6 to 12 digits; 5 wrong tries lock the account for 30 s, doubling to 15 min; an unknown user and a wrong PIN look identical in message and time (dummy hash); the gateway's own limits are honoured (`Retry-After`)          | A shared demo PIN is shown on the sign-in page by design (all data invented)                   | `tests/auth.test.ts`                                                                              |
| T8  | **Insider misuse**: a manager waives or adjusts a shortfall, an owner quietly changes a target backwards                       | Waivers, adjustments, target changes and reopening a week are owner-only, need a reason, and are written to the audit log; a target cannot start in the past; closed days are snapshots                                               | An owner is trusted by definition                                                              | `tests/rbac.test.ts`, `tests/targets.test.ts`                                                     |
| T9  | **Editing history**: `UPDATE` or `DELETE` on money tables                                                                      | Database triggers refuse both on the journal, remittances, receipts, daily closes, close lines, waivers, adjustments and the audit log                                                                                                | Someone with direct file access can drop triggers; a real deployment uses database permissions | `tests/appendOnly.test.ts`                                                                        |
| T10 | **A forged cross-site request** changes state                                                                                  | Cookie session with `SameSite=Strict`, an `Origin` check on every state change and an `X-CSRF-Token` header compared in constant time                                                                                                 | A browser that does not send `Origin` falls back to the CSRF token alone                       | `tests/auth.test.ts`, `tests/http.test.ts`                                                        |
| T11 | **XSS** through a crew name, a reason or a slip number                                                                         | DOM is built from text nodes only (`innerHTML` banned by lint); strict CSP (`script-src 'self'`, no inline); every body is validated and length-limited                                                                               | A future dependency could add a sink; CSP limits it                                            | `eslint.config.js`, `tests/validate.test.ts`, `docs/measurements/headers.txt`                     |
| T12 | **Shared phone**: the next person reads the last session                                                                       | Inactivity lock (20 minutes in the demo, 15 in the default config), 12-hour session ceiling, explicit sign-out, the session ends with the tab                                                                                         | The PIN is not a second factor                                                                 | `tests/auth.test.ts` (idle lock)                                                                  |
| T13 | **Closed-day rewrite** through a late payment, a late deduction or a target change                                             | See ADR 5 and 8: credits go to the next open day; closed lines are snapshots; target, garage spell and reduction dates are validated against the first open day                                                                       | None known                                                                                     | `tests/close.test.ts`, `tests/targets.test.ts`                                                    |
| T14 | **Settled week changed**                                                                                                       | Adjustment, waiver and late deduction dated inside a settled week are refused until an audited owner reopen; a checksum detects drift                                                                                                 | A reopen is a power the owner has                                                              | `tests/weeks.test.ts`                                                                             |
| T15 | **Sandbox money confusion**: a KES 1 test counted as a real remittance                                                         | Sandbox successes are stored as tests (`is_test`), numbered `TEST-`, post no journal entry and are excluded from every balance and report                                                                                             | None known                                                                                     | `tests/payRequests.test.ts` (sandbox test)                                                        |
| T16 | **Unsafe gateway use from CI**                                                                                                 | CI has no network access to the gateway hosts (`tests/guard.ts` replaces `fetch`; Playwright aborts `workers.dev`)                                                                                                                    | None known                                                                                     | `tests/guard.ts`, `e2e/fixtures.ts`                                                               |
| T17 | **Secrets in the repository**                                                                                                  | No secrets exist; `.env*` ignored; a scan runs in CI; only the gateway's public demo key (publishable by design) appears                                                                                                              | None known                                                                                     | `scripts/secret-scan.mjs`, CI `security` job                                                      |

## Privacy (Data Protection Act 2019)

| Data                              | Why                               | Where                                      | Retention                                                |
| --------------------------------- | --------------------------------- | ------------------------------------------ | -------------------------------------------------------- |
| Crew name (synthetic in the demo) | Identify who owes                 | `crews.name`                               | Until the owner removes the crew; real use needs consent |
| Masked phone `2547****678`        | Recognise a payer                 | `remittances.payer_masked`                 | With the remittance (ledger rows are never deleted)      |
| Keyed phone hash (HMAC-SHA-256)   | Match a number without storing it | `crews.phone_hash`                         | Until the crew is removed                                |
| Full phone number                 | Needed once, to send the prompt   | Memory only, for the length of the request | Not stored, not logged                                   |
| Vehicle plate (invented)          | Identify the vehicle              | `vehicles.plate`                           | Until removed                                            |

**Not collected:** location, photos, ID numbers, children's data, contacts.
**Delete path (described, not built in the demo):** removing a crew deactivates the login and clears the name to
"Former crew member", the masked phone and the hash, while journal rows keep their numeric crew id so the books still
balance. In this demo, **Reset demo** deletes everything in the visitor's browser.
**Export:** a statement is printable and the journal is readable by the owner.
**Logs:** audit rows hold ids, amounts and roles; never phones, PINs or tokens. There is no server log in the static demo.

## Residual risks that remain

- A shared demo PIN is public by design; the data is invented.
- The demo's session cookie is held by the page (`sessionStorage`), so it is readable by script; the CSP is the defence.
- PBKDF2 at 600,000 iterations is OWASP's current guidance for PBKDF2-HMAC-SHA256 and was measured, see the hashing note below.
- Real deployment needs: transport security, a server-side gateway key, database permissions, backups and a scheduled
  job at the cut-off. See [OPERATIONS.md](OPERATIONS.md).

## PIN hashing

PBKDF2-HMAC-SHA-256 with a 16-byte salt and 600,000 iterations, parameters stored with the hash (so the cost can be raised
and old hashes still verify). Cost on the builder's machine and in the browser build is recorded in
[measurements/PIN-HASH.md](measurements/PIN-HASH.md). A Cloudflare free Worker allows 10 ms CPU a request, which this cost
exceeds; a Worker deployment would need a lower cost or a paid plan (see OPERATIONS.md).

## OWASP ASVS Level 1: relevant items

See the checklist table below (filled and verified at the end of the build).
