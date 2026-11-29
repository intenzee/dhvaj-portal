/**
 * Timesheet (ERP Timesheet Module Design). One sheet a person a working day;
 * each line is a piece of work on an engagement task or a one-time task, in
 * quarter hours, with an activity, a place and a note. Lines are approved one
 * by one; a week locks once it is past; a late change needs a partner's
 * reopen. Only approved hours count in performance and billing.
 *
 * The lines' hours also live in the time the rest of the portal reads (an
 * engagement's time, attendance, billing), so nothing there is counted twice.
 */
import type { WorkLocation } from './attendance';

// ── Statuses ──────────────────────────────────────────────────────────────

export const TS_LINE_STATUS = {
  draft: 'draft',
  submitted: 'submitted',
  approved: 'approved',
  returned: 'returned',
} as const;
export type TsLineStatus = (typeof TS_LINE_STATUS)[keyof typeof TS_LINE_STATUS];
export const TS_LINE_STATUSES: TsLineStatus[] = Object.values(TS_LINE_STATUS);
export const TS_LINE_STATUS_LABEL: Record<TsLineStatus, string> = {
  draft: 'Draft',
  submitted: 'Submitted',
  approved: 'Approved',
  returned: 'Returned',
};

/** A day as it is shown: the stored status, or what the calendar makes it. */
export const TS_DAY_STATUS = {
  missing: 'missing',
  draft: 'draft',
  submitted: 'submitted',
  approved: 'approved',
  returned: 'returned',
  locked: 'locked',
  notFiled: 'not_filed',
  holiday: 'holiday',
  leave: 'leave',
  weeklyOff: 'weekly_off',
  future: 'future',
  notRequired: 'not_required',
} as const;
export type TsDayStatus = (typeof TS_DAY_STATUS)[keyof typeof TS_DAY_STATUS];
export const TS_DAY_STATUS_LABEL: Record<TsDayStatus, string> = {
  missing: 'Missing',
  draft: 'Draft',
  submitted: 'Submitted',
  approved: 'Approved',
  returned: 'Returned',
  locked: 'Locked',
  not_filed: 'Not filed',
  holiday: 'Holiday',
  leave: 'Leave',
  weekly_off: 'Weekly off',
  future: 'Upcoming',
  not_required: '—',
};
/** One letter a day for the filing grid (R1) and its export. */
export const TS_DAY_STATUS_CODE: Record<TsDayStatus, string> = {
  missing: 'M',
  draft: 'D',
  submitted: 'S',
  approved: 'A',
  returned: 'R',
  locked: 'L',
  not_filed: 'NF',
  holiday: 'H',
  leave: 'LV',
  weekly_off: 'WO',
  future: '',
  not_required: '',
};
/** Days still owed by the person (reminders, defaulters). */
export const TS_OWED_STATUSES: readonly TsDayStatus[] = [
  'missing',
  'draft',
  'returned',
  'not_filed',
];

// ── Billing classes ───────────────────────────────────────────────────────

export const BILLING_CLASS = {
  billable: 'billable',
  chargeable: 'chargeable',
  nonChargeable: 'non_chargeable',
} as const;
export type BillingClass = (typeof BILLING_CLASS)[keyof typeof BILLING_CLASS];
export const BILLING_CLASSES: BillingClass[] = Object.values(BILLING_CLASS);
export const BILLING_CLASS_LABEL: Record<BillingClass, string> = {
  billable: 'Billable',
  chargeable: 'Chargeable',
  non_chargeable: 'Non-chargeable',
};
/** Billable and chargeable count in utilisation; only billable goes to an invoice. */
export const UTILISED_CLASSES: readonly BillingClass[] = ['billable', 'chargeable'];

/** engagements.billing_model. */
export type EngagementBillingModel =
  'fixed_fee' | 'time_and_material' | 'retainer' | 'milestone' | 'pro_bono' | 'not_billed';

export const ONE_TIME_CATEGORY = {
  internal: 'internal',
  admin: 'admin',
  training: 'training',
  businessDevelopment: 'business_development',
  firmWork: 'firm_work',
  clientAdHoc: 'client_ad_hoc',
} as const;
export type OneTimeCategory = (typeof ONE_TIME_CATEGORY)[keyof typeof ONE_TIME_CATEGORY];
export const ONE_TIME_CATEGORIES: OneTimeCategory[] = Object.values(ONE_TIME_CATEGORY);
export const ONE_TIME_CATEGORY_LABEL: Record<OneTimeCategory, string> = {
  internal: 'Internal',
  admin: 'Admin',
  training: 'Training',
  business_development: 'Business development',
  firm_work: 'Firm work',
  client_ad_hoc: 'Client ad hoc',
};

export interface BillingClassInput {
  kind: 'engagement' | 'one_time';
  /** The engagement's billing model (engagement lines). */
  billingModel?: EngagementBillingModel | null;
  /** The activity's default: 'follow' the engagement, or never client time. */
  activityDefault: 'follow' | 'non_chargeable';
  /** One-time lines. */
  oneTimeCategory?: OneTimeCategory | null;
  /** A one-time task tagged to a client. */
  hasClient?: boolean;
}

/**
 * The billing class, in the design's order: the engagement's billing type,
 * then the activity's default, then the one-time category. The approver's
 * write-off comes on top (non-chargeable, with a reason). Pure — tested.
 */
