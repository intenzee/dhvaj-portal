# Portal automations plan

Requested by Deepak on 2026-12-19. Items are numbered AU-NN. **Phase 1 is being built now**, split between two build sessions (owner column). Phase 2 comes after Phase 1 is merged. Phase 3 is for when the portal is sold to other firms.

Status: **Exists** = already in the portal · **Extend** = part exists, the rest is to build · **New** = nothing there yet.

## Ground rules (decided by Deepak)

1. **WhatsApp is self-send only, never the WhatsApp Business API.**
   - The portal opens WhatsApp Web (on a laptop) or the WhatsApp app (on a phone) with the message filled in; the employee presses send.
   - If the client has no number, the portal shows the message with a Copy button, and a pop-up asks the employee to add the number.
2. **The portal records filings; it is not a filing system.**
   - Staff often file on time and record it days later.
   - "Late" is worked out from the **filed date they enter**, never from the day they recorded it.
   - Recording a filing days after the fact is tracked separately, as a records issue.
3. **No automatic logins to government portals with client passwords.**
4. **Anything that goes to a client is sent or approved by a person.** The portal drafts the message and opens it; staff send it.
5. **Scheduled jobs follow the existing pattern:**
   - They run only when `SCHEDULER_ENABLED`.
   - They use `runExclusive` and are idempotent, logging what they sent so nothing is sent twice.
   - Times are IST. Each job has an HTTP cron trigger for tests.
6. **Visibility follows the existing rules.** A partner's summaries cover only the people in their Team work scope (change list 13); other partners' client work appears as counts only.

## Already running

| What | When | Where |
|---|---|---|
| Statutory deadline approaching, due today, overdue; internal SLA; deadline layers | Hourly sweep | notifications scan |
| Future filings and their tasks created ahead of time (horizon) | Nightly | compliance scheduler |
| Compliance calendar and government extensions applied | Nightly | compliance scheduler |
| E-mail and Teams messages sent after changes | ~30 s after a change | notification outbox |
| Daily digest per person | 07:00 IST | notification digest |
| Phone alert: what is due today and overdue, as the Today screen counts it | 09:30 IST, working days | work summary |
| Forgotten timers closed (idle 15 min, or at office day end) | Every 5 min | time closer |
| Timesheet reminders: 18:30 today, 10:30 next day, Monday last week + manager digest; weeks locked; unfiled days marked Not filed | Every 15 min | timesheet scheduler |
| GST data requests raised for every GST client | 1st of the month | monthly data request |
| Partner pack for last month | 3rd of the month | partner packs |
| Leavers exited, login off; their work flagged for reassignment | Daily | people exits, scan |
| Client follow-ups (dependencies) reminded and flagged overdue | Hourly sweep | notifications scan |
| Notice reply and hearing due | Hourly sweep | notifications scan |
| Overdue invoices, with automatic e-mail reminders when the firm turns them on | Hourly sweep | notifications scan |
| UDIN window closing | Hourly sweep | notifications scan |
| DSC expiring (30 and 7 days) and DSC out past its return date | Hourly sweep | notifications scan |
| Engagement over its hours budget (budget warning %) | On time entry | timesheet |
| Recurring invoices | On schedule | billing |
| Client chase on a filing: e-mail, WhatsApp link, or copy text | When staff press it | filing workspace |

## Phase 1: built (branch feat/automations-a)

| # | Automation | Status | Done |
|---|---|---|---|
| AU-01 | Unrecorded filings nudged | Extend | Built |
| AU-02 | Late filing worked out from the filed date | Extend | Built |
| AU-03 | 6:30 pm "who did what today" for the MP and partners | New | Built |
| AU-04 | WhatsApp Web self-send everywhere, with the add-number pop-up | Extend | Built |
| AU-05 | Readiness check before each due date | New | Built |
| AU-06 | Client reminders that escalate | Extend | Built |
| AU-07 | KYC and engagement-letter expiry (DSC already done) | Extend | Built |
| AU-08 | Leave handover | New | Built |
| AU-09 | Weekly MP summary | New | Built |

