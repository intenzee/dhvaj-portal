/**
 * Automations (docs/automations-plan.md, AU-01 … AU-09).
 */

/** AU-03: one person's day, as the Managing Partner or a partner reads it. */
export interface DaySummaryPerson {
  employeeId: string;
  fullName: string;
  reportee: boolean;
  onLeave: boolean;
  /** Timesheet minutes logged for the day. */
  minutes: number;
  /** The day's timesheet status ('none' when nothing is saved). */
  timesheetStatus: string;
  /** Tasks completed on engagements the reader leads (titles below). */
  tasksDone: number;
  /** Tasks completed elsewhere: a count only. */
  tasksDoneOther: number;
  doneTitles: string[];
  reviewsDone: number;
  sentForReview: number;
  /** Filings recorded that day on engagements the reader leads. */
  filings: { client: string; form: string; periodKey: string | null; filedOn: string }[];
  /** Filings recorded elsewhere: a count only. */
  filingsOther: number;
}

/** AU-01: an open filing past its statutory date with no filing record. */
export interface UnrecordedFiling {
  instanceId: string;
  engagementId: string;
  client: string;
  form: string;
  periodKey: string | null;
  due: string;
  preparerId: string | null;
  preparerName: string | null;
}

export interface DaySummaryView {
  day: string;
  people: DaySummaryPerson[];
  unrecorded: UnrecordedFiling[];
  title: string;
  body: string;
}

/** AU-09: a week in numbers for the Managing Partner (the firm) or a partner. */
export interface WeekSummary {
  scope: 'all' | 'lead';
  people: number;
  minutes: number;
  expectedMinutes: number;
  tasksDone: number;
  filingsRecorded: number;
  filedLate: number;
  recordedLate: number;
  dueNextWeek: number;
  notReadyNextWeek: number;
  unrecorded: number;
  invoicesRaised: number;
  invoicedAmount: number;
  collectedAmount: number;
  unbilledMinutes: number;
  newNotices: number;
}

export interface WeekSummaryView {
  from: string;
  to: string;
  summary: WeekSummary;
  title: string;
  body: string;
}

const DAY_MS = 86_400_000;

/** Whole days from `from` to `to` (YYYY-MM-DD); negative when `to` is earlier. */
export function daysFrom(from: string, to: string): number {
  return Math.round((Date.parse(to.slice(0, 10)) - Date.parse(from.slice(0, 10))) / DAY_MS);
}

/**
 * AU-02: late filing, worked out from the date it was FILED — never from the
 * day someone recorded it in the portal. Indicative amounts for staff to check:
 *   · GST returns: ₹50 a day (₹20 for a nil return); interest 18% p.a. on the tax.
 *   · TDS / TCS statements: section 234E, ₹200 a day, at most the tax deducted.
 *   · Anything else: the days late only — staff enter the amounts.
 * Null when filed on or before the due date. Pure — tested.
 */
export function lateFiling(input: {
  stream: string | null;
  dueDate: string;
  filedOn: string;
  isNil?: boolean;
  taxPayable?: number | null;
  taxDeducted?: number | null;
}): { daysLate: number; lateFee: number | null; interest: number | null; basis: string } | null {
  const daysLate = daysFrom(input.dueDate, input.filedOn);
  if (!Number.isFinite(daysLate) || daysLate <= 0) return null;
  if (input.stream === 'gst') {
    const tax = input.taxPayable ?? null;
    return {
      daysLate,
      lateFee: daysLate * (input.isNil ? 20 : 50),
      interest:
        tax !== null && tax > 0 ? Math.round(((tax * 0.18 * daysLate) / 365) * 100) / 100 : null,
      basis: 'GST late fee ₹50/day (₹20 nil) and 18% interest',
    };
  }
  if (input.stream === 'tds' || input.stream === 'tcs') {
    const fee = daysLate * 200;
    const cap = input.taxDeducted ?? null;
    return {
      daysLate,
      lateFee: cap !== null && cap >= 0 ? Math.min(fee, cap) : fee,
      interest: null,
      basis: 'Section 234E: ₹200/day, at most the tax deducted',
    };
  }
  return { daysLate, lateFee: null, interest: null, basis: 'Days late only — enter the amounts' };
}

/** AU-01: "recorded 5 days after filing", or null when recorded within a day. */
export function recordingDelay(
  filedOn: string,
  recordedAt: string,
  istRecordedDay?: string,
): number | null {
  const recordedDay =
    istRecordedDay ?? new Date(Date.parse(recordedAt) + 5.5 * 3_600_000).toISOString().slice(0, 10);
  const d = daysFrom(filedOn, recordedDay);
  return d > 1 ? d : null;
}

/** A filing recorded more than this many days after it was filed counts as recorded late. */
export const RECORDED_LATE_DAYS = 3;

// ── AU-06: client reminders that escalate ──────────────────────────────────

/** A follow-up step on a filing waiting on the client. */
export type ClientFollowUpStep = 'whatsapp' | 'call';

/** Days after the first request: WhatsApp at 3, a call at 5. */
export const FOLLOW_UP_WHATSAPP_DAYS = 3;
export const FOLLOW_UP_CALL_DAYS = 5;