export function deriveBillingClass(i: BillingClassInput): BillingClass {
  if (i.activityDefault === 'non_chargeable') return 'non_chargeable';
  if (i.kind === 'one_time') {
    return i.oneTimeCategory === 'client_ad_hoc' && i.hasClient ? 'billable' : 'non_chargeable';
  }
  switch (i.billingModel) {
    case 'time_and_material':
      return 'billable';
    case 'pro_bono':
    case 'not_billed':
      return 'non_chargeable';
    // Fixed fee, retainer, milestone — and an engagement with no model yet.
    default:
      return 'chargeable';
  }
}

/** A client ad hoc line with a client: to be put on an engagement or written off. */
export function needsConvertOrWriteOff(l: {
  kind: 'engagement' | 'one_time';
  oneTimeCategory?: OneTimeCategory | null;
  billingClass: BillingClass;
}): boolean {
  return (
    l.kind === 'one_time' && l.oneTimeCategory === 'client_ad_hoc' && l.billingClass === 'billable'
  );
}

// ── Settings ──────────────────────────────────────────────────────────────

/** "HH:MM", 24-hour, IST. */
export type IstTime = string;

export interface TimesheetReminderSettings {
  enabled: boolean;
  /** Today not submitted (employee, in the bell). */
  dailyAt: IstTime;
  /** Yesterday still missing (employee, bell + e-mail). */
  nextDayAt: IstTime;
  /** Monday: last week's missing days (employee), and the team digest (reporting manager). */
  weeklyAt: IstTime;
  /** Wednesday: last week still incomplete (employee, manager copied). */
  escalationAt: IstTime;
  /** Friday: last week still incomplete (partners, by branch). */
  partnerDigestAt: IstTime;
  /** Daily: lines waiting more than the approval days (approver). */
  approverAt: IstTime;
}

export interface KpiSetting {
  weight: number;
  /** A ratio, 0–1 (return rate: the most that is fine). */
  target: number;
}

export const KPI_KEYS = [
  'filing',
  'utilisation',
  'budget',
  'on_time',
  'return_rate',
  'realisation',
  'rating',
] as const;
export type KpiKey = (typeof KPI_KEYS)[number];
export const KPI_LABEL: Record<KpiKey, string> = {
  filing: 'Filing compliance',
  utilisation: 'Utilisation',
  budget: 'Budget adherence',
  on_time: 'On-time completion',
  return_rate: 'Return rate',
  realisation: 'Realisation',
  rating: 'Manager rating',
};

export interface TimesheetKpiSettings {
  weights: Record<KpiKey, number>;
  targets: Omit<Record<KpiKey, number>, 'utilisation'>;
  /** Utilisation target by grade slug (article, senior, manager…); `default` otherwise. */
  utilisationTargets: Record<string, number>;
}

export interface TimesheetSettings {
  standardMinutes: number;
  maxDayMinutes: number;
  longDayMinutes: number;
  minNoteChars: number;
  backDateDays: number;
  saturdayWorking: boolean;
  /** ISO weekday (1 = Monday … 7 = Sunday) the last week locks on, at 23:59 IST. */
  lockWeekday: number;
  oneTimeNeedsApproval: boolean;
  billApprovedOnly: boolean;
  approvalSlaDays: number;
  budgetWarnPct: number;
  goLiveOn: string;
  reminders: TimesheetReminderSettings;
  kpi: TimesheetKpiSettings;
  updatedAt?: string;
  updatedByName?: string | null;
}

export const DEFAULT_TIMESHEET_REMINDERS: TimesheetReminderSettings = {
  enabled: true,
  dailyAt: '18:30',
  nextDayAt: '10:30',
  weeklyAt: '10:00',
  escalationAt: '10:00',
  partnerDigestAt: '10:00',
  approverAt: '11:00',
};

export const DEFAULT_TIMESHEET_KPI: TimesheetKpiSettings = {
  weights: {
    filing: 20,
    utilisation: 25,
    budget: 20,
    on_time: 15,
    return_rate: 10,
    realisation: 10,
    rating: 0,
  },
  targets: {
    filing: 0.95,
    budget: 0.85,
    on_time: 0.9,
    return_rate: 0.05,
    realisation: 0.8,
    rating: 0.8,
  },
  utilisationTargets: {
    article: 0.75,
    staff: 0.75,
    senior: 0.7,
    manager: 0.55,
    partner: 0.4,
    default: 0.7,
  },
};

export const DEFAULT_TIMESHEET_SETTINGS: Omit<TimesheetSettings, 'goLiveOn'> = {
  standardMinutes: 480,
  maxDayMinutes: 960,
  longDayMinutes: 720,
  minNoteChars: 10,
  backDateDays: 7,
  saturdayWorking: true,
  lockWeekday: 3,
  oneTimeNeedsApproval: true,
  billApprovedOnly: true,
  approvalSlaDays: 2,
  budgetWarnPct: 80,
  reminders: DEFAULT_TIMESHEET_REMINDERS,
  kpi: DEFAULT_TIMESHEET_KPI,
};

export type UpdateTimesheetSettingsInput = Partial<
  Omit<TimesheetSettings, 'reminders' | 'kpi' | 'updatedAt' | 'updatedByName'>
