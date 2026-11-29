# UX review

A written review of Matatu Remit against the quality bar (section 6). Evidence labels: **script** (a test or measurement run by a
script), **viewed** (looked at by the builder in a real browser or in the screenshots), **not verified**. There are no users, so
nothing here is "validated with users"; every time and success figure is a hypothesis.

Screenshots are in [screenshots](screenshots), rebuilt by `npm run screenshots`. Names below are file stems.

## 1. Nielsen's ten heuristics

| #   | Heuristic                                           | Where it is met                                                                                                                                                                                                                                                                                                                           | Where it is weak                                                                                                          |
| --- | --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| 1   | Visibility of system status                         | Pay: "Sending the request", then "Confirming with M-Pesa" with a pulsing marker and a live-region announcement, then "Paid" (`state-pay-confirming-390-light`, `state-pay-paid-390-light`). A week says whether it is open, ready, settled or reopened. Every create shows a toast.                                                       | A closed day offers no "closing" progress; the close is fast, so none is shown.                                           |
| 2   | Match with the real world                           | "You owe now", "Remitted so far", "Still short", "Cut-off", number-plate chips, routes by their stage names, KES with thousands separators, Nairobi dates like "Sat 28 Nov".                                                                                                                                                              | "Carried" and "Waived" are accountant words; the crew table says "Balance after" and the rule is in a sentence beside it. |
| 3   | User control and freedom                            | Every dialog has Cancel and Escape. Closing a day, approving and settling say the consequence first. Nothing is edited: a mistake is a new entry.                                                                                                                                                                                         | Closing a day and approving a cost cannot be undone, by design; the dialogs say so.                                       |
| 4   | Consistency and standards                           | One table component, one form component, one dialog, one status vocabulary (word plus shape plus colour). Primary action is the green button, in the same place on every screen.                                                                                                                                                          | The sign-in page and the statement use more of the screen width than other pages.                                         |
| 5   | Error prevention                                    | Pay refuses more than is owed and more than the mock gateway's cap before sending; a double tap cannot send two prompts; dates a closed day owns cannot be chosen (the API refuses with the reason); rejected costs need a reason.                                                                                                        | The sandbox needs a deliberate acknowledgement that is never remembered, which costs a tap by design.                     |
| 6   | Recognition rather than recall                      | The crew home shows what is owed and the one button; the owner's Today lists what is waiting with a button each. The vehicle is always shown as its plate.                                                                                                                                                                                | The audit log shows raw ids in its "what" column. It is a log, but a person has to read `deduction.approve deduction 12`. |
| 7   | Flexibility and efficiency                          | "All of it" and "KES 1,000" quick amounts; Approve or Reject straight from the list; "Close N days through yesterday" for a backlog; keyboard-only paths work ([e2e/keyboard.spec.ts](../e2e/keyboard.spec.ts)).                                                                                                                          | No bulk approval of costs.                                                                                                |
| 8   | Aesthetic and minimalist design                     | Hairline rules, one accent, numbers first. A crew home on a phone has one figure, one button and two short tables.                                                                                                                                                                                                                        | The owner's Today is long on a phone; the order puts what needs action first.                                             |
| 9   | Help users recognise, diagnose, recover from errors | Messages say what happened and what to do, next to the field: "Enter a whole number of shillings, without cents."; "A payment is already waiting for an answer. Wait for it to finish first."; the late-success explanation names the steps. Input is kept on error and focus moves to the first problem (`state-form-errors-390-light`). | A wrong PIN says "do not match" without saying which; that is deliberate (it must not say which).                         |
| 10  | Help and documentation                              | A "Try this" list of six steps, and a one-line banner on every page with the full statement of what is simulated under Details, hints under fields, a README that says what is real.                                                                                                                                                      | No in-app glossary of "carried", "waived", "adjusted".                                                                    |

## 2. Task success: steps counted

Counted on the demo, starting from the screen the person lands on after signing in. A step is one tap or one field filled. Times are
**hypotheses**, not measurements: no person has timed this.

