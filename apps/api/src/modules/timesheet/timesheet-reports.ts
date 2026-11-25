/**
 * The timesheet reports, pure: R1–R14, the scorecard and the team calendar
 * from facts the loader (timesheet-reports.service.ts) reads. Nothing here
 * touches the database, so every number is tested in timesheet-reports.spec.ts.
 */
import * as XLSX from 'xlsx';
import {
  KPI_LABEL,
  TS_DAY_STATUS_CODE,
  TS_DAY_STATUS_LABEL,
  TS_OWED_STATUSES,
  TS_REPORTS,
  addDays,
  daysBetween,
  isDayLockDue,
  istDayOf,
  scoreKpis,
  tsDayStatus,
  utilisationTarget,
  weekStartOf,
  type BillingClass,
  type KpiKey,
  type Scorecard,
  type TeamCalendar,
  type TimesheetSettings,
  type TsDayStatus,
  type TsLineStatus,
  type TsReport,
  type TsReportCell,
  type TsReportCode,
  type TsReportColumn,
} from '@hsdg/contracts';
import { A4, MARGIN, Page, assemble, textWidth, wrapToWidth } from '../billing/invoice-pdf';
import {
  employeeRateOn,
  rupees,
  type MoneyFact,
  type RateBook,
} from '../reports/profitability-math';
import { dayKindOf, isRequiredDay, type CalendarFacts, type DayKind } from './timesheet.repo';

// ── Facts ──────────────────────────────────────────────────────────────────

export interface TsPerson {
  id: string;
  name: string;
  code: string;
  officeId: string | null;
  officeCode: string | null;
  gradeId: string | null;
  gradeSlug: string | null;
  gradeName: string | null;
  joinedOn: string;
  exitedOn: string | null;
  reportsToName: string | null;
}

export interface TsHeaderFact {
  employeeId: string;
  day: string;
  status: TsLineStatus;
  locked: boolean;
  notFiled: boolean;
  reopened: boolean;
  firstSubmittedAt: Date | null;
}

export interface TsLineFact {
  id: string;
  employeeId: string;
  day: string;
  kind: 'engagement' | 'one_time';
  engagementId: string | null;
  engagementCode: string | null;
  clientId: string | null;
  clientName: string | null;
  partnerId: string | null;
  taskId: string | null;
  activityCode: string;
  activityName: string;
  minutes: number;
  status: TsLineStatus;
  derivedClass: BillingClass;
  billingClass: BillingClass;
  writtenOff: boolean;
  approverId: string | null;
  approverName: string | null;
  submittedAt: Date | null;
  returnCount: number;
}

export interface TsTaskFact {
  id: string;
  title: string;
  assigneeId: string | null;
  assigneeName: string | null;
  engagementId: string;
  engagementCode: string;
  clientName: string;
  status: string;
  dueDate: string | null;
  completedDay: string | null;
  budgetMinutes: number | null;
  /** Approved and pending minutes on it, everyone's. */
  usedMinutes: number;
}

export interface TsEngagementFact {
  id: string;
  code: string;
  clientId: string;
  clientName: string;
  partnerName: string | null;
  managerName: string | null;
  officeCode: string | null;
  status: string;
  budgetMinutes: number | null;
  /** All time, everyone's. */
  approvedMinutes: number;
  pendingMinutes: number;
}

export interface TsRating {
  employeeId: string;
  month: string;
  rating: number;
  note: string | null;
  ratedByName: string | null;
}

export interface TsReportData {
  from: string;
  to: string;
  now: Date;
  settings: TimesheetSettings;
  people: TsPerson[];
  calendar: CalendarFacts;
  headers: TsHeaderFact[];
  lines: TsLineFact[];
  tasks: TsTaskFact[];
  engagements: TsEngagementFact[];
  ratings: TsRating[];
  money?: MoneyFact[];
  rates?: RateBook | null;
  offices?: { id: string; code: string; name: string }[];
}

// ── Building blocks ────────────────────────────────────────────────────────

const UTILISED = new Set<BillingClass>(['billable', 'chargeable']);

function kindOf(data: TsReportData, p: TsPerson, day: string): DayKind {
  return dayKindOf(
    day,
    { id: p.id, date_of_joining: p.joinedOn, date_of_exit: p.exitedOn },
    data.calendar,
    data.settings,
  );
}

export interface DayCell {
  day: string;
  status: TsDayStatus;
  minutes: number;
  required: boolean;
  /** The standard day's share expected (half leave: half). */
  availableMinutes: number;
  onTime: boolean;
  firstSubmittedAt: Date | null;
}

/** Each person's days in the range: status, hours, whether owed. */
export function dayCells(data: TsReportData): Map<string, DayCell[]> {
  const today = istDayOf(data.now);
  const headers = new Map(data.headers.map((h) => [`${h.employeeId}:${h.day}`, h]));
  const minutes = new Map<string, number>();
  const count = new Map<string, number>();
  for (const l of data.lines) {
    const k = `${l.employeeId}:${l.day}`;
    minutes.set(k, (minutes.get(k) ?? 0) + l.minutes);
    count.set(k, (count.get(k) ?? 0) + 1);
  }
  const days = daysBetween(data.from, data.to);
  const out = new Map<string, DayCell[]>();
  for (const p of data.people) {
    out.set(
      p.id,
      days.map((day) => {
        const kind = kindOf(data, p, day);
        const h = headers.get(`${p.id}:${day}`) ?? null;
        const status = tsDayStatus({
          day,
          today,
          goLiveOn: data.settings.goLiveOn,
          employed: kind.employed,
          weeklyOff: kind.weeklyOff,
          holiday: !!kind.holiday,
          leave: kind.leave,
          stored: h
            ? { status: h.status, locked: h.locked, notFiled: h.notFiled, reopened: h.reopened }
            : null,
          lineCount: count.get(`${p.id}:${day}`) ?? 0,
          lockDue: isDayLockDue(day, data.now, data.settings.lockWeekday),
        });
        const required = isRequiredDay(kind) && day >= data.settings.goLiveOn && day <= today;
        const first = h?.firstSubmittedAt ?? null;
        return {
          day,
          status,
          minutes: minutes.get(`${p.id}:${day}`) ?? 0,
          required,
          availableMinutes: required
            ? kind.leave === 'half'
              ? Math.round(data.settings.standardMinutes / 2)
              : data.settings.standardMinutes
            : 0,
          onTime: !!first && istDayOf(first) <= addDays(day, 1),
          firstSubmittedAt: first,
        };
      }),
    );
  }
  return out;
}