/**
 * The step a chase is due for, `requestDate` being its first open request:
 * none before day 3, WhatsApp on days 3–4, a call from day 5. Pure — tested;
 * `hsdg.client_chase_scan` works the same.
 */
export function followUpStepFor(requestDate: string, today: string): ClientFollowUpStep | null {
  const d = daysFrom(requestDate, today);
  if (d >= FOLLOW_UP_CALL_DAYS) return 'call';
  if (d >= FOLLOW_UP_WHATSAPP_DAYS) return 'whatsapp';
  return null;
}

/** GET /automations/follow-ups — one of the caller's open follow-ups (My Work). */
export interface ClientFollowUp {
  id: string;
  step: ClientFollowUpStep;
  instanceId: string;
  engagementId: string;
  entityId: string;
  client: string;
  form: string;
  periodKey: string | null;
  /** The first open request's date. */
  waitingSince: string;
  raisedAt: string;
  waitingOn: string | null;
  contactName: string | null;
  phone: string | null;
}

/** A step in a filing's chase history. */
export interface ClientFollowUpHistory {
  step: ClientFollowUpStep;
  raisedAt: string;
  assigneeName: string | null;
  doneAt: string | null;
  doneReason: 'data_received' | 'reminded' | 'called' | null;
}

// ── AU-07: KYC and engagement-letter expiry ─────────────────────────────────

/** Where a dated renewal stands: no date, past it, within 30 days, or fine. */
export type ExpiryState = 'missing' | 'expired' | 'expiring' | 'ok';

/** The days before a renewal date the reminders go out (as for a DSC). */
export const EXPIRY_NUDGE_DAYS = [30, 7] as const;

/** The state of a renewal date on `today`. Pure — tested. */
export function expiryState(date: string | null, today: string): ExpiryState {
  if (!date) return 'missing';
  const left = daysFrom(today, date);
  if (left < 0) return 'expired';
  if (left <= EXPIRY_NUDGE_DAYS[0]) return 'expiring';
  return 'ok';
}

/** GET /automations/engagement-letters — one open engagement's letter. */
export interface EngagementLetterRow {
  engagementId: string;
  engagementCode: string;
  engagementName: string | null;
  client: string;
  partnerName: string | null;
  reference: string | null;
  letterDate: string | null;
  validUntil: string | null;
  daysLeft: number | null;
  state: ExpiryState;
  version: number;
}

// ── AU-08: leave handover ───────────────────────────────────────────────────

/** One open task or filing due while its person is on leave. */
export interface LeaveHandoverItem {
  taskId: string;
  kind: 'task' | 'filing';
  title: string;
  client: string;
  dueOn: string;
  engagementId: string;
  instanceId: string | null;
  /** Whether the person on leave does it or reviews it. */
  role: 'doer' | 'reviewer';
}

/** GET /automations/leave-handovers — an approved leave and what falls due in it. */
export interface LeaveHandover {
  leaveId: string;
  employeeId: string;
  employeeName: string;
  leaveType: string;
  fromDay: string;
  toDay: string;
  days: number;
  items: LeaveHandoverItem[];
}

/** "22 Dec" or "22–24 Dec 2026" style span, from ISO days. Pure. */
export function leaveDays(from: string, to: string): string {
  const fmt = (d: string, withYear: boolean): string => {
    const [y, m, day] = d.split('-').map(Number) as [number, number, number];
    const mon = [
      'Jan',
      'Feb',
      'Mar',
      'Apr',
      'May',
      'Jun',
      'Jul',
      'Aug',
      'Sep',
      'Oct',
      'Nov',
      'Dec',
    ][m - 1];
    return `${day} ${mon}${withYear ? ` ${y}` : ''}`;
  };
  return from === to ? fmt(from, true) : `${fmt(from, false)} – ${fmt(to, true)}`;
}

/**
 * The manager's handover notice: on approval ("approved") or on the first day
 * of leave with work still not moved ("starting"). Pure — tested.
 */
export function leaveHandoverText(input: {
  when: 'approved' | 'starting';
  name: string;
  from: string;
  to: string;
  items: { title: string; client: string; dueOn: string }[] | number;
}): { title: string; body: string } {
  const span = leaveDays(input.from, input.to);
  const n = typeof input.items === 'number' ? input.items : input.items.length;
  const things = `${n} item${n === 1 ? '' : 's'}`;
  if (input.when === 'starting') {
    return {
      title: `${input.name} is on leave from today — ${things} still with them`,
      body: `${input.name} is away ${span} and ${things} due in those days ${n === 1 ? 'is' : 'are'} still theirs. Move ${n === 1 ? 'it' : 'them'} from Team work → Leave handover.`,
    };
  }
  const list = typeof input.items === 'number' ? [] : input.items.slice(0, 5);
  const more = n - list.length;
  return {
    title: `${input.name} is on leave ${span} — ${things} due`,
    body:
      `Due while ${input.name} is away: ` +
      list.map((i) => `${i.title} (${i.client}, ${leaveDays(i.dueOn, i.dueOn)})`).join('; ') +
      (more > 0 ? `; and ${more} more` : '') +
      '. Move them from Team work → Leave handover.',
  };
}