> & {
  reminders?: Partial<TimesheetReminderSettings>;
  kpi?: {
    weights?: Partial<Record<KpiKey, number>>;
    targets?: Partial<TimesheetKpiSettings['targets']>;
    utilisationTargets?: Record<string, number>;
  };
};

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/**
 * Stored settings (jsonb partly) over the defaults: anything missing or
 * malformed falls back. Pure — tested.
 */
export function mergeTimesheetSettings(
  stored: Partial<Omit<TimesheetSettings, 'reminders' | 'kpi'>> & {
    reminders?: Record<string, unknown> | null;
    kpi?: Record<string, unknown> | null;
  },
  goLiveOn: string,
): TimesheetSettings {
  const d = DEFAULT_TIMESHEET_SETTINGS;
  const r = (stored.reminders ?? {}) as Record<string, unknown>;
  const reminders = { ...d.reminders };
  for (const k of Object.keys(reminders) as (keyof TimesheetReminderSettings)[]) {
    const v = r[k];
    if (k === 'enabled') {
      if (typeof v === 'boolean') reminders.enabled = v;
    } else if (typeof v === 'string' && TIME.test(v)) {
      reminders[k] = v;
    }
  }
  const k = (stored.kpi ?? {}) as {
    weights?: Record<string, unknown>;
    targets?: Record<string, unknown>;
    utilisationTargets?: Record<string, unknown>;
  };
  const num = (v: unknown, lo: number, hi: number): number | null =>
    typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi ? v : null;
  const weights = { ...d.kpi.weights };
  for (const key of KPI_KEYS) {
    const v = num(k.weights?.[key], 0, 100);
    if (v !== null) weights[key] = v;
  }
  const targets = { ...d.kpi.targets };
  for (const key of Object.keys(targets) as (keyof typeof targets)[]) {
    const v = num(k.targets?.[key], 0, 1);
    if (v !== null && v > 0) targets[key] = v;
  }
  const utilisationTargets = { ...d.kpi.utilisationTargets };
  for (const [g, v] of Object.entries(k.utilisationTargets ?? {})) {
    const n = num(v, 0.05, 1);
    if (n !== null && /^[a-z][a-z0-9_]{0,40}$/.test(g)) utilisationTargets[g] = n;
  }
  return {
    standardMinutes: stored.standardMinutes ?? d.standardMinutes,
    maxDayMinutes: stored.maxDayMinutes ?? d.maxDayMinutes,
    longDayMinutes: stored.longDayMinutes ?? d.longDayMinutes,
    minNoteChars: stored.minNoteChars ?? d.minNoteChars,
    backDateDays: stored.backDateDays ?? d.backDateDays,
    saturdayWorking: stored.saturdayWorking ?? d.saturdayWorking,
    lockWeekday: stored.lockWeekday ?? d.lockWeekday,
    oneTimeNeedsApproval: stored.oneTimeNeedsApproval ?? d.oneTimeNeedsApproval,
    billApprovedOnly: stored.billApprovedOnly ?? d.billApprovedOnly,
    approvalSlaDays: stored.approvalSlaDays ?? d.approvalSlaDays,
    budgetWarnPct: stored.budgetWarnPct ?? d.budgetWarnPct,
    goLiveOn,
    reminders,
    kpi: { weights, targets, utilisationTargets },
    ...(stored.updatedAt ? { updatedAt: stored.updatedAt } : {}),
    ...(stored.updatedByName !== undefined ? { updatedByName: stored.updatedByName } : {}),
  };
}

// ── Masters ───────────────────────────────────────────────────────────────

export interface ActivityCode {
  code: string;
  name: string;
  billingDefault: 'follow' | 'non_chargeable';
  appliesTo: 'engagement' | 'one_time' | 'both';
  sortOrder: number;
  active: boolean;
}

/** The settings page: the settings, the activity codes, and whether you may change them. */
export interface TimesheetSettingsView {
  settings: TimesheetSettings;
  activities: ActivityCode[];
  canEdit: boolean;
}

export interface UpsertActivityCodeInput {
  code: string;
  name: string;
  billingDefault: 'follow' | 'non_chargeable';
  appliesTo: 'engagement' | 'one_time' | 'both';
  sortOrder?: number;
  active?: boolean;
}

export interface OneTimeTask {
  id: string;
  employeeId: string;
  title: string;
  category: OneTimeCategory;
  entityId: string | null;
  clientName: string | null;
  approverEmployeeId: string | null;
  approverName: string | null;
  dueDate: string | null;
  status: 'open' | 'closed';
  /** Approved and pending minutes logged on it. */
  loggedMinutes: number;
  createdAt: string;
}

export interface CreateOneTimeTaskInput {
  title: string;
  category: OneTimeCategory;
  entityId?: string | null;
  approverEmployeeId?: string | null;
  dueDate?: string | null;
}

// ── A day ─────────────────────────────────────────────────────────────────

export interface TimesheetLine {
  id: string;
  kind: 'engagement' | 'one_time';
  engagementId: string | null;
  engagementCode: string | null;
  clientName: string | null;
  taskId: string | null;
  taskTitle: string | null;
  oneTimeTaskId: string | null;
  oneTimeTitle: string | null;
  oneTimeCategory: OneTimeCategory | null;
  activityCode: string;
  activityName: string;
  minutes: number;
  location: WorkLocation;
  note: string | null;
  derivedClass: BillingClass;
  billingClass: BillingClass;
  writtenOff: boolean;
  writeOffReason: string | null;
  status: TsLineStatus;
  approverEmployeeId: string | null;
  approverName: string | null;
  reviewedByName: string | null;
  reviewedAt: string | null;
  reviewerComment: string | null;
  source: 'manual' | 'clock' | 'adopted';
  unplanned: boolean;
  compOff: boolean;
  /** Client ad hoc with a client: to be put on an engagement or written off. */
  convertOrWriteOff: boolean;
  /** You can change or remove it now. */
  editable: boolean;
  /** A task clock's hours: changed from the task, not here. */
  hoursLocked: boolean;
  version: number;
}