function isOwed(c: DayCell): boolean {
  return c.required && TS_OWED_STATUSES.includes(c.status);
}

/** Leave and holidays the person was paid for, as hours (non-billable). */
function autoMinutes(data: TsReportData, p: TsPerson, cells: DayCell[]): number {
  let m = 0;
  for (const c of cells) {
    if (c.day > istDayOf(data.now)) continue;
    const k = kindOf(data, p, c.day);
    if (!k.employed || c.day < data.settings.goLiveOn) continue;
    if (k.holiday || k.leave === 'full') m += data.settings.standardMinutes;
    else if (k.leave === 'half') m += Math.round(data.settings.standardMinutes / 2);
  }
  return m;
}

const h = (minutes: number): number => Math.round((minutes / 60) * 100) / 100;
const ratio = (a: number, b: number): number | null =>
  b > 0 ? Math.round((a / b) * 1000) / 1000 : null;

function sumBy<T>(xs: T[], f: (x: T) => number): number {
  return xs.reduce((s, x) => s + f(x), 0);
}

function groupBy<T>(xs: T[], key: (x: T) => string): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const x of xs) {
    const k = key(x);
    const l = m.get(k);
    if (l) l.push(x);
    else m.set(k, [x]);
  }
  return m;
}

function personCols(): TsReportColumn[] {
  return [
    { key: 'employee', label: 'Employee', kind: 'text' },
    { key: 'code', label: 'Code', kind: 'text' },
    { key: 'office', label: 'Branch', kind: 'text' },
    { key: 'grade', label: 'Grade', kind: 'text' },
  ];
}

function personCells(p: TsPerson): Record<string, TsReportCell> {
  return { employee: p.name, code: p.code, office: p.officeCode, grade: p.gradeName };
}

function meta(code: TsReportCode): { code: TsReportCode; title: string } {
  return { code, title: TS_REPORTS.find((r) => r.code === code)!.title };
}

// ── KPIs ───────────────────────────────────────────────────────────────────

export interface KpiActuals {
  filing: number | null;
  utilisation: number | null;
  budget: number | null;
  on_time: number | null;
  return_rate: number | null;
  realisation: number | null;
  rating: number | null;
}

/** One person's KPI actuals over the data's range. */
export function kpiActuals(data: TsReportData, p: TsPerson, cells: DayCell[]): KpiActuals {
  const today = istDayOf(data.now);
  // Filing: a day counts once its day-after deadline has come.
  const due = cells.filter((c) => c.required && c.day < today);
  const filing = ratio(due.filter((c) => c.onTime).length, due.length);
  const lines = data.lines.filter((l) => l.employeeId === p.id);
  const available = sumBy(cells, (c) => c.availableMinutes);
  const utilised = sumBy(
    lines.filter((l) => l.status === 'approved' && UTILISED.has(l.billingClass)),
    (l) => l.minutes,
  );
  const utilisation = ratio(utilised, available);
  const done = data.tasks.filter(
    (t) =>
      t.assigneeId === p.id &&
      t.status === 'done' &&
      !!t.completedDay &&
      t.completedDay >= data.from &&
      t.completedDay <= data.to,
  );
  const budgeted = done.filter((t) => t.budgetMinutes && t.budgetMinutes > 0);
  const budget = ratio(
    budgeted.filter((t) => t.usedMinutes <= t.budgetMinutes!).length,
    budgeted.length,
  );
  const dated = done.filter((t) => t.dueDate);
  const onTime = ratio(dated.filter((t) => t.completedDay! <= t.dueDate!).length, dated.length);
  const submitted = lines.filter((l) => l.status !== 'draft' || l.returnCount > 0);
  const returnRate = ratio(submitted.filter((l) => l.returnCount > 0).length, submitted.length);
  const billable = lines.filter((l) => l.status === 'approved' && l.derivedClass === 'billable');
  const realisation = ratio(
    sumBy(
      billable.filter((l) => !l.writtenOff),
      (l) => l.minutes,
    ),
    sumBy(billable, (l) => l.minutes),
  );
  const months = new Set(daysBetween(data.from, data.to).map((d) => d.slice(0, 7)));
  const rated = data.ratings.filter((r) => r.employeeId === p.id && months.has(r.month));
  const rating = rated.length
    ? Math.round((sumBy(rated, (r) => r.rating) / rated.length / 5) * 1000) / 1000
    : null;
  return {
    filing,
    utilisation,
    budget,
    on_time: onTime,
    return_rate: returnRate,
    realisation,
    rating,
  };
}

export function scoreFor(
  settings: TimesheetSettings,
  gradeSlug: string | null,
  a: KpiActuals,
): ReturnType<typeof scoreKpis> {
  const k = settings.kpi;
  const target = (key: KpiKey): number =>
    key === 'utilisation'
      ? utilisationTarget(k, gradeSlug)
      : k.targets[key as Exclude<KpiKey, 'utilisation'>];
  return scoreKpis(
    (Object.keys(KPI_LABEL) as KpiKey[]).map((key) => ({
      key,
      actual: a[key],
      target: target(key),
      weight: k.weights[key],
    })),
  );
}