### AU-01 Unrecorded filings nudged
- **Who gets it:** every morning, the preparer gets a list of filings that are past their due date and have no filing record. The wording is **"Filed? Record the filed date and ARN"**, not "overdue", because it is often filed already.
- **Escalation:** after 3 working days still unrecorded, the filing's manager is told as well. Unrecorded filings also appear in the 6:30 summary (AU-03).
- **Recorded late:** each filing record shows "recorded N days after filing" (`created_at` against `filed_on`). The Team work person page and the weekly MP summary count records entered more than 3 days late.
- **Done when:** the scan raises the nudge once a day per filing, the escalation fires once, and the unit tests and the e2e spec for the scan pass.

### AU-02 Late filing worked out from the filed date
- **On the record form:** when the filed date is after the statutory due date, the form shows "Filed N days late" (or "on time").
- **Pre-filled amounts:** the late fee and interest are filled in for staff to check:
  - GST uses the existing `indicativeLateCharges` (₹50/day, or ₹20 for a nil return).
  - TDS returns use section 234E (₹200/day, capped at the TDS amount).
  - For other forms the fields stay blank for staff to enter.
- **Partner told:** a record that shows a late filing tells the engagement partner once, with the days late and the amounts.
- **Never late by entry date:** a record entered late for an on-time filing is **not** late. It only counts under AU-01's "recorded late".
- **Done when:** the late days and amounts come from `filed_on`, the partner notice goes out once, and there are unit tests for the fee rules.

### AU-03 6:30 pm "who did what today"
- **When:** with the timesheet `dailyAt` reminder (default 18:30 IST), every working day.
- **Who gets it:** the MP and each partner. Each sees the people in their Team work scope: the MP everyone, a partner their reportees plus people on their clients.
- **One short line per person:**
  - tasks completed
  - filings recorded (client · form · period)
  - reviews done
  - hours logged today
  - timesheet submitted or not
  - on leave
- **Other partners' clients:** a partner sees that work as counts, with no client names.
- **People who did nothing:** they are listed at the end as "No work recorded today", so gaps stand out.
- **Unrecorded filings:** they are added from AU-01.
- **Delivery:** in-app bell, plus e-mail. Sent once per day per partner and logged like the timesheet reminders.
- **Done when:** the summary is built from the same scope rules as Team work, and the e2e checks that a partner sees no other partner's client names.

### AU-04 WhatsApp Web self-send everywhere
- **Desktop:** opens `https://web.whatsapp.com/send?phone=<digits>&text=<message>`. **Phone:** opens `https://wa.me/<digits>?text=<message>`.
- **No number:** a pop-up shows the message with **Copy**, and a field to add the client contact's WhatsApp number. Saving it stores the number on the client contact and opens WhatsApp straight away.
- **One shared component** for the existing filing chase, the ITR desk and invoice sending, and for every new client message in AU-06 and AU-07.
- **Logged:** each send is logged as today (channel `whatsapp`) once the employee confirms they sent it.
- **Done when:** all the existing WhatsApp buttons use the component, and there are web tests for desktop, phone and no number.

### AU-05 Readiness check before each due date
- **When:** 7 days and 2 days before a filing's statutory due date.
- **What it checks:**
  - Is the client's data received?
  - Is a preparer assigned?
  - Has work started?
- **If anything is missing:** the preparer and the manager get one message listing what is missing, with links to chase the client (AU-04) and to assign.
- **Done when:** it raises once per filing per checkpoint, skips filings already recorded, and has an e2e spec.

### AU-06 Client reminders that escalate
- **Day 0:** the firm's channel, as today (e-mail, WhatsApp or copy).
- **Day 3 with no reply:** a "Send WhatsApp reminder" to-do in the assignee's My Work, opening the AU-04 self-send in one click.
- **Day 5:** a "Call the client" to-do, with the contact's number.
- **When it stops:** once the data arrives. Each step shows in the chase history.
- **Done when:** the steps run from the existing client-dependency reminders, and there are unit tests for the timing plus an e2e spec.