/** Leave and holidays, filled in for you; non-billable. */
export interface TimesheetAutoLine {
  kind: 'leave' | 'holiday';
  label: string;
  minutes: number;
}

export interface TimesheetCheck {
  code: string;
  message: string;
}

export interface TimesheetDayView {
  employeeId: string;
  employeeName: string;
  day: string;
  status: TsDayStatus;
  /** Working day, holiday, leave, weekly off. */
  dayType: 'working' | 'holiday' | 'leave' | 'half_leave' | 'weekly_off';
  holidayName: string | null;
  standardMinutes: number;
  /** Lines plus leave filled in. */
  totalMinutes: number;
  lines: TimesheetLine[];
  autoLines: TimesheetAutoLine[];
  shortfallReason: string | null;
  longDayNote: string | null;
  submittedAt: string | null;
  approvedAt: string | null;
  lockedAt: string | null;
  reopenedAt: string | null;
  /** You can add, change and submit. */
  editable: boolean;
  /** Why not, when it is not. */
  lockedReason: string | null;
  /** Can ask a partner to reopen it. */
  canRequestReopen: boolean;
  pendingReopen: boolean;
  /** Must fix before submitting. */
  blocks: TimesheetCheck[];
  /** Worth a look; a short day needs a reason. */
  warnings: TimesheetCheck[];
  /** A clock is running today — stop it before submitting. */
  clockRunning: boolean;
}

export interface AddTimesheetLineInput {
  kind: 'engagement' | 'one_time';
  engagementId?: string;
  taskId?: string | null;
  oneTimeTaskId?: string;
  activityCode: string;
  minutes: number;
  location: WorkLocation;
  note: string;
  /** Add to the line already there for the same task and activity. */
  merge?: boolean;
}

export interface UpdateTimesheetLineInput {
  activityCode?: string;
  minutes?: number;
  location?: WorkLocation;
  note?: string;
  version: number;
}

export interface SubmitDayInput {
  shortfallReason?: string | null;
  longDayNote?: string | null;
}

export interface CopyDayInput {
  /** The day to copy from (default: the last working day with lines). */
  fromDay?: string;
}

/** The week grid: a row a task, a cell a day. */
export interface WeekGridRow {
  key: string;
  kind: 'engagement' | 'one_time';
  engagementId: string | null;
  taskId: string | null;
  oneTimeTaskId: string | null;
  label: string;
  sublabel: string | null;
  activityCode: string;
  /** Day → minutes (only this row's activity). */
  cells: Record<string, number>;
  /** Day → the line behind the cell, when there is one. */
  lineIds: Record<string, string>;
  note: string | null;
  location: WorkLocation;
}

export interface WeekGrid {
  weekStart: string;
  days: { day: string; status: TsDayStatus; totalMinutes: number; editable: boolean }[];
  rows: WeekGridRow[];
  standardMinutes: number;
}

export interface SaveWeekCellInput {
  day: string;
  kind: 'engagement' | 'one_time';
  engagementId?: string;
  taskId?: string | null;
  oneTimeTaskId?: string;
  activityCode: string;
  minutes: number;
  location: WorkLocation;
  note: string;
}

// ── My tasks ──────────────────────────────────────────────────────────────

export interface MyTaskItem {
  kind: 'engagement' | 'one_time';
  engagementId: string | null;
  engagementCode: string | null;
  clientName: string | null;
  taskId: string | null;
  oneTimeTaskId: string | null;
  title: string;
  dueDate: string | null;
  overdue: boolean;
  activityCode: string | null;
  budgetMinutes: number | null;
  loggedMinutes: number;
  category: OneTimeCategory | null;
}

export interface PickTimesheetEngagement {
  engagementId: string;
  engagementCode: string;
  clientName: string;
  title: string;
  officeCode: string | null;
  /** You are on the team (else the manager is told you logged here). */
  onTeam: boolean;
}

export interface PickTimesheetTask {
  id: string;
  title: string;
  dueDate: string | null;
  mine: boolean;
  activityCode: string | null;
  budgetMinutes: number | null;
  loggedMinutes: number;
}

// ── Approvals and reopening ───────────────────────────────────────────────

export interface ApprovalLine extends TimesheetLine {
  employeeId: string;
  employeeName: string;
  day: string;
  submittedAt: string | null;
  /** Days it has waited. */
  ageDays: number;
  /** You may approve / return it: its approver, or a partner overriding. HR only reads. */
  canReview: boolean;
}

export interface ApprovalInbox {
  lines: ApprovalLine[];
  /** Lately decided by you. */
  recent: ApprovalLine[];
  reopenRequests: ReopenRequest[];
  /** Sees everyone's lines and requests (partners, HR, the administrator). */
  canSeeAll: boolean;
  /** Overrides approvers and decides reopen requests (partners, the Managing Partner). */
  canDecideReopens: boolean;
}