/** The scorecard for one person and month; data spans the trend's six months. */
export function scorecard(
  data: TsReportData,
  p: TsPerson,
  month: string,
  canRate: boolean,
): Scorecard {
  const months: string[] = [];
  let m = month;
  for (let i = 0; i < 6; i++) {
    months.unshift(m);
    const [y, mm] = m.split('-').map(Number) as [number, number];
    m = mm === 1 ? `${y - 1}-12` : `${y}-${String(mm - 1).padStart(2, '0')}`;
  }
  const forMonth = (ym: string) => {
    const from = `${ym}-01`;
    const [y, mm] = ym.split('-').map(Number) as [number, number];
    const to = addDays(
      mm === 12 ? `${y + 1}-01-01` : `${y}-${String(mm + 1).padStart(2, '0')}-01`,
      -1,
    );
    const slice: TsReportData = {
      ...data,
      from,
      to,
      people: [p],
      lines: data.lines.filter((l) => l.employeeId === p.id && l.day >= from && l.day <= to),
      headers: data.headers.filter((x) => x.employeeId === p.id && x.day >= from && x.day <= to),
    };
    const cells = dayCells(slice).get(p.id) ?? [];
    return scoreFor(data.settings, p.gradeSlug, kpiActuals(slice, p, cells));
  };
  const now = forMonth(month);
  const r = data.ratings.find((x) => x.employeeId === p.id && x.month === month) ?? null;
  return {
    employeeId: p.id,
    employeeName: p.name,
    gradeName: p.gradeName,
    month,
    kpis: now.kpis,
    total: now.total,
    band: now.band,
    rating: r ? { rating: r.rating, note: r.note, ratedByName: r.ratedByName } : null,
    trend: months.map((ym) => {
      const s = ym === month ? now : forMonth(ym);
      return { month: ym, total: s.total, band: s.band };
    }),
    canRate,
  };
}

// ── The team calendar ──────────────────────────────────────────────────────

export function teamCalendar(data: TsReportData): TeamCalendar {
  const cells = dayCells(data);
  return {
    from: data.from,
    to: data.to,
    days: daysBetween(data.from, data.to),
    people: data.people.map((p) => {
      const c = cells.get(p.id) ?? [];
      return {
        employeeId: p.id,
        employeeName: p.name,
        employeeCode: p.code,
        officeCode: p.officeCode,
        gradeName: p.gradeName,
        days: c.map((x) => ({ day: x.day, status: x.status, minutes: x.minutes })),
        owed: c.filter(isOwed).length,
      };
    }),
  };
}

// ── R1–R14 ─────────────────────────────────────────────────────────────────

export function buildReport(code: TsReportCode, data: TsReportData): TsReport {
  const base = { ...meta(code), from: data.from, to: data.to };
  switch (code) {
    case 'R1':
      return { ...base, ...r1(data) };
    case 'R2':
      return { ...base, ...r2(data) };
    case 'R3':
      return { ...base, ...r3(data) };
    case 'R4':
      return { ...base, ...r4(data) };
    case 'R5':
      return { ...base, ...r5(data) };
    case 'R6':
      return { ...base, ...r6(data) };
    case 'R7':
      return { ...base, ...r7(data) };
    case 'R8':
      return { ...base, ...r8(data) };
    case 'R9':
      return { ...base, ...r9(data) };
    case 'R10':
      return { ...base, ...r10(data) };
    case 'R11':
      return { ...base, ...r11(data) };
    case 'R12':
      return { ...base, ...r12(data) };
    case 'R13':
      return { ...base, ...r13(data) };
    case 'R14':
      return { ...base, ...r14(data) };
  }
}

type Body = Omit<TsReport, 'code' | 'title' | 'from' | 'to'>;

/** R1 — who filed which day. */
function r1(data: TsReportData): Body {
  const cells = dayCells(data);
  const days = daysBetween(data.from, data.to);
  return {
    columns: [
      ...personCols(),
      ...days.map((d) => ({ key: d, label: d.slice(5), kind: 'status' as const })),
      { key: 'owed', label: 'Owed', kind: 'number' },
    ],
    rows: data.people.map((p) => {
      const c = cells.get(p.id) ?? [];
      const row: Record<string, TsReportCell> = personCells(p);
      for (const x of c) row[x.day] = TS_DAY_STATUS_CODE[x.status];
      row.owed = c.filter(isOwed).length;
      return row;
    }),
    note: Object.entries(TS_DAY_STATUS_CODE)
      .map(([k, v]) => `${v} ${TS_DAY_STATUS_LABEL[k as TsDayStatus]}`)
      .join(' · '),
  };
}

/** R2 — days owed, by person and week. */
function r2(data: TsReportData): Body {
  const cells = dayCells(data);
  const rows: Record<string, TsReportCell>[] = [];
  for (const p of data.people) {
    const byWeek = groupBy((cells.get(p.id) ?? []).filter(isOwed), (c) => weekStartOf(c.day));
    for (const [week, owed] of [...byWeek].sort(([a], [b]) => a.localeCompare(b))) {
      rows.push({
        ...personCells(p),
        manager: p.reportsToName,
        week,
        owed: owed.length,
        days: owed.map((c) => c.day.slice(5)).join(', '),
      });
    }
  }
  return {
    columns: [
      ...personCols(),
      { key: 'manager', label: 'Reports to', kind: 'text' },
      { key: 'week', label: 'Week of', kind: 'date' },
      { key: 'owed', label: 'Days owed', kind: 'number' },
      { key: 'days', label: 'Days', kind: 'text' },
    ],
    rows,
    totals: { employee: 'Total', owed: sumBy(rows, (r) => Number(r.owed)) },
  };
}

