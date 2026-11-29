# Matatu Remit

Daily target remittance for vehicle owners and crews: the crew remits the target by M-Pesa prompt, and shortfalls, fuel and repair costs and the weekly settlement sit in one ledger.

**[Live demo](https://victor-wambua.github.io/matatu-remit/)** | **[Source](https://github.com/Victor-Wambua/matatu-remit)** | **[Case study](docs/CASE-STUDY.md)**

Also: [Product definition](docs/PRODUCT.md) · [Design decisions](docs/DECISIONS.md) · [Threat model](docs/THREATS.md) · [UX review](docs/UX-REVIEW.md) · [Acceptance](docs/ACCEPTANCE.md) · [API](docs/API.md) · [Operations](docs/OPERATIONS.md)

| Crew member, phone (390 px)                                                                                | Owner, desktop (1440 px)                                                                                         |
| ---------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| ![A crew member's home: what they owe now and one button to pay](docs/screenshots/crew-home-390-light.png) | ![The owner's Today screen: remittances against target per vehicle](docs/screenshots/owner-today-1440-light.png) |

Dark theme, every width from 320 to 1920 px and every state are in [docs/screenshots](docs/screenshots).

## What it is, and who it is for

An owner of a matatu, a bus or a delivery van agrees a daily target with the driver (for example KES 3,000 a day, no Sundays). Today the crew sends M-Pesa or hands over cash, and the owner keeps a notebook. Shortfalls are argued about, fuel and repair costs are deducted from memory, and an owner of several vehicles cannot tell which one makes money.

This app keeps that agreement as numbers both sides can read:

- **Owner or manager** sees which vehicles are short today, closes each day, approves costs, answers queries and settles the week.
- **Driver or conductor** sees what they owe, pays by M-Pesa prompt, records the fuel they paid for, and can query a day.

It is a demonstration with invented data. No real money moves, no real phone numbers are used, and it is not production ready: a real shop needs a live till or paybill through Daraja Go Live. It records an agreement between an owner and a crew and does not judge it; it is not employment or legal advice.

## How it works

The server code is real and runs in the browser (Pattern A in the [engineering standards](https://github.com/Victor-Wambua/engineering-standards/blob/main/ARCHITECTURE-PATTERNS.md)): Hono routes, domain code and SQL are the files a Node or Cloudflare Worker deployment would run. In the demo SQLite is `sql.js` (WebAssembly), `fetch('/api/*')` is answered inside the page, and the database file is kept in IndexedDB. Each visitor has their own copy.

```
 browser page (TypeScript, no framework)
   screens ── fetch('/api/…') ──►  in-page transport ──►  Hono app (server/app.ts)
                                                              │  role checks, CSRF, idempotency keys
                                                              ▼
                                       domain code (server/domain/*, shared/*)
              pure maths: targets, shifts, carry rule, weeks       │ one transaction per action
                                                              ▼
                       SQLite (sql.js in the demo; node:sqlite in tests; D1 on a Worker)
                       append-only journal, remittances, receipts, closes, audit log
                                                              │
        gateway client ◄── Gateway interface ──► simulator (default) | mock gateway | sandbox (opt-in)
```

The main flow, for one crew member and one day:

1. **Target.** The target for a vehicle on a day is the latest effective-dated target, zero on an off weekday, public holiday or garage day, lowered by a breakdown reduction, then split between the drivers by their shares.
2. **Remit.** The crew member sends a prompt. The request row and its idempotency key are committed before the gateway is called. Money is recorded only when the gateway says `succeeded`, once per gateway payment id, with a gapless receipt number.
3. **Close.** In date order, each crew member's expected target is compared with what was remitted and approved. A shortfall carries under the owner's rule (in full, up to a cap, or forgiven with the rule as the reason); a surplus is a visible credit. The line is a snapshot.
4. **Costs and queries.** Approved costs reduce what is owed. Later approvals and late money count for the next open day. A query is answered with a note and an adjustment entry, never an edit.
5. **Week.** One statement per vehicle and per crew member, the same numbers for both sides, printable. Settling freezes it; only the owner can reopen it, with a reason.

## Run it

```bash
npm ci
npm run dev        # http://localhost:5317
npm run check      # format, lint, types, unit and integration tests
npm run build && npm run preview   # http://localhost:4317
```

Node 22.13 or newer. Sign in with `owner`, `manager`, `david`, `grace` or `esther` and the PIN shown on the page.

## Tests

| Command                                                                              | What it runs                                                                                                                         |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| `npm test`                                                                           | Unit, property, integration and failure-injection tests on Node's SQLite (209 tests)                                                 |
| `npm run test:sqljs`                                                                 | The same tests on the browser's SQLite build, `sql.js`                                                                               |
| `npm run test:coverage`                                                              | Coverage of `shared/` and `server/`: 99.3 % lines, 92.0 % branches ([report](docs/measurements/COVERAGE.txt))                        |
| `npm run test:e2e`                                                                   | Playwright: guided path on Chromium, Firefox and WebKit; layout at nine widths, keyboard, offline, print and preferences on Chromium |
| `npm run screenshots`                                                                | Rebuilds [docs/screenshots](docs/screenshots)                                                                                        |
| `npm run measure`, `npm run lighthouse`                                              | Performance and Lighthouse, against `npm run preview`                                                                                |
| `npm run contrast`, `npm run audit:licences`, `npm run secret-scan`, `npm run links` | The checks CI runs                                                                                                                   |

Property tests cover the settlement identity (`expected = remitted + deducted + waived + carried`), shift splits that add up to the shilling, effective-dated targets that never change a past day, and a random sequence of payments, approvals, closes, adjustments and waivers after which the books still verify and every change in what a crew member owes is explained. CI never calls a live gateway: tests replace `fetch` with a guard and Playwright blocks the gateway hosts.

## What is verified and what is not

Full list with evidence labels in [docs/ACCEPTANCE.md](docs/ACCEPTANCE.md).

| Verified by script                                                                                                                                         | Viewed in a real browser by the builder                                  | Not verified                                                                       |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------- |
| Settlement and target maths (property tests), journal and append-only triggers, idempotent recording, every failure mode below, role checks on every route | Every screen at 320, 390, 768, 1440 px, light and dark, on the live page | Physical phones and tablets                                                        |
| axe: zero violations of any impact on every view at 320 and 1440 px, both themes (104 scans)                                                               | Print preview of a statement                                             | Screen readers (VoiceOver, TalkBack, NVDA)                                         |
| Lighthouse mobile on the sign-in page, performance budgets, contrast, licences, audit                                                                      |                                                                          | The Safaricom sandbox from this app (not called; the owner does real-prompt tests) |
| Chromium, Firefox and WebKit on the guided path                                                                                                            |                                                                          | Samsung Internet; Kiswahili; any real crew or owner                                |

What is real: the Hono server code, the SQL, the ledger, idempotency, the checks on gateway answers, the roles. What is simulated: the Daraja side. The in-browser simulator models every outcome the gateway can report (approved, cancelled, wrong PIN, no answer, late success, duplicate success, a success M-Pesa does not confirm). The hosted mock gateway (up to KES 1,000 a payment) and the Safaricom sandbox (a flat KES 1 test behind an acknowledgement that is never remembered) are one click away; a sandbox success is recorded as a test and never changes a balance. Whether approving a sandbox prompt debits a real wallet has not been checked.

## Failure modes

| What happens                                         | What the app does                                                                                                              | Proof                                                                      |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------- |
| Double tap on Pay                                    | The button disables; a repeat with the same key returns the same payment; one prompt                                           | `tests/payRequests.test.ts`, `e2e/flows.spec.ts`                           |
| Browser reloads mid-payment                          | The request is stored; the page resumes polling it                                                                             | `tests/payRequests.test.ts`                                                |
| Network drops during the request                     | The request stays `creating`; a retry reuses the key, so the gateway cannot charge twice                                       | `tests/payRequests.test.ts`                                                |
| Gateway is slow                                      | The page shows "confirming" and polls with back-off, pausing when hidden, honouring `Retry-After`                              | `e2e/flows.spec.ts`                                                        |
| Callback never arrives                               | The prompt times out and records nothing; the message says not to pay twice                                                    | `tests/payRequests.test.ts`                                                |
| Callback arrives twice                               | Recorded once, by gateway payment id                                                                                           | `tests/payRequests.test.ts`, `tests/remit.test.ts`                         |
| Callback arrives late, or M-Pesa does not confirm it | Goes to the payments-to-check queue; never applied automatically                                                               | `tests/payRequests.test.ts`                                                |
| Callback arrives after the daily close               | Counts for the next open day, labelled; the closed day is unchanged                                                            | `tests/payRequests.test.ts`, `tests/remit.test.ts`                         |
| Target changed mid-week                              | Takes effect from its date; a past or closed day is refused                                                                    | `tests/close.test.ts`                                                      |
| Vehicle in the garage                                | No target for those days; cannot be set on a closed day                                                                        | `tests/close.test.ts`, `tests/setup.test.ts`                               |
| Deduction rejected after the day closed              | Moves no money; the closed day is exactly as it was                                                                            | `tests/deductions.test.ts`                                                 |
| Deduction approved after the day closed              | Counts on the next open day and says so                                                                                        | `tests/deductions.test.ts`                                                 |
| Two crews on one vehicle in a day (shifts)           | The target splits by share to the shilling; each pays their own part and their own costs                                       | `tests/targets.test.ts`, `tests/close.test.ts`, `tests/deductions.test.ts` |
| Two staff act at once                                | One closes the day, one approves the cost; the other gets a clear conflict                                                     | `tests/concurrency.test.ts`                                                |
| Storage is blocked or full                           | The demo runs in memory and says changes will be lost                                                                          | `e2e/offline.spec.ts`                                                      |
| The phone clock is wrong                             | Business days come from the injected clock, in Nairobi time; the demo uses the device clock, which is a limit of a static demo | `tests/moneyTime.test.ts`                                                  |
| App is offline                                       | The service worker serves the app; the simulator still works; hosted gateways are explained as needing a connection            | `e2e/offline.spec.ts`                                                      |

## Limits and non-goals

No GPS, telematics, NTSA or SACCO integration, and no location data. No payroll, wages or employment-law advice. No real SMS (reminders are drafts to copy). Owner and crew run in one browser because this is a static demo. The sign-in screen loads 98 KB gzip; the SQLite WebAssembly engine (337 KB gzip) is fetched when the sign-in form is first touched, so a working app is 435 KB in total, over the 300 KB figure ([acceptance F1](docs/ACCEPTANCE.md)). The shell JavaScript is 91 KB gzip. Kiswahili is prepared (all copy is in `web/src/strings.ts`) but not translated.

## Roadmap

A Cloudflare Worker with D1 so the crew's phone and the owner's phone are two real devices; allocation of a payment to named days; Kiswahili; a scheduled job at the cut-off. See "What I would change with more time" in [docs/DECISIONS.md](docs/DECISIONS.md).

## Licence

MIT. See [LICENSE](LICENSE). Contributing: [CONTRIBUTING.md](CONTRIBUTING.md). Security: [SECURITY.md](SECURITY.md).