| Flow                                     | Steps                                                                                                             | Hypothesis                                                              |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Crew: remit the whole day by prompt      | 3: tap Pay by M-Pesa, type the phone number, tap Send (the amount defaults to what is owed), then wait for M-Pesa | Under 45 s on a warm session, excluding the time M-Pesa takes to answer |
| Crew: remit part of the day              | 4: as above plus the amount                                                                                       | Under 60 s                                                              |
| Crew: record a fuel cost                 | 4: tap Costs, amount, what for, Send (day and kind default to today and fuel)                                     | Under 60 s                                                              |
| Crew: ask about a day                    | 3: tap Queries, type the question, Send (the day defaults to yesterday)                                           | Under 45 s                                                              |
| Owner: see who is short                  | 0: it is the first screen                                                                                         | Under 10 s                                                              |
| Owner: close the day                     | 3: Days, Close, confirm                                                                                           | Under 30 s                                                              |
| Owner: approve a cost                    | 3: Approvals, Approve, confirm                                                                                    | Under 20 s                                                              |
| Owner: answer a query with an adjustment | 5: Approvals, Queries, Answer, choose direction and amount and note, submit                                       | Under 90 s                                                              |
| Owner or manager: settle the week        | 4: Statements, the week, Settle, confirm                                                                          | Under 30 s                                                              |
| Owner: print the statement               | 3: Statements, the week, Print                                                                                    | Under 20 s                                                              |

## 3. States

| State                              | Designed                                                                                                                                                                                         | Evidence                                                                                                                                                        |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| First use                          | The sign-in page lists the demo accounts and the public PIN; the first screen is seeded                                                                                                          | `state-signin-390-light` (viewed)                                                                                                                               |
| Loading                            | The sign-in page paints first and is small; the database engine is fetched when the form is first touched, so it is ready by the time a PIN is typed (a screen-reader-only status says "Ready.") | `scripts/measure.mjs`: live: sign-in painted in 0.38 s unthrottled and 1.24 s on 4x CPU and Slow 4G, engine ready 1.34 s after the first touch (script)         |
| Empty                              | "You have not recorded any costs", "No payments yet", "No costs are waiting", and so on, each with a reason                                                                                      | `state-empty-costs-390-light` (viewed)                                                                                                                          |
| Partial                            | A part-paid day: the vehicle row says "Part paid" with the shortfall as a number                                                                                                                 | `state-approvals-costs-1280-light`, `owner-today-1440-light` (viewed)                                                                                           |
| Success                            | "Paid" with a receipt; a toast for every create                                                                                                                                                  | `state-pay-paid-390-light`, `state-receipt-390-light` (viewed)                                                                                                  |
| Failure                            | Cancelled, wrong PIN, no answer, late success: each says what happened and what to do                                                                                                            | `e2e/flows.spec.ts` (script); `tests/payRequests.test.ts` (script)                                                                                              |
| Error on a form                    | Messages next to fields, input kept, focus on the first                                                                                                                                          | `state-form-errors-390-light` (viewed), `e2e/keyboard.spec.ts` (script)                                                                                         |
| Offline                            | A banner on the pay page; the app and the simulator keep working                                                                                                                                 | `pref-offline-pay-390-light` (viewed), `e2e/offline.spec.ts` (script)                                                                                           |
| Zero results                       | "Everyone who owes a target today has covered it", "None this week", "Nobody has been short three or more times"                                                                                 | `state-approvals-payments-empty-1280-light` (viewed)                                                                                                            |
| Very many items                    | The audit log pages by 50 with "Older entries"; tables stack into cards on narrow widths; the seeded history is three weeks                                                                      | `state-books-check-1280-light`, `week-statement-390-light` (viewed)                                                                                             |
| Long text                          | Names, routes, reasons and notes wrap (`overflow-wrap: anywhere`); a layout check at 200 % text and 320 px                                                                                       | `pref-zoom-200-crew-home-390-light` (viewed), `e2e/responsive.spec.ts` (script)                                                                                 |
| Session expiry                     | "You were signed out after a few minutes of no activity. Sign in again." on the sign-in page, with focus on the heading                                                                          | `tests/auth.test.ts` (script). **Not screenshotted.**                                                                                                           |
| Settled week, reopened week, drift | A settled week shows its checksum status; a reopened week shows who and why; a changed week would say so                                                                                         | `tests/weeks.test.ts` (script); settled week in `week-statement-*` (viewed). The "drifted" message has no screenshot because it cannot occur without tampering. |