export interface LineDecision {
  lineId: string;
  action: 'approve' | 'return';
  comment?: string;
  /** Approve as non-chargeable (write-off), with the reason. */
  writeOffReason?: string;
}

export interface ReviewLinesInput {
  decisions: LineDecision[];
}

export interface ReviewLinesResult {
  approved: number;
  returned: number;
  skipped: { lineId: string; reason: string }[];
}

export interface ReopenRequest {
  id: string;
  employeeId: string;
  employeeName: string;
  day: string;
  reason: string;
  status: 'pending' | 'approved' | 'rejected' | 'cancelled';
  decidedByName: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
  createdAt: string;
}

export interface RequestReopenInput {
  reason: string;
}

export interface DecideReopenInput {
  approve: boolean;
  note?: string;
}

export interface ConvertLineInput {
  engagementId: string;
  taskId?: string | null;
}

// ── Budgets ───────────────────────────────────────────────────────────────

export interface SetBudgetInput {
  /** Hours; null clears it. */
  budgetHours: number | null;
  activityCode?: string | null;
}

export interface EngagementBudgetTask {
  taskId: string;
  title: string;
  assigneeName: string | null;
  status: string;
  dueDate: string | null;
  activityCode: string | null;
  budgetMinutes: number | null;
  approvedMinutes: number;
  pendingMinutes: number;
  level: BudgetLevel;
}

export interface EngagementBudget {
  engagementId: string;
  /** The engagement's service (its type), to offer that service's task templates first. */
  serviceId: string | null;
  /** When it starts (template due dates count from here; today when not set). */
  startDate: string | null;
  budgetMinutes: number | null;
  approvedMinutes: number;
  pendingMinutes: number;
  level: BudgetLevel;
  tasks: EngagementBudgetTask[];
  canEdit: boolean;
}

export type BudgetLevel = 'none' | 'ok' | 'warn' | 'over';

/** Against the budget: none set, within, past the warning share, over. Pure — tested. */
export function budgetLevel(
  usedMinutes: number,
  budgetMinutes: number | null | undefined,
  warnPct: number,
): BudgetLevel {
  if (!budgetMinutes || budgetMinutes <= 0) return 'none';
  if (usedMinutes > budgetMinutes) return 'over';
  if (usedMinutes >= (budgetMinutes * warnPct) / 100) return 'warn';
  return 'ok';
}

// ── Task templates (engagement setup) ─────────────────────────────────────

export interface TaskTemplateItem {
  title: string;
  activityCode: string | null;
  budgetMinutes: number | null;
  /** Due this many days after the engagement starts; null: no due date. */
  dueAfterDays: number | null;
}

export interface TaskTemplate {
  id: string;
  serviceId: string | null;
  serviceName: string | null;
  name: string;
  active: boolean;
  items: TaskTemplateItem[];
  totalMinutes: number;
  updatedAt: string;
  updatedByName: string | null;
}

export interface TaskTemplatesView {
  templates: TaskTemplate[];
  /** Services to tie a template to. */
  services: { id: string; name: string; lineName: string | null }[];
  canEdit: boolean;
}

export interface UpsertTaskTemplateInput {
  /** Absent: a new template. */
  id?: string;
  serviceId: string | null;
  name: string;
  active?: boolean;
  items: { title: string; activityCode?: string | null; budgetHours?: number | null; dueAfterDays?: number | null }[];
}

export interface ApplyTaskTemplateInput {
  templateId: string;
  /** Who the new tasks go to; none: unassigned. */
  assigneeEmployeeId?: string | null;
}

export interface ApplyTaskTemplateResult {
  created: number;
  /** Titles already open on the engagement, left alone. */
  skipped: string[];
  budget: EngagementBudget;
}

/** "YYYY-MM-DD" + n days. */
function plusDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/**
 * The tasks a template adds to an engagement: due dates from its start (or
 * today), titles already open on it skipped (case and spaces aside). Pure — tested.
 */
export function planTemplateTasks(
  items: readonly TaskTemplateItem[],
  start: string,
  openTitles: readonly string[],
): { add: (TaskTemplateItem & { dueDate: string | null })[]; skipped: string[] } {
  const key = (t: string) => t.trim().replace(/\s+/g, ' ').toLowerCase();
  const open = new Set(openTitles.map(key));
  const add: (TaskTemplateItem & { dueDate: string | null })[] = [];
  const skipped: string[] = [];
  for (const i of items) {
    const k = key(i.title);
    if (!k) continue;
    if (open.has(k)) {
      skipped.push(i.title.trim());
      continue;
    }
    open.add(k);
    add.push({ ...i, dueDate: i.dueAfterDays == null ? null : plusDays(start, i.dueAfterDays) });
  }
  return { add, skipped };
}

// ── Team calendar ─────────────────────────────────────────────────────────

export interface TeamCalendarPerson {
  employeeId: string;
  employeeName: string;
  employeeCode: string;
  officeCode: string | null;
  gradeName: string | null;
  days: { day: string; status: TsDayStatus; minutes: number }[];
  owed: number;
}

export interface TeamCalendar {
  from: string;
  to: string;
  days: string[];
  people: TeamCalendarPerson[];
}

// ── Reports ───────────────────────────────────────────────────────────────

