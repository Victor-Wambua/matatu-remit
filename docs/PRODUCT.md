# Product definition: Matatu Remit

A five-minute read. Everything here is an assumption until a real owner and a real crew have used it; where a
statement is unvalidated it says so.

## Problem

An owner of a matatu, a bus or a delivery van usually agrees a daily target with the driver: for example
KES 3,000 a day, no Sundays. The crew remits by sending M-Pesa to the owner or by handing over cash. The owner keeps
a notebook. Three things go wrong, every week:

1. **Shortfalls are argued about.** "I sent KES 2,000 on Tuesday." "I only saw 1,500." Nobody can show the day.
2. **Fuel, repair, fine and parking costs are deducted from memory.** The crew paid for a puncture; the owner
   forgets or disputes it. The crew loses money, or the owner does.
3. **An owner of several vehicles cannot tell which one makes money.** The totals live in different notebooks.

The loser is usually the crew (an unrecorded deduction) or the owner (an unrecorded shortfall), and the argument
costs the relationship.

## Users and context

| Persona                                         | Device and connectivity                                                          | Situation                                  | Needs                                                                              |
| ----------------------------------------------- | -------------------------------------------------------------------------------- | ------------------------------------------ | ---------------------------------------------------------------------------------- |
| **Owner**, 1 to 20 vehicles                     | Own phone, mobile data, away from the vehicles                                   | Morning, over tea                          | Which vehicles are short today, in numbers. A weekly statement both sides accept.  |
| **Driver or conductor**                         | Cheap Android, patchy data, often a shared or low-battery phone, bright sunlight | End of a long shift, one hand on the phone | What do I owe today. Pay in a few taps. Get a receipt. Record the fuel I paid for. |
| **Fleet manager or accountant** (larger owners) | Laptop or tablet, office                                                         | Reconciling the week                       | Close the day, approve deductions, settle the week, find the exceptions.           |

Kenyan context this design assumes: M-Pesa is how money moves; a prompt (STK push) goes to the crew's own phone; the
network drops at the stage and at the roadside; phones are shared; power is not guaranteed; many crews read English
and Kiswahili.

## Jobs to be done

- As an owner, I want to see today's money against the target per vehicle, so that I know where to call before noon.
- As a crew member, I want to pay what I owe by prompt and get a receipt, so that nobody can say I did not.
- As a crew member, I want my fuel receipt counted against my target, so that I am not out of pocket.
- As an owner, I want a shortfall to carry over by a rule I set, so that I do not renegotiate every day.
- As a manager, I want one weekly statement that owner and crew both see, so that the week ends without argument.

## Core flows

Each has a happy path and the failures designed for. Step counts are in [UX-REVIEW.md](UX-REVIEW.md).

1. **Set up** (owner). Vehicles, crews, assignments with a share of the target (a shift split), a target with an
   effective date, off weekdays, public holidays, garage spells, a carry rule, the cut-off time and a settlement day.
   _Fails:_ a target dated in the past is refused; a shift split above 100 % is refused.
2. **Daily remittance by prompt** (crew). See today's target, what was paid, what is owed; enter an amount and a
   phone; a prompt arrives; the page says "confirming", then "paid"; a receipt appears. Part payments are allowed.
   _Fails:_ double tap on Pay, reload mid-payment, prompt cancelled, wrong PIN, no answer, success reported twice,
   success that M-Pesa does not confirm, success after the day closed.
3. **Daily close** (owner or manager). Each crew's expected target is compared with remitted plus approved
   deductions; the difference becomes a shortfall (carried by the rule) or a surplus (a visible credit).
   _Fails:_ closing before the cut-off asks for confirmation and is audited; days close in order, never twice.
4. **Deductions** (crew submits, owner or manager decides). Fuel, repair, fine, parking: amount, reason, a slip
   number, a photo placeholder (the demo stores no photos). Approved deductions reduce what the crew owes that day.
   _Fails:_ rejected after the day closed changes nothing in the closed day; approved after close becomes an
   adjustment on the next open day.
5. **Off days and breakdowns** (owner). A garage spell removes the target for a date range. A breakdown at noon
   reduces one day's target, with a reason. _Fails:_ neither can touch a closed day.