## 4. Content design

- Plain, concrete, short sentences; one voice. Amounts are `KES 1,250` with tabular figures (`Intl` with `en-KE`). Dates are Nairobi
  dates written as "Sat 28 Nov" or "28 Nov 2026, 21:00 EAT", never "11/28".
- Errors say what happened and what to do, next to the field. No exclamation marks, no "seamless", "powerful" or "effortless". A search
  of `web/src/strings.ts` for `!` finds none in copy.
- Money screens put the number first: the crew's "You owe now" is the largest thing on its screen; the owner's Today opens with three figures.
- Status is never colour alone: each has a word and a shape (a diamond, square or triangle).
- All copy is in [`web/src/strings.ts`](../web/src/strings.ts); numbers, currency and dates are formatted with `Intl` and `en-KE`; layouts
  tolerate text about 40 % longer (200 % text is tested; a 40 % longer string is **reasoned, not tested** in a second language).

## 5. Forms

Visible labels on every field, hints under labels, no placeholder-as-label (there are no placeholders). Validation runs on blur and on
submit, input is preserved, focus moves to the first problem, and a summary says how many things to fix. `inputmode="numeric"` for
amounts and PINs, `inputmode="tel"` and `autocomplete="tel"` for phone numbers, `autocomplete="username"` and `current-password` on
sign-in, `enterkeyhint` set. The pay form never asks for data it does not use; the phone number is used once and not stored. Submit buttons
disable while saving, and one idempotency key is used per distinct body. Dialogs trap focus, close on Escape and return focus to the
opener (script: `e2e/keyboard.spec.ts`).

## 6. Feedback and safety

Every action is acknowledged (button text changes, a toast, a live-region message). Destructive or irreversible actions (close a day, approve,
settle, reopen, reset the demo) say the consequence in the dialog. Undo is "a new entry" rather than an edit, which is also what makes the
statement trustworthy; a plain Undo button for the last action was considered and not built. A double submit is impossible (disabled button,
idempotency key, server-side replay).

## 7. Information hierarchy and the crew view in sunlight

The one thing a crew member came to do is the most prominent: the owed figure is the largest text, the pay button is full width and 56 px
tall, and the rest is quieter. Body text is 15:1 against the page in light and 15.7:1 in dark; muted text is 7.5:1 and 9.8:1
([contrast](measurements/CONTRAST.md)). That is far above AA, which is the point for a screen in sunlight. The phone navigation is a bottom
bar, reachable with a thumb, with four places for a crew member. **Not tested outdoors or one-handed on a real phone**; the owner's device
checklist covers it. 360 px is in the layout matrix and nothing scrolls sideways.

## 8. Not template-made

- No centred gradient hero; no row of three identical rounded cards; no pill badges everywhere; no emoji or dingbats as decoration; no
  soft shadow on everything; no stock icon row; no purple-to-blue gradient.
- A point of view: waybill paper (a cool off-white) with near-black ink and one deep road-green accent; Palatino-style display and system text
  faces (no web fonts); tabular figures; hairline rules; real tables for data.
- Content-specific ideas: the yellow number-plate chip as the identity of a vehicle, the "You owe now" slab on the crew home, the day-by-day
  statement a driver can check against their own memory, the plain-language reminder drafts.
- A designed dark palette (green-black, pale ink, lighter green), not an inversion; the plate keeps its yellow because a plate is yellow.
- Verdict: **passes**, with one caution: the left rail and the stacked cards on narrow widths follow a common back-office pattern. The
  differences are in colour, type, the plate chip, and the content.

## 9. Accessibility

