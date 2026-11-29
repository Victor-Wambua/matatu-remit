# Design decisions

Short ADRs: context, options, decision, consequences. Written before the code; revised only where building proved
one wrong (each revision says so).

## ADR 1: Real server code running in the browser (static demo, per-visitor state)

**Context.** The product is a workflow back office. A live demo should need no hosting, no shared database and no
secret, and a visitor must not be able to damage anyone else's data.
**Options.** (a) a Cloudflare Worker with D1 and a shared demo database; (b) mock the API with canned JSON;
(c) run the real server code in the page.
**Decision.** (c). The Hono app, the domain code and the SQL are the files a Worker or Node server would run. In the
demo SQLite is `sql.js` (WebAssembly) behind a small `Db` interface, `fetch('/api/*')` is answered by the app inside
the page, and the database file lives in IndexedDB. The same tests run on Node's built-in SQLite and on `sql.js`.
**Consequences.** Nothing to deploy or reset on a server; each visitor has their own world; the owner and crew views
run in one browser (a static demo cannot link two devices). Cost: the WebAssembly file is 337 KB gzip. It is fetched when the sign-in form is first touched (not on the first request, and not precached by the service worker), so the sign-in screen is 98 KB; a working app is 435 KB in total, over the 300 KB figure (ACCEPTANCE F1 and section 5). The session cookie is script-readable in the demo
because the page, not a browser, holds it; a real deployment's is `HttpOnly`.

## ADR 2: No UI framework

**Context.** Eleven screens, mostly tables and forms, a 150 KB script budget that also has to carry Hono.
**Decision.** Vanilla TypeScript with a 60-line DOM builder (`h()`) that only creates text nodes and attributes, and a
lint rule that bans `innerHTML`. No framework, no CSS library.
**Consequences.** Small bundle, no XSS sink by construction. Cost: more hand-written rendering code and no
component ecosystem. Revisit if screens triple.

## ADR 3: Integer shillings and an append-only double-entry journal

**Context.** Money bugs are the expensive bugs.
**Decision.** Every amount is an integer number of whole KES, validated at the edge (`isKes`), never a float, with a
`MAX_KES` ceiling far below 2^53. Every change of a crew's balance is a journal entry whose debits equal credits.
SQLite triggers refuse `UPDATE` and `DELETE` on the journal, remittances, receipts, daily closes, close lines, waivers,
adjustments and the audit log, and refuse a journal side that exceeds the entry's stated total. A correction is a new
entry.
**Consequences.** A crew's balance can always be recomputed from entries and compared with the sum of what
happened (`verifyBooks`). Cost: no "edit" anywhere; mistakes need an adjustment with a reason, which is the point.

## ADR 4: A crew balance is a running sum; the carry rule acts once, at close

**Context.** The brief offers three treatments of a shortfall: carry in full, carry up to a cap, forgive with a reason.
**Options.** (a) keep per-day arrears buckets and allocate payments oldest first; (b) one signed running balance per
crew, and decide at each close how much of that day's shortfall stays in it.
**Decision.** (b). For a closed day: `result = expected - remitted - deducted`. If `result > 0`: `carried` follows the rule
(full: all; cap: at most the cap; forgive: none) and the rest is **waived with the rule's wording as the reason**. If
`result < 0` the surplus is carried as a credit (a negative amount). The identity `expected = remitted + deducted +
waived + carried` holds by construction and is a property test. `closing = opening + carried`.
**Consequences.** One number to explain. A surplus offsets later shortfalls, but visibly: every statement line shows
opening, closing and the credit used. Cost: no "this payment was for Tuesday" precision. Money received on a day counts
for that day's close, and extra money simply reduces the balance.

## ADR 5: Days close in order; late money never rewrites a closed day

**Decision.** A day closes once, in date order, for every vehicle at once. A remittance is credited to
`max(date received, first open date)`. A payment that succeeds after its day closed is a normal remittance credited to the
next open day, labelled "received after the day closed", and shows in the statement as such. A deduction approved after
its day closed is counted on the next open day and labelled late (it has no separate adjustment row). A deduction rejected after the day closed changes nothing,
because it never counted. Closing before the cut-off needs a confirmation and is audited as "closed early".
**Consequences.** Closed close lines are snapshots that nothing can alter. A crew who paid at 23:58 and whose callback
lands at 00:03 sees it on the next day's line; the statement says why.