/** R3 — how soon after the day each person submits. */
function r3(data: TsReportData): Body {
  const cells = dayCells(data);
  const today = istDayOf(data.now);
  const rows = data.people.map((p) => {
    const due = (cells.get(p.id) ?? []).filter((c) => c.required && c.day < today);
    const filed = due.filter((c) => c.firstSubmittedAt);
    const lags = filed.map((c) =>
      Math.max(
        0,
        Math.round((Date.parse(istDayOf(c.firstSubmittedAt!)) - Date.parse(c.day)) / 86_400_000),
      ),
    );
    return {
      ...personCells(p),
      required: due.length,
      onTime: due.filter((c) => c.onTime).length,
      late: filed.length - due.filter((c) => c.onTime).length,
      notFiled: due.length - filed.length,
      avgLag: lags.length ? Math.round((sumBy(lags, (x) => x) / lags.length) * 10) / 10 : null,
      compliance: ratio(due.filter((c) => c.onTime).length, due.length),
    };
  });
  return {
    columns: [
      ...personCols(),
      { key: 'required', label: 'Days due', kind: 'number' },
      { key: 'onTime', label: 'On time (by next day)', kind: 'number' },
      { key: 'late', label: 'Late', kind: 'number' },
      { key: 'notFiled', label: 'Not filed', kind: 'number' },
      { key: 'avgLag', label: 'Average days after', kind: 'number' },
      { key: 'compliance', label: 'Filing compliance', kind: 'percent' },
    ],
    rows,
  };
}

/** R4 — lines waiting, by approver. */
function r4(data: TsReportData): Body {
  const waiting = data.lines.filter((l) => l.status === 'submitted');
  const sla = data.settings.approvalSlaDays;
  const age = (l: TsLineFact): number =>
    l.submittedAt ? Math.floor((data.now.getTime() - l.submittedAt.getTime()) / 86_400_000) : 0;
  const rows = [...groupBy(waiting, (l) => l.approverId ?? '')].map(([, ls]) => ({
    approver: ls[0]!.approverName ?? '(none)',
    people: new Set(ls.map((l) => l.employeeId)).size,
    lines: ls.length,
    hours: h(sumBy(ls, (l) => l.minutes)),
    oldest: Math.max(...ls.map(age)),
    overSla: ls.filter((l) => age(l) > sla).length,
  }));
  rows.sort((a, b) => b.oldest - a.oldest);
  return {
    columns: [
      { key: 'approver', label: 'Approver', kind: 'text' },
      { key: 'people', label: 'People', kind: 'number' },
      { key: 'lines', label: 'Lines', kind: 'number' },
      { key: 'hours', label: 'Hours', kind: 'hours' },
      { key: 'oldest', label: 'Oldest (days)', kind: 'number' },
      { key: 'overSla', label: `Over ${sla} days`, kind: 'number' },
    ],
    rows,
    totals: {
      approver: 'Total',
      lines: waiting.length,
      hours: h(sumBy(waiting, (l) => l.minutes)),
      overSla: sumBy(rows, (r) => r.overSla),
    },
  };
}

/** R5 — hours by class, approved and pending, against the standard. */
function r5(data: TsReportData): Body {
  const cells = dayCells(data);
  const byPerson = groupBy(data.lines, (l) => l.employeeId);
  const rows = data.people.map((p) => {
    const ls = byPerson.get(p.id) ?? [];
    const c = cells.get(p.id) ?? [];
    const approved = ls.filter((l) => l.status === 'approved');
    const cls = (k: BillingClass): number =>
      h(
        sumBy(
          approved.filter((l) => l.billingClass === k),
          (l) => l.minutes,
        ),
      );
    const pending = h(
      sumBy(
        ls.filter((l) => l.status !== 'approved'),
        (l) => l.minutes,
      ),
    );
    const leave = h(autoMinutes(data, p, c));
    const logged = h(sumBy(ls, (l) => l.minutes));
    const standard = h(sumBy(c, (x) => (x.required ? data.settings.standardMinutes : 0)));
    return {
      ...personCells(p),
      billable: cls('billable'),
      chargeable: cls('chargeable'),
      nonChargeable: cls('non_chargeable'),
      pending,
      leave,
      total: Math.round((logged + leave) * 100) / 100,
      standard,
      variance: Math.round((logged + leave - standard) * 100) / 100,
    };
  });
  const tot = (k: keyof (typeof rows)[number]): number =>
    Math.round(sumBy(rows, (r) => Number(r[k] ?? 0)) * 100) / 100;
  return {
    columns: [
      ...personCols(),
      { key: 'billable', label: 'Billable', kind: 'hours' },
      { key: 'chargeable', label: 'Chargeable', kind: 'hours' },
      { key: 'nonChargeable', label: 'Non-chargeable', kind: 'hours' },
      { key: 'pending', label: 'Not yet approved', kind: 'hours' },
      { key: 'leave', label: 'Leave & holidays', kind: 'hours' },
      { key: 'total', label: 'Total', kind: 'hours' },
      { key: 'standard', label: 'Standard', kind: 'hours' },
      { key: 'variance', label: 'Variance', kind: 'hours' },
    ],
    rows,
    totals: {
      employee: 'Total',
      billable: tot('billable'),
      chargeable: tot('chargeable'),
      nonChargeable: tot('nonChargeable'),
      pending: tot('pending'),
      leave: tot('leave'),
      total: tot('total'),
      standard: tot('standard'),
      variance: tot('variance'),
    },
  };
}