- axe (WCAG 2.2 A and AA plus best practice) on every view at 320 and 1440 px in light and dark, including dialogs: **zero violations of any
  impact in 104 scans** (script, [measurements/axe.json](measurements/axe.json)).
- Contrast computed for 32 pairs in both themes: [measurements/CONTRAST.md](measurements/CONTRAST.md).
- Target size: every button, link and input in the tested views is 44 px high up to 1024 px and 24 px at least above it; radios and
  checkboxes are 24 px (script, `e2e/responsive.spec.ts`).
- Keyboard-only walkthroughs, all passing ([e2e/keyboard.spec.ts](../e2e/keyboard.spec.ts)): skip link first and visible; sign in; pay by
  prompt; a dialog traps focus, Escape closes and focus returns to the opener; a form with errors moves focus to the first problem; the tab
  order on the dashboard shows a focus ring on every stop; the navigation marks the current page.
- Reduced motion, forced colours, more contrast and print are checked in `e2e/preferences.spec.ts`; screenshots `pref-forced-colors-*` and
  `print-week-statement`.
- **Screen readers (VoiceOver, TalkBack, NVDA): not verified.** Owner's script: sign in as David; hear "You owe now, KES …"; activate "Pay by
  M-Pesa"; confirm the page title is announced; send a prompt and confirm "Confirming with M-Pesa" and then "Paid" are announced without moving
  focus; open Costs, leave a field empty, send, and confirm the error is read and focus lands on the first invalid field.

## 10. Internationalisation readiness

All copy is in one module with one shape, so a Kiswahili object can be added and selected. Numbers, currency and dates go through `Intl`
with `en-KE`. Plural handling is by function (`plural`, `fixCount`). Kiswahili is **not translated and not checked with a crew**.

## 11. Printed statement

Reviewed in print emulation (`print-week-statement`): the navigation, demo bar, buttons and footer disappear, tables stay tables (not
cards), each crew member's day-by-day table is open, the unit is KES and the line "Printed from Matatu Remit, a demonstration with invented
data" appears. A receipt prints the same way. **Not printed on paper.**

## 12. Findings fixed during the review

| Finding                                                                            | Severity      | Fix                                                                                                                                                |
| ---------------------------------------------------------------------------------- | ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| A shift driver's cost was charged to the other driver                              | Blocking      | Charged to the driver who recorded it; regression test                                                                                             |
| The seeded drivers looked short by KES 20 a day                                    | Medium        | The seed pays exact shares                                                                                                                         |
| Crew home was 6,700 px tall on a phone                                             | Medium        | Compact four-column tables, 7 days and 5 receipts                                                                                                  |
| Scrollable tables not reachable by keyboard                                        | Serious (axe) | Cells wrap; short tables never scroll; a scrolling table is a keyboard stop                                                                        |
| Radios 22 px                                                                       | Low           | 24 px                                                                                                                                              |
| "You owe" figure and a status label overflowed at 200 % text                       | Medium        | Smaller figure; wrapping rows                                                                                                                      |
| Phone navigation covered a focused field                                           | Medium        | `scroll-padding-bottom` follows the bar                                                                                                            |
| Statement tables turned into cards on a tablet                                     | Low           | Real tables down to 40 rem of table width                                                                                                          |
| Figures broken mid-digit in the crew's recent-days table at 390 px (lead's review) | Blocking      | Compact tables break between words only and keep figures whole; shorter headings; a spec fails if any table word or figure breaks at 320 or 390 px |
| The demo banner was 145 px tall on a phone (lead's review)                         | Medium        | One line (about 50 px) with a Details disclosure holding the full text, Try this, Reset demo and Source                                            |
| A visible "Ready." line above the sign-in form (lead's review)                     | Low           | Screen-reader only                                                                                                                                 |
| The pay page kept saying "You owe" the old amount after Paid (lead's review)       | Medium        | "Before this payment you owed" while in flight; "After this payment you owe" with the new balance after success                                    |
| The database engine was fetched on first load (lead's review)                      | Medium        | Fetched when the sign-in form is first touched; the sign-in screen is 98 KB                                                                        |