## ADR 6: Weeks, settlement and reopen

**Decision.** A week is the seven days ending on the owner's settlement weekday. A week can be settled only when all seven
days are closed. Settling stores a checksum of the statement and refuses any adjustment, waiver or late deduction dated
inside that week. Only the owner can reopen it, with a reason, which is audited; a new settlement then stores a new
version, and the statement shows the version history.
**Consequences.** Both sides read one frozen statement, and a later change is visible as a new version, never as a
silent edit.

## ADR 7: Roles enforced in the server code, on every action

**Decision.** Three roles. **Owner**: everything, including set up, targets, waivers, adjustments and reopening a week.
**Manager**: reads everything, records cash, closes days, approves or rejects deductions, settles weeks and resolves
the exceptions queue; cannot change targets, waive or adjust. **Crew**: only their own vehicle and balance, submits
deductions and queries, pays their own balance. The permission table is one file shared with the web app, which only reads
it to decide what to show; the server checks it on every route.
**Consequences.** An insider with a manager login cannot erase a shortfall. The cost is that an owner who is away cannot
delegate waivers. That is deliberate.

## ADR 8: Targets are effective-dated; garage spells and reductions touch open days only

**Decision.** A target is a row with an `effective_from` date; the target for a day is the latest row on or before it. A
new row must start today or later and after the last closed day. A garage spell and a day reduction must start on or after
the first open day. Closed days are stored as snapshots at close, so nothing later can change them even if a rule is
edited.

## ADR 9: Shifts as shares, conductors as non-owing members

**Context.** "Two crews on one vehicle in a day."
**Decision.** An assignment carries `share_bp` (basis points of the vehicle's target). Two drivers on a shift split are 6000
and 4000; the target is divided with largest-remainder rounding so the parts always add up to the target to the shilling. A
conductor has a share of 0: they can see the vehicle's day and record a deduction (charged to the driver with the
largest share that day) but never owe a target. A driver who owes a share is charged for their own
deductions, not the other driver's (an early version charged every cost to the larger share; found in review,
fixed, with a regression test). Shares of overlapping assignments cannot exceed 10000. If they add up to
less, the unassigned remainder is not accrued and the close flags it.

## ADR 10: Payments follow the gateway standard

**Decision.** The request row (with its idempotency key and a short remittance id as the gateway `reference`) is committed
before the gateway is called. Money is recorded only when the gateway reports `succeeded`, and only once per gateway
payment id (a unique `source_ref`). `needs_review` and late success go to an exceptions queue and are never applied
automatically. The hosted mock gateway is capped at KES 1,000 and the sandbox is a flat KES 1 test behind a
never-remembered acknowledgement; a sandbox success is recorded as a test: its receipt is numbered `TEST-`, it posts no
journal entry and it never changes a balance.
**Deviation.** The default provider in the demo is the in-page simulator (which models every failure the gateway can
report and needs no network), with the hosted mock gateway one click away. Reason: the guided path remits KES 2,000, above
the mock cap, and CI must never call a live gateway.

## ADR 11: Phone numbers are not stored

**Decision.** A phone number is held in memory for the length of a prompt and sent to the gateway. The database keeps a
masked copy (`2547****678`) and, for crews, a keyed HMAC to recognise a number without storing it. No location data, no
photos, no ID numbers.

## ADR 12: What I would change with more time

- **Per-payment attribution.** Today a payment simply reduces the balance. A crew who pays "for Tuesday" cannot say so.
  Allocation to specific days (as `ada-fees` does for invoices) would answer more disputes, at the cost of more states.
- **A real server and a second device.** Owner and crew run in one browser here. A Worker with D1 and push
  notification would make the crew's phone and the owner's phone two real devices; the code is shaped for it (the
  `Db` and `Gateway` interfaces, cookie sessions, CSRF) but it is not built, and a shared demo would need a nightly reset.
- **Kiswahili.** All copy is in one module so it can be added, but it was not translated, and none of it was checked with a
  crew.
- **Weekly settlement of money between owner and crew.** The statement shows a balance; the app does not pay a crew
  their share, because wages are out of scope.
- **Cut-off in the server.** Reminders are drafted when the page is open. A real deployment needs a scheduled job at the
  cut-off.
- **Revisit ADR 4** if owners turn out to need payments matched to named days; the journal already carries enough to add it.