export const TS_REPORTS = [
  {
    code: 'R1',
    title: 'Daily filing status',
    phase: 1,
    about: 'Who filed which day: a grid of people and days.',
  },
  {
    code: 'R2',
    title: 'Weekly defaulters',
    phase: 1,
    about: 'People with days missing in each week, with the dates.',
  },
  {
    code: 'R3',
    title: 'Filing timeliness',
    phase: 2,
    about: 'How soon after the day each person submits.',
  },
  {
    code: 'R4',
    title: 'Pending approvals',
    phase: 2,
    about: 'Lines waiting for review, by approver and age.',
  },
  {
    code: 'R5',
    title: 'Employee hours summary',
    phase: 1,
    about: 'Hours by billing class, approved and pending, against the standard.',
  },
  {
    code: 'R6',
    title: 'Utilisation',
    phase: 2,
    about: 'Billable and chargeable hours over available hours, against target.',
  },
  { code: 'R7', title: 'Activity mix', phase: 2, about: 'Where the hours went, by activity.' },
  { code: 'R8', title: 'Scorecard', phase: 3, about: 'The six KPIs, weighted, with the band.' },
  {
    code: 'R9',
    title: 'Engagement budget vs actual',
    phase: 1,
    about: 'Approved hours against each engagement’s budget.',
  },
  {
    code: 'R10',
    title: 'Team contribution',
    phase: 2,
    about: 'Who worked how much on each engagement.',
  },
  {
    code: 'R11',
    title: 'Profitability & realisation',
    phase: 3,
    about: 'Cost and standard value of the time against what was billed.',
  },
  {
    code: 'R12',
    title: 'Client-wise hours',
    phase: 3,
    about: 'Hours by client and billing class.',
  },
  {
    code: 'R13',
    title: 'Overdue tasks',
    phase: 2,
    about: 'Open tasks past their due date, with hours and budget.',
  },
  { code: 'R14', title: 'Firm dashboard', phase: 3, about: 'The firm at a glance, by branch.' },
] as const;
export type TsReportCode = (typeof TS_REPORTS)[number]['code'];
export const TS_REPORT_CODES: TsReportCode[] = TS_REPORTS.map((r) => r.code);

export interface TsReportFilters {
  from: string;
  to: string;
  officeId?: string;
  employeeId?: string;
  gradeId?: string;
  partnerId?: string;
  entityId?: string;
  engagementType?: string;
}

export type TsReportCell = string | number | null;

export interface TsReportColumn {
  key: string;
  label: string;
  kind: 'text' | 'hours' | 'number' | 'percent' | 'money' | 'status' | 'date';
}

export interface TsReport {
  code: TsReportCode;
  title: string;
  from: string;
  to: string;
  columns: TsReportColumn[];
  rows: Record<string, TsReportCell>[];
  /** A totals row, when the report has one. */
  totals?: Record<string, TsReportCell>;
  /** Headline numbers (the firm dashboard). */
  tiles?: { label: string; value: TsReportCell; kind: TsReportColumn['kind'] }[];
  note?: string;
}

// ── Scorecard ─────────────────────────────────────────────────────────────

export interface KpiResult {
  key: KpiKey;
  label: string;
  /** Ratio 0–1+ ; null when there was nothing to measure. */
  actual: number | null;
  target: number;
  weight: number;
  /** Weighted points (re-scaled when a KPI had nothing to measure). */
  score: number | null;
}

export type ScoreBand = 'outstanding' | 'meets' | 'needs_improvement' | 'review';
export const SCORE_BAND_LABEL: Record<ScoreBand, string> = {
  outstanding: 'Outstanding',
  meets: 'Meets',
  needs_improvement: 'Needs improvement',
  review: 'Review',
};

export interface Scorecard {
  employeeId: string;
  employeeName: string;
  gradeName: string | null;
  month: string;
  kpis: KpiResult[];
  total: number;
  band: ScoreBand;
  rating: { rating: number; note: string | null; ratedByName: string | null } | null;
  /** The last six months, oldest first. */
  trend: { month: string; total: number; band: ScoreBand }[];
  canRate: boolean;
}

export interface RateEmployeeInput {
  month: string;
  rating: number;
  note?: string | null;
}

/**
 * One KPI's points: min(actual ÷ target, 1.2) × weight; for the return rate,
 * min(target ÷ actual, 1.2) × weight, and no returns at all scores 1.2.
 * Pure — tested.
 */
export function kpiPoints(
  actual: number | null,
  target: number,
  weight: number,
  inverse = false,
): number | null {
  if (actual === null || !Number.isFinite(actual) || weight <= 0 || target <= 0) {
    return actual === null ? null : 0;
  }
  const ratio = inverse ? (actual <= 0 ? 1.2 : target / actual) : actual / target;
  return Math.min(Math.max(ratio, 0), 1.2) * weight;
}

/**
 * The scorecard: each KPI's points; a KPI with nothing to measure drops out
 * and the rest are scaled back to the full weight. Pure — tested.
 */