### AU-07 KYC and engagement-letter expiry
- DSC expiry already exists. This adds the same 30-day and 7-day reminders for client KYC and engagement letters wherever they carry an expiry or renewal date.
- **Where the dates are missing:** the date fields and a register view are added.
- **Done when:** the reminders come from the hourly scan, sent once per band.
- **As built:** engagements carry a "letter valid until" date (new engagement form, engagement page). The hourly scan reminds the engagement's partner and manager 30 and 7 days before; KYC reviews (`next_review_on`) go to the client's partner, manager and last reviewer. The new **Registers → Engagement letters** page flags expiring, expired and missing dates, and a manager can renew in place.

### AU-08 Leave handover
- **When leave is approved (one day or more):** the person's manager gets a list of their tasks and filings due during the leave, with **Move work** (the existing move-work tool).
- **When the leave starts:** if anything is still unmoved, the manager is reminded once.
- **Done when:** the leave approval raises the list, the start-day reminder fires once, and there is an e2e spec.
- **As built:** a **Leave handover** card on Team work and on the leave approvals page lists each item and moves just those (move-work takes a list of task ids), leaving the person's other work with them. If the manager approves the leave themselves, they get no notice (the portal never notifies you of your own action); the card shows the same list straight after approving.

### AU-09 Weekly MP summary
- **When:** Monday 09:30 IST. **Who gets it:** the MP, and each partner for their own scope.
- **What it covers:**
  - Deadlines in the next 7 days not yet ready (AU-05)
  - Overdue and unrecorded filings
  - Filings recorded late
  - Last week's hours and utilisation
  - Invoices raised and collected
  - Unbilled time
  - New notices
- **Done when:** it is sent once per week per person and uses the same scope rules as AU-03.

## Phase 2: after Phase 1

| # | Automation | Status |
|---|---|---|
| AU-10 | New client sets itself up: returns and tasks from the client's details (GST type, TAN, company or LLP, turnover above the tax-audit limit) | Extend (check the applicability engine) |
| AU-11 | Filed means closed: once recorded, the task closes and the next period opens | Extend (check `filingLodged`) |
| AU-12 | Data requests every cycle, not just monthly GST: TDS quarterly, Form 16 and AIS for ITR, audit document lists (PBC) | Extend |
| AU-13 | Status message to the client after filing ("GSTR-3B for October filed, ARN …"), sent through AU-04 | New |
| AU-14 | New work assigned to the client's usual team | Extend (default reviewer exists) |
| AU-15 | Repeating work (monthly bookkeeping, payroll) from templates | Extend (check work sets) |
| AU-16 | Stuck work: in review more than 3 days, no progress for a week | New |
| AU-17 | Articleship: leave-limit warning, term-end reminders | Extend |
| AU-18 | Weekly utilisation to each partner (could fold into AU-09) | Extend |
| AU-19 | Invoice drafted for review when a filing or engagement is completed | New |
| AU-20 | Unbilled time reminder to the engagement partner | Extend |
| AU-21 | Clients' TDS on the firm's fees matched against 26AS | Extend (check firm TDS credits) |
| AU-22 | Client risk flags: repeated late data, unpaid fees, several notices in a year | New |
| AU-23 | Response task created as soon as a notice is logged | Extend |
| AU-24 | Audit document list (PBC) sent at planning; next year's file rolled forward after sign-off | Extend |
| AU-25 | Joiner checklist, yearly leave-balance reset, holiday calendar for the new year | Extend |

## Phase 3: for selling to other firms

| # | Automation | Status |
|---|---|---|
| AU-30 | A rule builder, where each firm sets its own "when this happens, do that" rules in place of the ones built for HSDG | New |

## Not doing

- The WhatsApp Business API (rule 1)
- Logging in to government portals to pull or file data (rule 3)
- AI features; these are a separate plan