/** R6 — billable + chargeable over available, against the grade's target. */
function r6(data: TsReportData): Body {
  const cells = dayCells(data);
  const rows = data.people.map((p) => {
    const c = cells.get(p.id) ?? [];
    const available = sumBy(c, (x) => x.availableMinutes);
    const ls = data.lines.filter((l) => l.employeeId === p.id && l.status === 'approved');
    const billable = sumBy(
      ls.filter((l) => l.billingClass === 'billable'),
      (l) => l.minutes,
    );
    const chargeable = sumBy(
      ls.filter((l) => l.billingClass === 'chargeable'),
      (l) => l.minutes,
    );
    const u = ratio(billable + chargeable, available);
    const target = utilisationTarget(data.settings.kpi, p.gradeSlug);
    return {
      ...personCells(p),
      available: h(available),
      billable: h(billable),
      chargeable: h(chargeable),
      utilisation: u,
      target,
      gap: u === null ? null : Math.round((u - target) * 1000) / 1000,
    };
  });
  const avail = sumBy(rows, (r) => r.available);
  const used = sumBy(rows, (r) => r.billable + r.chargeable);
  return {
    columns: [
      ...personCols(),
      { key: 'available', label: 'Available', kind: 'hours' },
      { key: 'billable', label: 'Billable', kind: 'hours' },
      { key: 'chargeable', label: 'Chargeable', kind: 'hours' },
      { key: 'utilisation', label: 'Utilisation', kind: 'percent' },
      { key: 'target', label: 'Target', kind: 'percent' },
      { key: 'gap', label: 'Gap', kind: 'percent' },
    ],
    rows,
    totals: {
      employee: 'Firm',
      available: Math.round(avail * 100) / 100,
      billable: Math.round(sumBy(rows, (r) => r.billable) * 100) / 100,
      chargeable: Math.round(sumBy(rows, (r) => r.chargeable) * 100) / 100,
      utilisation: ratio(used, avail),
    },
    note: 'Approved billable and chargeable hours over the standard day on each working day owed (half for half-day leave).',
  };
}

/** R7 — where the hours went, by activity. */
function r7(data: TsReportData): Body {
  const all = sumBy(data.lines, (l) => l.minutes);
  const rows = [...groupBy(data.lines, (l) => l.activityCode)].map(([code, ls]) => ({
    activity: ls[0]!.activityName,
    code,
    hours: h(sumBy(ls, (l) => l.minutes)),
    share: ratio(
      sumBy(ls, (l) => l.minutes),
      all,
    ),
    billable: h(
      sumBy(
        ls.filter((l) => l.billingClass === 'billable'),
        (l) => l.minutes,
      ),
    ),
    people: new Set(ls.map((l) => l.employeeId)).size,
  }));
  rows.sort((a, b) => b.hours - a.hours);
  return {
    columns: [
      { key: 'activity', label: 'Activity', kind: 'text' },
      { key: 'hours', label: 'Hours', kind: 'hours' },
      { key: 'share', label: 'Share', kind: 'percent' },
      { key: 'billable', label: 'Billable', kind: 'hours' },
      { key: 'people', label: 'People', kind: 'number' },
    ],
    rows,
    totals: { activity: 'Total', hours: h(all), share: all ? 1 : null },
  };
}

/** R8 — the scorecard for each person over the range. */
function r8(data: TsReportData): Body {
  const cells = dayCells(data);
  const keys = Object.keys(KPI_LABEL) as KpiKey[];
  const rows = data.people.map((p) => {
    const a = kpiActuals(data, p, cells.get(p.id) ?? []);
    const s = scoreFor(data.settings, p.gradeSlug, a);
    const row: Record<string, TsReportCell> = { ...personCells(p) };
    for (const k of keys) row[k] = a[k];
    row.total = s.total;
    row.band = s.band;
    return row;
  });
  rows.sort((a, b) => Number(b.total) - Number(a.total));
  return {
    columns: [
      ...personCols(),
      ...keys
        .filter((k) => data.settings.kpi.weights[k] > 0)
        .map((k) => ({ key: k, label: KPI_LABEL[k], kind: 'percent' as const })),
      { key: 'total', label: 'Score', kind: 'number' },
      { key: 'band', label: 'Band', kind: 'text' },
    ],
    rows,
    note: 'Each KPI scores actual ÷ target (capped at 120%) × its weight; a KPI with nothing to measure drops out and the rest are scaled up.',
  };
}

/** R9 — approved hours against each engagement's budget (all time). */
function r9(data: TsReportData): Body {
  const inRange = groupBy(
    data.lines.filter((l) => l.engagementId),
    (l) => l.engagementId!,
  );
  const rows = data.engagements.map((e) => {
    const used = e.approvedMinutes + e.pendingMinutes;
    return {
      engagement: e.code,
      client: e.clientName,
      partner: e.partnerName,
      manager: e.managerName,
      office: e.officeCode,
      status: e.status,
      budget: e.budgetMinutes === null ? null : h(e.budgetMinutes),
      approved: h(e.approvedMinutes),
      pending: h(e.pendingMinutes),
      inRange: h(sumBy(inRange.get(e.id) ?? [], (l) => l.minutes)),
      used: e.budgetMinutes ? ratio(used, e.budgetMinutes) : null,
      remaining: e.budgetMinutes === null ? null : h(e.budgetMinutes - used),
    };
  });
  rows.sort((a, b) => (b.used ?? -1) - (a.used ?? -1));
  return {
    columns: [
      { key: 'engagement', label: 'Engagement', kind: 'text' },
      { key: 'client', label: 'Client', kind: 'text' },
      { key: 'partner', label: 'Partner', kind: 'text' },
      { key: 'manager', label: 'Manager', kind: 'text' },
      { key: 'office', label: 'Branch', kind: 'text' },
      { key: 'budget', label: 'Budget', kind: 'hours' },
      { key: 'approved', label: 'Approved', kind: 'hours' },
      { key: 'pending', label: 'Pending', kind: 'hours' },
      { key: 'inRange', label: 'In the period', kind: 'hours' },
      { key: 'used', label: 'Used', kind: 'percent' },
      { key: 'remaining', label: 'Left', kind: 'hours' },
    ],
    rows,
    note: 'Budget use is all time (approved and pending); “In the period” is the hours logged in the dates chosen.',
  };
}

