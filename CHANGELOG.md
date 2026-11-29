# Changelog

All notable changes are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/)
and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Changed

- The demo banner is one line with a Details disclosure (full statement, Try this, Reset demo, Source).
- The SQLite WebAssembly engine is fetched when the sign-in form is first touched instead of on first load; the service worker caches it when first used. The sign-in screen is 98 KB gzip.

### Fixed

- Figures and table headings no longer break across lines in compact tables at 320 and 390 px; a spec guards it.
- The pay page shows the balance after a payment instead of the amount owed before it.
- The sign-in "Ready." status is for screen readers only.

## [0.1.0] - 2026-11-29

First release: a working demo and the server code behind it.

### Added

- Vehicles, crew members, shift-split assignments (a driver's share of the target, a conductor who owes nothing),
  effective-dated daily targets, off weekdays, public holidays, garage spells and one-day breakdown reductions.
- Daily remittance by M-Pesa prompt: the in-browser simulator (default), the mock gateway (up to KES 1,000) and an
  opt-in Safaricom sandbox gate (flat KES 1, acknowledgement never remembered, recorded as a test that changes no
  balance). "Confirming" until the gateway says succeeded; a late success and a mismatch go to a person.
- Cash recorded by a manager, receipted like a prompt. Gapless receipt numbers.
- Daily close in date order: expected against remitted and approved costs, the owner's carry rule (carry in full,
  carry up to a cap, forgive) applied once, a surplus carried as a visible credit.
- Costs (fuel, repair, fine, parking) recorded by the crew and decided by the owner or manager; late approvals count on
  the next open day and say so.
- Queries about a day, answered with a note and an adjustment entry, never an edit. Owner-only waivers with a reason.
- Weekly statement per vehicle and per crew member, the same numbers for both sides, printable; settling freezes the
  week, reopening is owner-only and audited, a checksum detects drift.
- Owner dashboard: today per vehicle, the missing list at the cut-off with drafted reminders, 14-day trend, week and
  28-day totals, best and weakest vehicle, repeated shortfalls, costs as a share of income.
- Roles (owner, manager, crew) enforced in the server code on every action, PIN sign-in with lockout, CSRF and an
  inactivity lock, an audit log and a books check.
- Append-only journal and money tables enforced by database triggers; the settlement identity enforced by constraints.
- Installable, offline-capable demo with a "new version ready" bar, light and dark themes, print styles, a Reset demo
  control and a guided path.

### Known limits

- Owner and crew run in one browser (a static demo); there is no second device.
- No real money, no real SMS, no GPS, no payroll. Not production ready; a real shop needs a live till or paybill.
- Kiswahili is prepared (one strings module) but not translated.
- Screen readers and physical devices have not been tested.
