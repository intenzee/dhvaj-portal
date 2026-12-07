import * as XLSX from 'xlsx';
import type {
  TeamWorkDeadline,
  TeamWorkFiling,
  TeamWorkPeriod,
  TeamWorkRow,
  TeamWorkTask,
} from '@hsdg/contracts';

/** Pure helpers for Team work (change list 13) — tested in team-work.spec.ts. */

const iso = (d: Date): string => d.toISOString().slice(0, 10);
const utc = (y: number, m: number, d: number): Date => new Date(Date.UTC(y, m, d));

/** The period picker's days, from `today` (YYYY-MM-DD, IST): Monday–Sunday, the month, the quarter, the April–March year. */
export function periodRange(period: TeamWorkPeriod, today: string): { from: string; to: string } {
  const [y, m, d] = today.split('-').map(Number) as [number, number, number];
  const t = utc(y, m - 1, d);
  if (period === 'week') {
    const dow = (t.getUTCDay() + 6) % 7; // Monday = 0
    return { from: iso(utc(y, m - 1, d - dow)), to: iso(utc(y, m - 1, d - dow + 6)) };
  }
  if (period === 'month') return { from: iso(utc(y, m - 1, 1)), to: iso(utc(y, m, 0)) };
  if (period === 'quarter') {
    const q0 = Math.floor((m - 1) / 3) * 3;
    return { from: iso(utc(y, q0, 1)), to: iso(utc(y, q0 + 3, 0)) };
  }
  const fy = m >= 4 ? y : y - 1;
  return { from: iso(utc(fy, 3, 1)), to: iso(utc(fy + 1, 2, 31)) };
}

/** Adds `days` to a YYYY-MM-DD date. Pure. */
export function addDays(day: string, days: number): string {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  return iso(utc(y, m - 1, d + days));
}

/** Most overdue first, then most open, then by name. Pure. */
export function byMostOverdue(a: TeamWorkRow, b: TeamWorkRow): number {
  return (
    b.overdueTasks - a.overdueTasks ||
    b.openTasks - a.openTasks ||
    a.fullName.localeCompare(b.fullName)
  );
}

/**
 * The next 30 days: their open tasks due then and the statutory dates of the
 * filings they prepare or review, soonest first. Pure.
 */
export function next30(
  tasks: TeamWorkTask[],
  filings: TeamWorkFiling[],
  today: string,
): TeamWorkDeadline[] {
  const end = addDays(today, 30);
  const inWindow = (d: string | null): d is string => !!d && d >= today && d <= end;
  const out: TeamWorkDeadline[] = [];
  const seen = new Set<string>();
  for (const f of filings) {
    const date = f.filing?.statutoryDate ?? null;
    if (!inWindow(date)) continue;
    seen.add(f.id);
    out.push({
      date,
      label: [f.filing?.formLabel, f.filing?.periodLabel].filter(Boolean).join(' · ') || f.title,
      entityName: f.entityName,
      engagementId: f.engagementId,
      href: f.href,
      kind: 'filing',
    });
  }
  for (const t of tasks) {
    if (seen.has(t.id) || !inWindow(t.dueDate)) continue;
    out.push({
      date: t.dueDate,
      label: t.title,
      entityName: t.entityName,
      engagementId: t.engagementId,
      href: t.href,
      kind: 'task',
    });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.label.localeCompare(b.label));
}

const hours = (minutes: number): number => Math.round((minutes / 60) * 100) / 100;

const TIMESHEET_LABEL: Record<string, string> = {
  draft: 'Draft',
  submitted: 'Submitted',
  approved: 'Approved',
  returned: 'Returned',
  not_filed: 'Not filed',
};

/** The Team work list as an Excel workbook. Pure. */
export function teamWorkWorkbook(rows: TeamWorkRow[], today: string): Buffer {
  const head = [
    'Name',
    'Employee code',
    'Office',
    'Grade',
    'Roles',
    'Reports to',
    'Teams',
    'Working on now',
    'Open tasks',
    'Overdue',
    'Due this week',
    'Done this month',
    'Hours this week',
    'Expected hours',
    'Timesheet day',
    'Timesheet',
    'On leave today',
    'Active engagements',
  ];
  const body = rows.map((r) => [
    r.fullName,
    r.employeeCode,
    r.officeName ?? '',
    r.gradeName ?? '',
    r.roles.join(', '),
    r.reportsToName ?? '',
    r.teamNames.join(', '),
    r.workingOn
      ? `${r.workingOn.taskTitle ?? r.workingOn.engagementCode} · ${r.workingOn.entityName}`
      : r.workingElsewhere
        ? 'Other work'
        : '',
    r.openTasks,
    r.overdueTasks,
    r.dueThisWeek,
    r.doneThisMonth,
    hours(r.weekMinutes),
    hours(r.expectedWeekMinutes),
    r.timesheetDay ?? '',
    r.timesheetStatus ? (TIMESHEET_LABEL[r.timesheetStatus] ?? r.timesheetStatus) : '',
    r.onLeaveToday ? 'Yes' : '',
    r.activeEngagements,
  ]);
  const ws = XLSX.utils.aoa_to_sheet([[`Team work — ${today}`], [], head, ...body]);
  ws['!cols'] = head.map((h, i) => ({ wch: i === 0 || i === 7 ? 30 : Math.max(12, h.length + 2) }));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Team work');
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}