/** R10 — who worked how much on each engagement. */
function r10(data: TsReportData): Body {
  const names = new Map(data.people.map((p) => [p.id, p]));
  const eng = data.lines.filter((l) => l.engagementId);
  const totals = new Map<string, number>();
  for (const l of eng) totals.set(l.engagementId!, (totals.get(l.engagementId!) ?? 0) + l.minutes);
  const rows = [...groupBy(eng, (l) => `${l.engagementId}:${l.employeeId}`)].map(([, ls]) => {
    const l0 = ls[0]!;
    const m = sumBy(ls, (l) => l.minutes);
    return {
      engagement: l0.engagementCode,
      client: l0.clientName,
      employee: names.get(l0.employeeId)?.name ?? '—',
      grade: names.get(l0.employeeId)?.gradeName ?? null,
      hours: h(m),
      approved: h(
        sumBy(
          ls.filter((l) => l.status === 'approved'),
          (l) => l.minutes,
        ),
      ),
      share: ratio(m, totals.get(l0.engagementId!) ?? 0),
    };
  });
  rows.sort(
    (a, b) => String(a.engagement).localeCompare(String(b.engagement)) || b.hours - a.hours,
  );
  return {
    columns: [
      { key: 'engagement', label: 'Engagement', kind: 'text' },
      { key: 'client', label: 'Client', kind: 'text' },
      { key: 'employee', label: 'Employee', kind: 'text' },
      { key: 'grade', label: 'Grade', kind: 'text' },
      { key: 'hours', label: 'Hours', kind: 'hours' },
      { key: 'approved', label: 'Approved', kind: 'hours' },
      { key: 'share', label: 'Share of engagement', kind: 'percent' },
    ],
    rows,
  };
}

/** R11 — cost and standard value of approved time against what was billed. */
function r11(data: TsReportData): Body {
  const eng = data.lines.filter((l) => l.engagementId && l.status === 'approved');
  const billed = new Map<string, number>();
  for (const m of data.money ?? []) {
    if (m.kind === 'billed')
      billed.set(m.engagementId, (billed.get(m.engagementId) ?? 0) + m.paise);
  }
  const ids = new Set([...eng.map((l) => l.engagementId!), ...billed.keys()]);
  const byEng = groupBy(eng, (l) => l.engagementId!);
  const facts = new Map(data.engagements.map((e) => [e.id, e]));
  let unrated = 0;
  const rows = [...ids].map((id) => {
    const ls = byEng.get(id) ?? [];
    let cost = 0;
    let value = 0;
    for (const l of ls) {
      const r = data.rates ? employeeRateOn(data.rates, l.employeeId, l.day) : null;
      if (!r) unrated += 1;
      cost += ((r?.costPaise ?? 0) * l.minutes) / 60;
      // Written-off time is at no value.
      if (!l.writtenOff && l.billingClass !== 'non_chargeable')
        value += ((r?.chargePaise ?? 0) * l.minutes) / 60;
    }
    const b = billed.get(id) ?? 0;
    const f = facts.get(id);
    return {
      engagement: f?.code ?? ls[0]?.engagementCode ?? id.slice(0, 8),
      client: f?.clientName ?? ls[0]?.clientName ?? null,
      hours: h(sumBy(ls, (l) => l.minutes)),
      writtenOff: h(
        sumBy(
          ls.filter((l) => l.writtenOff),
          (l) => l.minutes,
        ),
      ),
      cost: Number(rupees(cost)),
      value: Number(rupees(value)),
      billed: Number(rupees(b)),
      margin: Number(rupees(b - cost)),
      realisation: value > 0 ? Math.round((b / value) * 1000) / 1000 : null,
    };
  });
  rows.sort((a, b) => b.billed - a.billed || b.hours - a.hours);
  const t = (k: 'cost' | 'value' | 'billed' | 'margin' | 'hours'): number =>
    Math.round(sumBy(rows, (r) => r[k]) * 100) / 100;
  return {
    columns: [
      { key: 'engagement', label: 'Engagement', kind: 'text' },
      { key: 'client', label: 'Client', kind: 'text' },
      { key: 'hours', label: 'Approved hours', kind: 'hours' },
      { key: 'writtenOff', label: 'Written off', kind: 'hours' },
      { key: 'cost', label: 'Cost', kind: 'money' },
      { key: 'value', label: 'Standard value', kind: 'money' },
      { key: 'billed', label: 'Billed (ex-GST)', kind: 'money' },
      { key: 'margin', label: 'Margin', kind: 'money' },
      { key: 'realisation', label: 'Realisation', kind: 'percent' },
    ],
    rows,
    totals: {
      engagement: 'Total',
      hours: t('hours'),
      cost: t('cost'),
      value: t('value'),
      billed: t('billed'),
      margin: t('margin'),
      realisation: t('value') > 0 ? Math.round((t('billed') / t('value')) * 1000) / 1000 : null,
    },
    ...(data.rates === null
      ? {
          note: 'Rates are kept under practice finance — cost and standard value show only to those who keep them.',
        }
      : unrated
        ? {
            note: `${unrated} line${unrated === 1 ? ' has' : 's have'} no rate card for the day; counted at nil.`,
          }
        : {}),
  };
}