export function scoreKpis(
  inputs: { key: KpiKey; actual: number | null; target: number; weight: number }[],
): { kpis: KpiResult[]; total: number; band: ScoreBand } {
  const raw = inputs.map((i) => ({
    ...i,
    points: kpiPoints(i.actual, i.target, i.weight, i.key === 'return_rate'),
  }));
  const fullWeight = inputs.reduce((s, i) => s + Math.max(0, i.weight), 0);
  const measuredWeight = raw
    .filter((r) => r.points !== null)
    .reduce((s, r) => s + Math.max(0, r.weight), 0);
  const scale = measuredWeight > 0 ? fullWeight / measuredWeight : 0;
  const kpis: KpiResult[] = raw.map((r) => ({
    key: r.key,
    label: KPI_LABEL[r.key],
    actual: r.actual,
    target: r.target,
    weight: r.weight,
    score: r.points === null ? null : round1(r.points * scale),
  }));
  // Scored out of 100 whatever the weights add up to.
  const sum = raw.reduce((s, r) => s + (r.points ?? 0) * scale, 0);
  const total = fullWeight > 0 ? round1((sum / fullWeight) * 100) : 0;
  return { kpis, total, band: scoreBand(total) };
}

export function scoreBand(total: number): ScoreBand {
  if (total >= 90) return 'outstanding';
  if (total >= 75) return 'meets';
  if (total >= 60) return 'needs_improvement';
  return 'review';
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

/** The utilisation target for a grade (slug), else the default. */
export function utilisationTarget(kpi: TimesheetKpiSettings, gradeSlug: string | null): number {
  return (gradeSlug && kpi.utilisationTargets[gradeSlug]) || kpi.utilisationTargets.default || 0.7;
}

// ── Calendar and rules (pure, tested) ─────────────────────────────────────

const DAY_MS = 86_400_000;
const IST_MS = 330 * 60_000;

export function addDays(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
}

/** ISO weekday: 1 = Monday … 7 = Sunday. */
export function isoWeekday(day: string): number {
  const d = new Date(`${day}T00:00:00Z`).getUTCDay();
  return d === 0 ? 7 : d;
}

/** The Monday of the day's week. */
export function weekStartOf(day: string): string {
  return addDays(day, 1 - isoWeekday(day));
}

/** Today in IST. */
export function istDayOf(now: Date): string {
  return new Date(now.getTime() + IST_MS).toISOString().slice(0, 10);
}

/** "HH:MM" in IST now. */
export function istTimeOf(now: Date): string {
  return new Date(now.getTime() + IST_MS).toISOString().slice(11, 16);
}

/**
 * When a week (from its Monday) locks: 23:59 IST on the lock weekday of the
 * week after. Pure — tested.
 */
export function weekLocksAt(weekStart: string, lockWeekday: number): Date {
  const lockDay = addDays(weekStart, 7 + (lockWeekday - 1));
  return new Date(Date.parse(`${lockDay}T23:59:00Z`) - IST_MS);
}

export function isDayLockDue(day: string, now: Date, lockWeekday: number): boolean {
  return now.getTime() >= weekLocksAt(weekStartOf(day), lockWeekday).getTime();
}

/** Sunday always; Saturday when the firm does not work it. */
export function isTsWeeklyOff(day: string, saturdayWorking: boolean): boolean {
  const w = isoWeekday(day);
  return w === 7 || (w === 6 && !saturdayWorking);
}

export interface DayStatusInput {
  day: string;
  today: string;
  goLiveOn: string;
  employed: boolean;
  weeklyOff: boolean;
  holiday: boolean;
  /** Approved leave: full day, half, or none. */
  leave: 'full' | 'half' | null;
  /** The stored header, if any. */
  stored: {
    status: TsLineStatus;
    locked: boolean;
    notFiled: boolean;
    /** Reopened by a partner (and not locked again since). */
    reopened: boolean;
  } | null;
  lineCount: number;
  /** The week is past its lock moment. */
  lockDue: boolean;
}

/**
 * What a day shows. Work on a holiday or a leave day shows its filing state
 * (it is allowed, with a note). A day never submitted by the time its week
 * locks is Not filed. Pure — tested.
 */
export function tsDayStatus(i: DayStatusInput): TsDayStatus {
  if (!i.employed || i.day < i.goLiveOn) return 'not_required';
  const s = i.stored;
  const filed = s !== null && s.status !== 'draft';
  const closed = s?.locked || s?.notFiled || (i.lockDue && !s?.reopened);
  if (i.day > i.today) {
    if (i.holiday) return 'holiday';
    if (i.leave === 'full') return 'leave';
    if (i.weeklyOff) return 'weekly_off';
    return 'future';
  }
  if (!filed) {
    if (i.lineCount === 0) {
      if (i.holiday) return 'holiday';
      if (i.leave === 'full') return 'leave';
      if (i.weeklyOff) return 'weekly_off';
    }
    if (closed) return 'not_filed';
    return i.lineCount === 0 ? 'missing' : 'draft';
  }
  if (s.status === 'approved' && s.locked) return 'locked';
  return s.status;
}

/** The header's status from its lines. Pure — tested. */
export function dayStatusFromLines(statuses: readonly TsLineStatus[]): TsLineStatus {
  if (statuses.length === 0) return 'draft';
  if (statuses.includes('returned')) return 'returned';
  if (statuses.includes('draft')) return 'draft';
  if (statuses.every((s) => s === 'approved')) return 'approved';
  return 'submitted';
}

/** Quarter hours, at least one. */
export function roundToQuarter(minutes: number): number {
  return Math.max(15, Math.round(minutes / 15) * 15);
}

export interface LineCheckInput {
  minutes: number;
  note: string | null | undefined;
  minNoteChars: number;
}

/** A line's own blocks. Pure — tested. */
export function lineBlocks(i: LineCheckInput): TimesheetCheck[] {
  const out: TimesheetCheck[] = [];
  if (!Number.isInteger(i.minutes) || i.minutes <= 0) {
    out.push({ code: 'hours_positive', message: 'Hours must be more than zero.' });
  } else if (i.minutes % 15 !== 0) {
    out.push({ code: 'hours_quarter', message: 'Hours go in quarter hours (0.25, 0.5, 0.75…).' });
  } else if (i.minutes > 720) {
    out.push({ code: 'hours_line_max', message: 'One line holds at most 12 hours.' });
  }
  if ((i.note ?? '').trim().length < i.minNoteChars) {
    out.push({
      code: 'note_short',
      message: `Say what you did — at least ${i.minNoteChars} characters.`,
    });
  }
  return out;
}

export interface DayCheckInput {
  day: string;
  today: string;
  lines: {
    id: string;
    minutes: number;
    note: string | null;
    taskKey: string;
    closed: boolean;
    billableOnInternal: boolean;
  }[];
  autoMinutes: number;
  standardMinutes: number;
  maxDayMinutes: number;
  longDayMinutes: number;
  minNoteChars: number;
  nonWorkingDay: boolean;
  shortfallReason: string | null | undefined;
  longDayNote: string | null | undefined;
  clockRunning: boolean;
}

/**
 * Submitting a day: what blocks it and what to look at. A short day blocks
 * until it has a reason; a long one until it has a note. Pure — tested.
 */
export function dayChecks(i: DayCheckInput): {
  blocks: TimesheetCheck[];
  warnings: TimesheetCheck[];
} {
  const blocks: TimesheetCheck[] = [];
  const warnings: TimesheetCheck[] = [];
  if (i.day > i.today) {
    blocks.push({ code: 'future', message: 'A day still to come cannot be submitted.' });
  }
  if (i.lines.length === 0) {
    blocks.push({ code: 'empty', message: 'Add the work you did before submitting.' });
  }
  if (i.clockRunning) {
    blocks.push({
      code: 'clock_running',
      message: 'A task clock is still running — stop it first.',
    });
  }
  const worked = i.lines.reduce((s, l) => s + l.minutes, 0);
  const total = worked + i.autoMinutes;
  if (total > i.maxDayMinutes) {
    blocks.push({
      code: 'day_max',
      message: `A day holds at most ${i.maxDayMinutes / 60} hours; this one has ${hoursText(total)}.`,
    });
  }
  let badNotes = 0;
  for (const l of i.lines) {
    if (lineBlocks({ minutes: l.minutes, note: l.note, minNoteChars: i.minNoteChars }).length) {
      badNotes += 1;
    }
    if (l.closed) {
      blocks.push({
        code: 'closed',
        message: 'A line is on a closed engagement or a finished task — move it or take it out.',
      });
    }
    if (l.billableOnInternal) {
      blocks.push({ code: 'billable_internal', message: 'An internal line cannot be billable.' });
    }
  }
  if (badNotes) {
    blocks.push({
      code: 'line_invalid',
      message: `${badNotes} line${badNotes === 1 ? ' needs' : 's need'} quarter hours and a note of ${i.minNoteChars}+ characters.`,
    });
  }
  if (!i.nonWorkingDay && total < i.standardMinutes) {
    const short = {
      code: 'short_day',
      message: `Short of ${hoursText(i.standardMinutes)} by ${hoursText(i.standardMinutes - total)} — give a reason.`,
    };
    if ((i.shortfallReason ?? '').trim().length >= 3) warnings.push(short);
    else blocks.push(short);
  }
  if (total > i.longDayMinutes && total <= i.maxDayMinutes) {
    const long = { code: 'long_day', message: `Over ${hoursText(i.longDayMinutes)} — add a note.` };
    if ((i.longDayNote ?? '').trim().length >= 3) warnings.push(long);
    else blocks.push(long);
  }
  if (i.nonWorkingDay && worked > 0) {
    warnings.push({
      code: 'non_working',
      message: 'Work on a holiday or leave day — it is kept as comp-off.',
    });
  }
  const seen = new Map<string, number>();
  for (const l of i.lines) seen.set(l.taskKey, (seen.get(l.taskKey) ?? 0) + 1);
  if ([...seen.values()].some((n) => n > 1)) {
    warnings.push({
      code: 'same_task',
      message: 'The same task is on more than one line — merge them?',
    });
  }
  // A clock line's hours come rounded; all else must be exact quarters (blocked above).
  return { blocks: dedupe(blocks), warnings };
}

function dedupe(c: TimesheetCheck[]): TimesheetCheck[] {
  const seen = new Set<string>();
  return c.filter((x) => (seen.has(x.code) ? false : (seen.add(x.code), true)));
}

/** "7.5h", "8h", "0.25h". */
export function hoursText(minutes: number): string {
  const h = Math.round((minutes / 60) * 100) / 100;
  return `${h}h`;
}

/** Hours typed (2, 1.5, 0.25, 1:30) → minutes, or null. Pure — tested. */
export function parseTsHours(text: string): number | null {
  const t = text.trim();
  if (!t) return null;
  let m = /^(\d{1,2}):([0-5]\d)$/.exec(t);
  if (m) return Number(m[1]) * 60 + Number(m[2]);
  m = /^(\d{0,2}(?:\.\d{1,2})?)\s*h?$/i.exec(t);
  if (m && m[1] !== '' && m[1] !== '.') return Math.round(Number(m[1]) * 60);
  return null;
}