6. **Weekly settlement** (owner or manager, both sides read it). Per vehicle and per crew: targets, remitted,
   deductions, waived, carried. Printable. Settling freezes the week; reopening is owner-only, with a reason, audited.
7. **Owner dashboard.** Today per vehicle (remitted against target, shortfall as a number), the missing list at the
   cut-off, week and 28-day trends, best and worst vehicle, crews with repeated shortfalls, deductions as a share of
   income, the exceptions count.
8. **Disputes.** A crew queries a day. The owner resolves it with a note that creates an adjustment entry, or with
   no change. History is never edited.

## Scope

**Must:** target and settlement maths as pure functions with property tests; an append-only double-entry journal;
idempotent recording by gateway payment id; roles (owner, manager, crew) enforced in the server code on every action;
an audit log of approvals, waivers and target changes; a target change effective from a stated date and never
rewriting a past day.

**Should:** a crew sees only their own vehicle and balance; reminders drafted (never sent) when the cut-off passes;
an "all settled" state at the end of the week.

## Non-goals (and why)

- **No GPS, telematics, NTSA or SACCO integration.** No location data is collected at all. These are different
  products with different consent and data-protection duties.
- **No payroll, wages or employment-law advice.** The app records an agreement between an owner and a crew and does
  not judge it. A target the crew considers unfair is a conversation, not a bug. Not legal advice; confirm with a
  professional.
- **No real SMS.** Reminders are drafted text the owner can copy.
- **No real money, no real personal data.** All names, plates and numbers in the demo are invented.
- **No production readiness.** A real deployment needs a live till or paybill through Daraja Go Live, which this
  project does not have.

## Assumptions and risks (all unvalidated)

| #   | Assumption                                                                                           | How I would validate it with real users                                         |
| --- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| A1  | Owners are willing to enter vehicles and targets once.                                               | Set up three real fleets on paper first; time it.                               |
| A2  | Crews will pay by prompt at day's end rather than pay cash.                                          | Two weeks of one fleet; count prompts against cash.                             |
| A3  | A daily close (not weekly) is the right unit for arguments to stop.                                  | Count disputes per week before and after.                                       |
| A4  | A carry rule per owner (full, capped, forgiven) covers real agreements.                              | Ask ten owners how they treat a short day; look for a rule this cannot express. |
| A5  | A crew's own phone receives the prompt. Shared phones will pay from a number that is not the crew's. | Interview crews; the app does not require the paying number to match.           |
| A6  | Conductors rarely carry money responsibility.                                                        | Ask. The model lets a conductor record deductions but not owe a target.         |
| A7  | Kiswahili is wanted.                                                                                 | Ask. All copy is in one strings module so it can be added.                      |

Risks: a crew feels watched (mitigated by showing the same numbers to both sides and collecting no location); an
owner uses the waiver to pressure a crew (audited, owner-only, reason required); a lost phone (inactivity lock,
sessions expire).

## Success measures (hypotheses, not results)

- Time for a crew to remit a full day from opening the app: under 45 seconds on a warm session (steps counted in the UX review).
- Disputed days per vehicle per week: down by half after a month.
- Days closed within an hour of the cut-off: 90 %.
- Shortfall days that end the week unresolved: fewer than one in five.

None of these has been measured; there are no users.

## Regulatory and ethical notes

Not legal advice; confirm with a professional before real use.

- **Data Protection Act 2019.** Collect the minimum: a crew name, a masked phone (`2547****678`) and a keyed hash for
  matching. The full number is held in memory for the length of a prompt and never stored or logged. Real use needs the
  crew's informed consent and a data-protection registration decision by the owner. Retention and a delete path are in
  [THREATS.md](THREATS.md) (privacy section).
- **Fair treatment.** The crew sees exactly what the owner sees. Every waiver, adjustment and deduction decision has a
  reason and an author. The crew can query any day. Nothing is deducted without a recorded reason and a person's decision.
- **No employment judgement.** See non-goals.
- **Money.** Whole shillings, KES only. The demo moves no real money (see [README](../README.md), "What is real and
  what is simulated").