/** R12 — hours by client and class. */
function r12(data: TsReportData): Body {
  const withClient = data.lines.filter((l) => l.clientId);
  const rows = [...groupBy(withClient, (l) => l.clientId!)].map(([, ls]) => {
    const cls = (k: BillingClass): number =>
      h(
        sumBy(
          ls.filter((l) => l.billingClass === k),
          (l) => l.minutes,
        ),
      );
    return {
      client: ls[0]!.clientName,
      engagements: new Set(ls.map((l) => l.engagementId).filter(Boolean)).size,
      people: new Set(ls.map((l) => l.employeeId)).size,
      billable: cls('billable'),
      chargeable: cls('chargeable'),
      nonChargeable: cls('non_chargeable'),
      total: h(sumBy(ls, (l) => l.minutes)),
      approved: h(
        sumBy(
          ls.filter((l) => l.status === 'approved'),
          (l) => l.minutes,
        ),
      ),
    };
  });
  rows.sort((a, b) => b.total - a.total);
  return {
    columns: [
      { key: 'client', label: 'Client', kind: 'text' },
      { key: 'engagements', label: 'Engagements', kind: 'number' },
      { key: 'people', label: 'People', kind: 'number' },
      { key: 'billable', label: 'Billable', kind: 'hours' },
      { key: 'chargeable', label: 'Chargeable', kind: 'hours' },
      { key: 'nonChargeable', label: 'Non-chargeable', kind: 'hours' },
      { key: 'total', label: 'Total', kind: 'hours' },
      { key: 'approved', label: 'Approved', kind: 'hours' },
    ],
    rows,
    totals: { client: 'Total', total: Math.round(sumBy(rows, (r) => r.total) * 100) / 100 },
  };
}

/** R13 — open tasks past their due date. */
function r13(data: TsReportData): Body {
  const today = istDayOf(data.now);
  const rows = data.tasks
    .filter(
      (t) => t.status !== 'done' && t.status !== 'cancelled' && t.dueDate && t.dueDate < today,
    )
    .map((t) => ({
      task: t.title,
      engagement: t.engagementCode,
      client: t.clientName,
      assignee: t.assigneeName,
      status: t.status,
      due: t.dueDate,
      daysLate: Math.round((Date.parse(today) - Date.parse(t.dueDate!)) / 86_400_000),
      logged: h(t.usedMinutes),
      budget: t.budgetMinutes === null ? null : h(t.budgetMinutes),
    }));
  rows.sort((a, b) => b.daysLate - a.daysLate);
  return {
    columns: [
      { key: 'task', label: 'Task', kind: 'text' },
      { key: 'engagement', label: 'Engagement', kind: 'text' },
      { key: 'client', label: 'Client', kind: 'text' },
      { key: 'assignee', label: 'Assigned to', kind: 'text' },
      { key: 'status', label: 'Status', kind: 'text' },
      { key: 'due', label: 'Due', kind: 'date' },
      { key: 'daysLate', label: 'Days late', kind: 'number' },
      { key: 'logged', label: 'Hours logged', kind: 'hours' },
      { key: 'budget', label: 'Budget', kind: 'hours' },
    ],
    rows,
  };
}

/** R14 — the firm at a glance, by branch. */
function r14(data: TsReportData): Body {
  const cells = dayCells(data);
  const byOffice = groupBy(data.people, (p) => p.officeCode ?? '—');
  const today = istDayOf(data.now);
  const summarise = (people: TsPerson[]) => {
    const ids = new Set(people.map((p) => p.id));
    const cs = people.flatMap((p) => cells.get(p.id) ?? []);
    const due = cs.filter((c) => c.required && c.day < today);
    const ls = data.lines.filter((l) => ids.has(l.employeeId));
    const approved = ls.filter((l) => l.status === 'approved');
    const avail = sumBy(cs, (c) => c.availableMinutes);
    return {
      people: people.length,
      filing: ratio(due.filter((c) => c.onTime).length, due.length),
      owed: cs.filter(isOwed).length,
      hours: h(sumBy(ls, (l) => l.minutes)),
      billable: h(
        sumBy(
          approved.filter((l) => l.billingClass === 'billable'),
          (l) => l.minutes,
        ),
      ),
      utilisation: ratio(
        sumBy(
          approved.filter((l) => UTILISED.has(l.billingClass)),
          (l) => l.minutes,
        ),
        avail,
      ),
      pending: ls.filter((l) => l.status === 'submitted').length,
    };
  };
  const rows = [...byOffice]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([office, people]) => ({ office, ...summarise(people) }));
  const firm = summarise(data.people);
  const over = data.engagements.filter(
    (e) => e.budgetMinutes && e.approvedMinutes + e.pendingMinutes > e.budgetMinutes,
  ).length;
  const overdue = data.tasks.filter(
    (t) => t.status !== 'done' && t.status !== 'cancelled' && t.dueDate && t.dueDate < today,
  ).length;
  return {
    columns: [
      { key: 'office', label: 'Branch', kind: 'text' },
      { key: 'people', label: 'People', kind: 'number' },
      { key: 'filing', label: 'Filing compliance', kind: 'percent' },
      { key: 'owed', label: 'Days owed', kind: 'number' },
      { key: 'hours', label: 'Hours logged', kind: 'hours' },
      { key: 'billable', label: 'Billable (approved)', kind: 'hours' },
      { key: 'utilisation', label: 'Utilisation', kind: 'percent' },
      { key: 'pending', label: 'Lines to approve', kind: 'number' },
    ],
    rows,
    totals: { office: 'Firm', ...firm },
    tiles: [
      { label: 'Filing compliance', value: firm.filing, kind: 'percent' },
      { label: 'Utilisation', value: firm.utilisation, kind: 'percent' },
      { label: 'Hours logged', value: firm.hours, kind: 'hours' },
      { label: 'Days owed', value: firm.owed, kind: 'number' },
      { label: 'Lines to approve', value: firm.pending, kind: 'number' },
      { label: 'Engagements over budget', value: over, kind: 'number' },
      { label: 'Overdue tasks', value: overdue, kind: 'number' },
    ],
  };
}

// ── Export ─────────────────────────────────────────────────────────────────

export function cellText(v: TsReportCell, kind: TsReportColumn['kind']): string {
  if (v === null || v === undefined || v === '') return '';
  if (typeof v === 'number') {
    if (kind === 'percent') return `${Math.round(v * 1000) / 10}%`;
    if (kind === 'hours') return v.toFixed(2);
    if (kind === 'money')
      return v.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return String(v);
  }
  return v;
}

