# Case study: Matatu Remit

## The problem

An owner and a driver agree a daily target. The money moves by M-Pesa or cash, the record is a notebook, and three arguments
repeat every week: what was sent on Tuesday, what the fuel cost, and which of five vehicles actually earns. The loser is the crew
(an unrecorded cost) or the owner (an unrecorded shortfall), and the argument costs the relationship. See [PRODUCT.md](PRODUCT.md).

## Constraints

- Kenya: M-Pesa is how money moves; phones are cheap and shared; data is patchy; sunlight on a screen is real.
- A static demo: no server, no shared state, no secret. So the real server code runs in the browser on SQLite compiled to WebAssembly.
- No real money, no real personal data, no call to a live gateway from CI or tests.
- A budget of 150 KB of shell JavaScript, a designed dark theme, WCAG 2.2 AA, and a UX review that is written rather than felt.

## Decisions and trade-offs

The full log is [DECISIONS.md](DECISIONS.md). The ones that shaped the product:

- **One running balance per crew member, and the carry rule acts once, at close.** The alternative, buckets of arrears with payments
  allocated oldest first, answers "which day was this payment for", but it is a lot more to explain to a driver at the end of a shift.
  One number, and a statement line that shows opening, target, paid, costs, waived, carried and closing, was the simpler thing that
  settles the argument. The cost is real: a payment cannot be said to be "for Tuesday". That is listed as the first thing I would change.
- **A closed day is a snapshot and nothing rewrites it.** Late money, a late approval and a late callback all count for the next open day
  and say so. This is the line that keeps the weekly statement trustworthy, and it is enforced twice: in the close code and by `CHECK`
  constraints on the line (`expected = remitted + deducted + waived + carried`, `closing = opening + carried`).
- **Roles in the server code, owner-only power for waivers, adjustments, targets and reopening a week.** A manager can close days, approve
  costs and settle weeks, but cannot erase a shortfall. The permission table is one file shared with the page, which only reads it to decide
  what to show.
- **Shifts as shares, conductors as members who owe nothing.** Largest-remainder rounding makes the parts add up to the target to the shilling,
  and a property test says so for any total and any shares.
- **Vanilla TypeScript, no framework.** The app is tables and forms, and the budget is tight.

## What went wrong, and how it was found

- **A shift-split cost was charged to the wrong driver.** The first rule charged every cost to the driver with the largest share. Reviewing
  the seeded demo, one shift driver showed a KES 3,280 credit that nobody had earned: her colleague's repair had landed on her. It is a
  plain bug in my rule, not a display problem. The fix (an accountable driver is charged for their own costs; only a conductor's go to the
  lead driver) has a regression test that fails without it (`tests/deductions.test.ts`).
- **The demo's drivers looked short by KES 20 a day.** The seed rounded every full payment to the nearest KES 50, so a 60 % share of
  KES 3,200 (KES 1,920) was paid as KES 1,900. The dashboard's "repeated shortfalls" list caught it: it named a driver who never fell short.
  The seed now pays the exact share when the driver pays in full.
- **`parseKes('Ksh. 8 000')` returned nothing.** The prefix pattern tried `ksh` before `ksh.`, leaving a dot. This was inherited from the code I
  copied the helper from; a new test for what people actually type found it.
- **axe found two serious issues in my own tables**: a scrollable table region that a keyboard could not reach (the audit log at 1440 px and the
  crew's recent days at 320 px). The fix has three parts: table cells may break anywhere, short tables never turn into cards and wrap instead of
  scrolling, and a table region becomes a keyboard stop only when it really scrolls.
- **Small radio buttons.** The sandbox-acknowledgement and provider radios were 22 px, under the 24 px minimum. They are 24 px now.
- **A text size of 200 % overflowed** on the owner's dashboard (a status label in a flex row that did not wrap), on the big "You owe"
  figure, and, found only when CI ran on Linux with wider fonts, on the pay and cost forms (a date field and long radio labels that would not
  shrink). All fixed; a spec checks every view at 200 % text, now at 300 px for margin.
- **The phone navigation bar covered a focused field** on a short viewport. `scroll-padding-bottom` follows the bar's real height now.
- **Tests that passed or failed against a stale build.** The preview server kept serving the previous build, so one run reported
  failures I had already fixed. The scripts now rebuild before they serve, and CI always builds fresh. I also found another session's
  server on the port my reference project uses, so this project has its own ports.
- **The lead's review found five more things, all fair.** A figure broke mid-digit in the crew's recent-days table at 390 px ("2,80" over "0", heading "TARGE" over "T") because cells could break anywhere; compact tables now break only between words, keep figures whole, and a spec checks every table cell at 320 and 390 px (it fails on the old styles). The demo banner was 145 px tall on a phone; it is one line with a Details disclosure. A "Ready." status line was visible above the sign-in form; it is for screen readers only. After a payment showed Paid the page still said "You owe" the old amount; it now says "Before this payment you owed" while in flight and "After this payment you owe" with the new balance. And the 337 KB engine was fetched on first load; it is now fetched when the sign-in form is first touched.

## Results

All measured; the evidence is in [ACCEPTANCE.md](ACCEPTANCE.md) and [measurements/](measurements).

- 209 unit, property, integration and failure-injection tests, identical on Node's SQLite and on `sql.js`; coverage of `shared/` and `server/`
  99.3 % lines and 92.0 % branches.
- 65 end-to-end tests: the 11 guided-path tests on Chromium, Firefox and WebKit, and on Chromium also layout at nine widths, keyboard, offline and preference specs, all passing in CI on Linux as well as on the builder's Mac.
- axe: zero violations of any impact on every view at 320 and 1440 px in light and dark (104 scans, after fixing two serious and two lesser findings of my own).
- Shell JavaScript 91 KB gzip. The sign-in screen loads 98 KB gzip; the 337 KB SQLite WebAssembly engine is fetched when the form is first touched, so a working app is 435 KB in total, over the 300 KB budget (recorded, with the reason, rather than hidden). On a 4x CPU and Slow 4G profile, the lab LCP on the live page was 1.0 s, CLS 0, INP 48 ms.
- Lighthouse mobile on the live sign-in page: accessibility 100, best practices 100, SEO 100; performance 100, 100, 100 over three runs.

## What I would do next

Allocation of a payment to named days; a Worker with D1 so two devices are two real devices; Kiswahili checked with real crews; and the one
thing no test can give: an owner and a crew using it for two weeks, to see whether a daily close really ends the arguments.
