import { BadRequestException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import {
  addDays,
  daysBetween,
  dayStatusFromLines,
  deriveBillingClass,
  isDayLockDue,
  isTsWeeklyOff,
  mergeTimesheetSettings,
  needsConvertOrWriteOff,
  tsDayStatus,
  type ActivityCode,
  type BillingClass,
  type EngagementBillingModel,
  type OneTimeCategory,
  type TimesheetLine,
  type TimesheetSettings,
  type TsDayStatus,
  type TsLineStatus,
  type WorkLocation,
} from '@hsdg/contracts';

/** Engagements no time goes on. */
export const CLOSED_ENGAGEMENT = ['closed', 'cancelled', 'declined', 'withdrawn', 'merged'];

const IST_OFFSET_MS = 330 * 60_000;

// ── Settings and masters ───────────────────────────────────────────────────

interface SettingsRow {
  standard_minutes: number;
  max_day_minutes: number;
  long_day_minutes: number;
  min_note_chars: number;
  back_date_days: number;
  saturday_working: boolean;
  lock_weekday: number;
  one_time_needs_approval: boolean;
  bill_approved_only: boolean;
  approval_sla_days: number;
  budget_warn_pct: number;
  reminders: Record<string, unknown>;
  kpi: Record<string, unknown>;
  go_live_on: string;
  updated_at: Date;
  updated_by_name: string | null;
}

export async function loadSettings(client: PoolClient): Promise<TimesheetSettings> {
  const { rows } = await client.query<SettingsRow>(
    `SELECT s.standard_minutes, s.max_day_minutes, s.long_day_minutes, s.min_note_chars,
            s.back_date_days, s.saturday_working, s.lock_weekday, s.one_time_needs_approval,
            s.bill_approved_only, s.approval_sla_days, s.budget_warn_pct, s.reminders, s.kpi,
            s.go_live_on::text, s.updated_at, hsdg.ts_name(s.updated_by_employee_id) AS updated_by_name
       FROM hsdg.timesheet_settings s
      LIMIT 1`,
  );
  const r = rows[0];
  if (!r) return mergeTimesheetSettings({}, '2000-01-01');
  return mergeTimesheetSettings(
    {
      standardMinutes: r.standard_minutes,
      maxDayMinutes: r.max_day_minutes,
      longDayMinutes: r.long_day_minutes,
      minNoteChars: r.min_note_chars,
      backDateDays: r.back_date_days,
      saturdayWorking: r.saturday_working,
      lockWeekday: r.lock_weekday,
      oneTimeNeedsApproval: r.one_time_needs_approval,
      billApprovedOnly: r.bill_approved_only,
      approvalSlaDays: r.approval_sla_days,
      budgetWarnPct: r.budget_warn_pct,
      reminders: r.reminders,
      kpi: r.kpi,
      updatedAt: r.updated_at.toISOString(),
      updatedByName: r.updated_by_name,
    },
    r.go_live_on,
  );
}

export async function loadActivities(client: PoolClient): Promise<Map<string, ActivityCode>> {
  const { rows } = await client.query<{
    code: string;
    name: string;
    billing_default: 'follow' | 'non_chargeable';
    applies_to: 'engagement' | 'one_time' | 'both';
    sort_order: number;
    active: boolean;
  }>(
    `SELECT code, name, billing_default, applies_to, sort_order, active
       FROM hsdg.timesheet_activity_codes ORDER BY sort_order, name`,
  );
  return new Map(
    rows.map((r) => [
      r.code,
      {
        code: r.code,
        name: r.name,
        billingDefault: r.billing_default,
        appliesTo: r.applies_to,
        sortOrder: r.sort_order,
        active: r.active,
      },
    ]),
  );
}

export function requireActivity(
  activities: Map<string, ActivityCode>,
  code: string,
  kind: 'engagement' | 'one_time',
): ActivityCode {
  const a = activities.get(code);
  if (!a || !a.active) throw new BadRequestException('Choose an activity from the list.');
  if (a.appliesTo !== 'both' && a.appliesTo !== kind) {
    throw new BadRequestException(
      kind === 'engagement'
        ? `"${a.name}" is for one-time tasks, not engagement work.`
        : `"${a.name}" is for engagement work, not one-time tasks.`,
    );
  }
  return a;
}

// ── People and the calendar ────────────────────────────────────────────────

export interface PersonRow {
  id: string;
  full_name: string;
  employee_code: string;
  grade_slug: string | null;
  grade_name: string | null;
  grade_id: string | null;
  office_id: string | null;
  office_code: string | null;
  reports_to_id: string | null;
  date_of_joining: string;
  date_of_exit: string | null;
}

/** People through hsdg.timesheet_people (only those whose timesheets the caller reads). */
export const PEOPLE_SELECT = `
  SELECT id, full_name, employee_code, grade_slug, grade_name, grade_id, office_id, office_code,
         reports_to_id, reports_to_name, date_of_joining::text, date_of_exit::text,
         employment_status, has_login
    FROM hsdg.timesheet_people($1::uuid[])`;

export interface PersonRowFull extends PersonRow {
  reports_to_name: string | null;
  employment_status: string;
  has_login: boolean;
}

export async function loadPerson(client: PoolClient, id: string): Promise<PersonRowFull | null> {
  const { rows } = await client.query<PersonRowFull>(PEOPLE_SELECT, [[id]]);
  return rows[0] ?? null;
}

/** Everyone the caller reads (ids null), or some of them. */
export async function loadPeople(
  client: PoolClient,
  ids: string[] | null,
): Promise<PersonRowFull[]> {
  const { rows } = await client.query<PersonRowFull>(`${PEOPLE_SELECT} ORDER BY full_name`, [ids]);
  return rows;
}

/** Holidays and approved leave over a range, for some people. */
export interface CalendarFacts {
  holidays: Map<string, string>;
  /** employee → day → full | half */
  leave: Map<string, Map<string, 'full' | 'half'>>;
}

export async function loadCalendar(
  client: PoolClient,
  from: string,
  to: string,
  employees: string[],
): Promise<CalendarFacts> {
  const { rows: hol } = await client.query<{ day: string; name: string }>(
    `SELECT holiday_on::text AS day, name FROM hsdg.firm_holidays
      WHERE holiday_on BETWEEN $1::date AND $2::date`,
    [from, to],
  );
  const leave = new Map<string, Map<string, 'full' | 'half'>>();
  if (employees.length) {
    const { rows } = await client.query<{
      employee_id: string;
      from_day: string;
      to_day: string;
      half: string | null;
    }>(
      `SELECT employee_id, from_day::text, to_day::text, half FROM hsdg.leave_requests
        WHERE employee_id = ANY ($1::uuid[]) AND status = 'approved'
          AND from_day <= $3::date AND to_day >= $2::date`,
      [employees, from, to],
    );
    for (const r of rows) {
      const m = leave.get(r.employee_id) ?? new Map<string, 'full' | 'half'>();
      for (const d of daysBetween(
        r.from_day < from ? from : r.from_day,
        r.to_day > to ? to : r.to_day,
      )) {
        // A full day wins over a half on the same day.
        if (m.get(d) !== 'full') m.set(d, r.half ? 'half' : 'full');
      }
      leave.set(r.employee_id, m);
    }
  }
  return { holidays: new Map(hol.map((h) => [h.day, h.name])), leave };
}

export interface DayKind {
  weeklyOff: boolean;
  holiday: string | null;
  leave: 'full' | 'half' | null;
  employed: boolean;
}

export function dayKindOf(
  day: string,
  person: Pick<PersonRow, 'id' | 'date_of_joining' | 'date_of_exit'>,
  cal: CalendarFacts,
  settings: Pick<TimesheetSettings, 'saturdayWorking'>,
): DayKind {
  return {
    weeklyOff: isTsWeeklyOff(day, settings.saturdayWorking),
    holiday: cal.holidays.get(day) ?? null,
    leave: cal.leave.get(person.id)?.get(day) ?? null,
    employed: day >= person.date_of_joining && (!person.date_of_exit || day <= person.date_of_exit),
  };
}

/** A day the person must file: employed, working, not a holiday or a full day's leave. */
export function isRequiredDay(k: DayKind): boolean {
  return k.employed && !k.weeklyOff && !k.holiday && k.leave !== 'full';
}

export interface HeaderRow {
  id: string;
  employee_id: string;
  work_day: string;
  status: TsLineStatus;
  total_minutes: number;
  shortfall_reason: string | null;
  long_day_note: string | null;
  submitted_at: Date | null;
  first_submitted_at: Date | null;
  approved_at: Date | null;
  returned_at: Date | null;
  locked_at: Date | null;
  not_filed: boolean;
  reopened_at: Date | null;
  version: number;
}

export const HEADER_COLUMNS = `id, employee_id, work_day::text, status, total_minutes,
  shortfall_reason, long_day_note, submitted_at, first_submitted_at, approved_at, returned_at,
  locked_at, not_filed, reopened_at, version`;

/** The status a day shows (see tsDayStatus). */
export function statusOfDay(input: {
  day: string;
  today: string;
  now: Date;
  settings: TimesheetSettings;
  kind: DayKind;
  header: HeaderRow | null;
  lineCount: number;
}): TsDayStatus {
  const h = input.header;
  return tsDayStatus({
    day: input.day,
    today: input.today,
    goLiveOn: input.settings.goLiveOn,
    employed: input.kind.employed,
    weeklyOff: input.kind.weeklyOff,
    holiday: !!input.kind.holiday,
    leave: input.kind.leave,
    stored: h
      ? {
          status: h.status,
          locked: !!h.locked_at,
          notFiled: h.not_filed,
          reopened: !!h.reopened_at,
        }
      : null,
    lineCount: input.lineCount,
    lockDue: isDayLockDue(input.day, input.now, input.settings.lockWeekday),
  });
}

/** IST today. */
export function istToday(now: Date = new Date()): string {
  return new Date(now.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

export function daysBackFrom(day: string, today: string): number {
  return Math.round((Date.parse(today) - Date.parse(day)) / 86_400_000);
}

/**
 * Can the person change this day now, and if not, why. A returned day is
 * open to fix even past the lock moment (the approver asked); a reopened one
 * until it is submitted again.
 */
export function editability(input: {
  day: string;
  today: string;
  now: Date;
  settings: TimesheetSettings;
  kind: DayKind;
  header: HeaderRow | null;
}): { editable: boolean; reason: string | null; canRequestReopen: boolean } {
  const { day, today, settings, header: h } = input;
  if (day > today) {
    return {
      editable: false,
      reason: 'A day still to come cannot be filled in.',
      canRequestReopen: false,
    };
  }
  if (day < settings.goLiveOn) {
    return {
      editable: false,
      reason: 'The timesheet starts on ' + settings.goLiveOn + '.',
      canRequestReopen: false,
    };
  }
  if (!input.kind.employed) {
    return { editable: false, reason: 'Not on the staff that day.', canRequestReopen: false };
  }
  if (h?.locked_at) {
    return {
      editable: false,
      reason: 'This week is locked. Ask a partner to reopen the day for a late change.',
      canRequestReopen: true,
    };
  }
  if (h && h.status === 'submitted') {
    return {
      editable: false,
      reason: 'Submitted — waiting for approval.',
      canRequestReopen: false,
    };
  }
  if (h && h.status === 'approved') {
    return { editable: false, reason: 'Approved.', canRequestReopen: true };
  }
  if (h?.status === 'returned' || h?.reopened_at) {
    return { editable: true, reason: null, canRequestReopen: false };
  }
  if (isDayLockDue(day, input.now, settings.lockWeekday)) {
    return {
      editable: false,
      reason: 'This week has locked. Ask a partner to reopen the day.',
      canRequestReopen: true,
    };
  }
  if (daysBackFrom(day, today) > settings.backDateDays) {
    return {
      editable: false,
      reason: `Days more than ${settings.backDateDays} days back need a reopen request.`,
      canRequestReopen: true,
    };
  }
  return { editable: true, reason: null, canRequestReopen: false };
}

// ── Lines ──────────────────────────────────────────────────────────────────

export interface LineRow {
  id: string;
  day_id: string;
  employee_id: string;
  employee_name: string;
  work_day: string;
  line_kind: 'engagement' | 'one_time';
  engagement_id: string | null;
  engagement_code: string | null;
  engagement_status: string | null;
  client_name: string | null;
  task_id: string | null;
  task_title: string | null;
  task_status: string | null;
  task_completed_day: string | null;
  one_time_task_id: string | null;
  one_time_title: string | null;
  one_time_category: OneTimeCategory | null;
  one_time_status: string | null;
  firm_category: string | null;
  activity_code: string;
  activity_name: string;
  minutes: number;
  location: WorkLocation;
  note: string | null;
  derived_class: BillingClass;
  billing_class: BillingClass;
  written_off: boolean;
  write_off_reason: string | null;
  status: TsLineStatus;
  approver_employee_id: string | null;
  approver_name: string | null;
  submitted_at: Date | null;
  reviewed_by_name: string | null;
  reviewed_at: Date | null;
  reviewer_comment: string | null;
  source: 'manual' | 'clock' | 'adopted';
  unplanned: boolean;
  comp_off: boolean;
  version: number;
  time_entry_id: string | null;
  internal_entry_id: string | null;
  return_count: number;
  billed: boolean;
}

export const LINE_SELECT = `
  SELECT l.id, l.day_id, l.employee_id, hsdg.ts_name(l.employee_id) AS employee_name, l.work_day::text,
         l.line_kind, l.engagement_id, eng.engagement_code, eng.status AS engagement_status,
         COALESCE(ent.legal_name, ocl.legal_name) AS client_name,
         l.task_id, t.title AS task_title, t.status AS task_status,
         (t.completed_at AT TIME ZONE 'Asia/Kolkata')::date::text AS task_completed_day,
         l.one_time_task_id, ot.title AS one_time_title, ot.category AS one_time_category,
         ot.status AS one_time_status, l.firm_category,
         l.activity_code, ac.name AS activity_name, l.minutes, l.location, l.note,
         l.derived_class, l.billing_class, l.written_off, l.write_off_reason, l.status,
         l.approver_employee_id, hsdg.ts_name(l.approver_employee_id) AS approver_name, l.submitted_at,
         hsdg.ts_name(l.reviewed_by_employee_id) AS reviewed_by_name, l.reviewed_at, l.reviewer_comment, l.source,
         l.unplanned, l.comp_off, l.version, l.time_entry_id, l.internal_entry_id,
         l.return_count,
         (l.time_entry_id IS NOT NULL AND EXISTS (
            SELECT 1 FROM hsdg.time_billings tb
             WHERE tb.time_entry_id = l.time_entry_id AND tb.released_at IS NULL)) AS billed
    FROM hsdg.timesheet_lines l
    JOIN hsdg.timesheet_activity_codes ac ON ac.code = l.activity_code
    LEFT JOIN hsdg.engagements eng ON eng.id = l.engagement_id
    LEFT JOIN hsdg.entities ent ON ent.id = eng.entity_id
    LEFT JOIN hsdg.tasks t ON t.id = l.task_id
    LEFT JOIN hsdg.one_time_tasks ot ON ot.id = l.one_time_task_id
    LEFT JOIN hsdg.entities ocl ON ocl.id = ot.entity_id`;

const FIRM_CATEGORY_LABEL: Record<string, string> = {
  internal_meeting: 'Internal meeting',
  training: 'Training',
  admin: 'Admin',
  travel: 'Travel',
  other: 'Firm work',
};

export function lineOf(r: LineRow, dayEditable: boolean): TimesheetLine {
  const open = r.status === 'draft' || r.status === 'returned';
  return {
    id: r.id,
    kind: r.line_kind,
    engagementId: r.engagement_id,
    engagementCode: r.engagement_code,
    clientName: r.client_name,
    taskId: r.task_id,
    taskTitle: r.task_title,
    oneTimeTaskId: r.one_time_task_id,
    oneTimeTitle:
      r.one_time_title ??
      (r.firm_category ? (FIRM_CATEGORY_LABEL[r.firm_category] ?? 'Firm work') : null),
    oneTimeCategory: r.one_time_category,
    activityCode: r.activity_code,
    activityName: r.activity_name,
    minutes: r.minutes,
    location: r.location,
    note: r.note,
    derivedClass: r.derived_class,
    billingClass: r.billing_class,
    writtenOff: r.written_off,
    writeOffReason: r.write_off_reason,
    status: r.status,
    approverEmployeeId: r.approver_employee_id,
    approverName: r.approver_name,
    reviewedByName: r.reviewed_by_name,
    reviewedAt: r.reviewed_at?.toISOString() ?? null,
    reviewerComment: r.reviewer_comment,
    source: r.source,
    unplanned: r.unplanned,
    compOff: r.comp_off,
    convertOrWriteOff: needsConvertOrWriteOff({
      kind: r.line_kind,
      oneTimeCategory: r.one_time_category,
      billingClass: r.billing_class,
    }),
    editable: dayEditable && open && !r.billed,
    hoursLocked: r.source === 'clock',
    version: r.version,
  };
}

// ── Billing class and the approver ────────────────────────────────────────

export async function engagementFacts(
  client: PoolClient,
  engagementId: string,
): Promise<{
  status: string;
  billing_model: EngagementBillingModel | null;
  engagement_manager_id: string | null;
  engagement_partner_id: string | null;
  engagement_code: string;
} | null> {
  const { rows } = await client.query(
    `SELECT status, billing_model, engagement_manager_id, engagement_partner_id, engagement_code
       FROM hsdg.engagements WHERE id = $1`,
    [engagementId],
  );
  return rows[0] ?? null;
}

/**
 * Who approves a line: the engagement's manager (else its partner) for
 * engagement work, the one-time task's approver (else the reporting manager)
 * for the rest — never the person themself; null: approved on submitting.
 */
export function approverFor(input: {
  employeeId: string;
  reportsTo: string | null;
  engagement?: { engagement_manager_id: string | null; engagement_partner_id: string | null };
  oneTimeApprover?: string | null;
}): string | null {
  const not = (id: string | null | undefined): string | null =>
    id && id !== input.employeeId ? id : null;
  if (input.engagement) {
    return (
      not(input.engagement.engagement_manager_id) ??
      not(input.engagement.engagement_partner_id) ??
      not(input.reportsTo)
    );
  }
  return not(input.oneTimeApprover) ?? not(input.reportsTo);
}

export function classFor(input: {
  kind: 'engagement' | 'one_time';
  billingModel?: EngagementBillingModel | null;
  activity: ActivityCode;
  oneTimeCategory?: OneTimeCategory | null;
  hasClient?: boolean;
}): BillingClass {
  return deriveBillingClass({
    kind: input.kind,
    billingModel: input.billingModel ?? null,
    activityDefault: input.activity.billingDefault,
    oneTimeCategory: input.oneTimeCategory ?? null,
    hasClient: input.hasClient ?? false,
  });
}

// ── The time rows behind lines ────────────────────────────────────────────

/** Where a logged row sits on its day: 9 am IST onwards (see attendance-days). */
export function windowFor(
  day: string,
  minutes: number,
  now: Date = new Date(),
): { startedAt: Date; endedAt: Date } {
  const dayStart = Date.parse(`${day}T00:00:00Z`) - IST_OFFSET_MS;
  let start = dayStart + 9 * 3_600_000;
  if (day === istToday(now)) {
    start = Math.max(dayStart + 60_000, Math.min(start, now.getTime() - minutes * 60_000));
  }
  return { startedAt: new Date(start), endedAt: new Date(start + minutes * 60_000) };
}

/** internal_time_entries.category for a one-time line. */
export function internalCategoryFor(category: OneTimeCategory | null, activity: string): string {
  if (activity === 'travel') return 'travel';
  if (category === 'training' || activity === 'training') return 'training';
  if (category === 'admin' || activity === 'admin') return 'admin';
  if (category === 'internal' || activity === 'internal') return 'internal_meeting';
  return 'other';
}

/** The activity a time row logged before the sheet reads as. */
export function activityForEntry(e: {
  entry_kind: string;
  category: string | null;
  task_activity: string | null;
}): string {
  if (e.task_activity) return e.task_activity;
  if (e.entry_kind === 'review') return 'review';
  switch (e.category) {
    case 'travel':
      return 'travel';
    case 'client_call':
    case 'client_meeting':
      return 'client_meeting';
    case 'training':
      return 'training';
    case 'internal_meeting':
      return 'internal';
    case 'admin':
      return 'admin';
    default:
      return 'fieldwork';
  }
}

export function weekDays(weekStart: string): string[] {
  return daysBetween(weekStart, addDays(weekStart, 6));
}

/** The header's status and total from its lines. */
export async function refreshDayHeader(client: PoolClient, dayId: string): Promise<void> {
  const { rows } = await client.query<{ status: TsLineStatus; minutes: number }>(
    `SELECT status, minutes FROM hsdg.timesheet_lines WHERE day_id = $1`,
    [dayId],
  );
  const status = dayStatusFromLines(rows.map((r) => r.status));
  const total = rows.reduce((s, r) => s + r.minutes, 0);
  await client.query(
    `UPDATE hsdg.timesheet_days
        SET status = $2, total_minutes = $3,
            approved_at = CASE WHEN $2 = 'approved' THEN COALESCE(approved_at, now()) ELSE NULL END,
            returned_at = CASE WHEN $2 = 'returned' THEN now() ELSE returned_at END,
            version = version + 1
      WHERE id = $1`,
    [dayId, status, total],
  );
}