function table(r: TsReport): string[][] {
  const head = r.columns.map((c) => c.label);
  const body = r.rows.map((row) => r.columns.map((c) => cellText(row[c.key] ?? null, c.kind)));
  const tot = r.totals ? [r.columns.map((c) => cellText(r.totals![c.key] ?? null, c.kind))] : [];
  return [head, ...body, ...tot];
}

export function reportCsv(r: TsReport): string {
  const esc = (s: string): string => {
    // A leading = + - @ would run as a formula in a spreadsheet.
    const safe = /^[=+\-@\t\r]/.test(s) && !/^-?\d/.test(s) ? `'${s}` : s;
    return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  const lines = [
    `${r.code} ${r.title}`,
    `${r.from} to ${r.to}`,
    '',
    ...table(r).map((row) => row.map(esc).join(',')),
  ];
  if (r.note) lines.push('', r.note);
  return `${lines.join('\r\n')}\r\n`;
}

export function reportXlsx(r: TsReport): Buffer {
  const head = r.columns.map((c) => c.label);
  const raw = (row: Record<string, TsReportCell>) =>
    r.columns.map((c) => {
      const v = row[c.key];
      if (v === null || v === undefined) return '';
      if (typeof v === 'string' && /^[=+\-@]/.test(v)) return `'${v}`;
      return v;
    });
  const aoa: (string | number)[][] = [
    [`${r.code} ${r.title}`],
    [`${r.from} to ${r.to}`],
    [],
    head,
    ...r.rows.map(raw),
    ...(r.totals ? [raw(r.totals)] : []),
    ...(r.note ? [[], [r.note]] : []),
  ];
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws['!cols'] = r.columns.map((c) => ({ wch: c.kind === 'text' ? 24 : 12 }));
  // Percent and hours columns as numbers with a format.
  r.columns.forEach((c, ci) => {
    const fmt =
      c.kind === 'percent' ? '0.0%' : c.kind === 'hours' || c.kind === 'money' ? '#,##0.00' : null;
    if (!fmt) return;
    for (let ri = 4; ri < 4 + r.rows.length + (r.totals ? 1 : 0); ri++) {
      const cell = ws[XLSX.utils.encode_cell({ r: ri, c: ci })];
      if (cell && typeof cell.v === 'number') cell.z = fmt;
    }
  });
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, r.code);
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}

/** A plain table PDF, A4; wide reports shrink and clip their cells. */
export function reportPdf(r: TsReport, firmName: string): Buffer {
  const rows = table(r);
  const usable = A4.w - MARGIN * 2;
  const n = r.columns.length;
  const size = n > 16 ? 5 : n > 10 ? 6 : n > 7 ? 7 : 8;
  // Text columns get twice the room of numbers.
  const weights = r.columns.map((c) => (c.kind === 'text' ? 2 : 1));
  const unit = usable / weights.reduce((s, w) => s + w, 0);
  const widths = weights.map((w) => w * unit);
  const xs = widths.map((_, i) => MARGIN + widths.slice(0, i).reduce((s, w) => s + w, 0));
  const fit = (s: string, w: number, bold: boolean): string => {
    if (textWidth(s, size, bold) <= w - 3) return s;
    let t = s;
    while (t.length > 1 && textWidth(`${t}...`, size, bold) > w - 3) t = t.slice(0, -1);
    return `${t}...`;
  };
  const pages: Page[] = [];
  let page = new Page();
  let y = 0;
  const lineH = size + 4;
  const header = (first: boolean): void => {
    y = A4.h - MARGIN;
    if (first) {
      page.text(MARGIN, y, firmName, 10, true);
      y -= 14;
      page.text(MARGIN, y, `${r.code} — ${r.title}`, 12, true);
      y -= 14;
      page.text(MARGIN, y, `${r.from} to ${r.to}`, 8);
      y -= 16;
    }
    rows[0]!.forEach((s, i) => {
      const num =
        r.columns[i]!.kind !== 'text' &&
        r.columns[i]!.kind !== 'status' &&
        r.columns[i]!.kind !== 'date';
      const t = fit(s, widths[i]!, true);
      if (num) page.right(xs[i]! + widths[i]! - 2, y, t, size, true);
      else page.text(xs[i]!, y, t, size, true);
    });
    y -= 4;
    page.rule(MARGIN, y, A4.w - MARGIN, y);
    y -= lineH;
  };
  header(true);
  rows.slice(1).forEach((row, ri) => {
    if (y < MARGIN + 24) {
      pages.push(page);
      page = new Page();
      header(false);
    }
    const isTotal = !!r.totals && ri === rows.length - 2;
    if (isTotal) {
      page.rule(MARGIN, y + lineH - 3, A4.w - MARGIN, y + lineH - 3);
    }
    row.forEach((s, i) => {
      const kind = r.columns[i]!.kind;
      const num = kind !== 'text' && kind !== 'status' && kind !== 'date';
      const t = fit(s, widths[i]!, isTotal);
      if (num) page.right(xs[i]! + widths[i]! - 2, y, t, size, isTotal);
      else page.text(xs[i]!, y, t, size, isTotal);
    });
    y -= lineH;
  });
  if (r.note) {
    if (y < MARGIN + 30) {
      pages.push(page);
      page = new Page();
      y = A4.h - MARGIN;
    }
    y -= 6;
    for (const line of wrapToWidth(r.note, usable, 7).slice(0, 4)) {
      page.text(MARGIN, y, line, 7, false, true);
      y -= 9;
    }
  }
  pages.forEach((p, i) => p.right(A4.w - MARGIN, MARGIN - 20, `Page ${i + 1}`, 7));
  page.right(A4.w - MARGIN, MARGIN - 20, `Page ${pages.length + 1}`, 7);
  pages.push(page);
  return assemble(pages);
}
