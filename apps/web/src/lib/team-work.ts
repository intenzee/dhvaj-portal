import { ROLE, type RoleSlug, type TeamWorkRow, type TeamWorkTask } from '@hsdg/contracts';

/** Change list 13 — Team work: the list's filters, sorting and the person page's groups. Pure. */

/** Who has Team work: the Managing Partner, administrators, partners and managers. */
export const TEAM_WORK_ROLES: RoleSlug[] = [
  ROLE.managingPartner,
  ROLE.admin,
  ROLE.partner,
  ROLE.manager,
];
export const TEAM_WORK_REFUSED =
  'Team work is for the Managing Partner, administrators, partners and managers.';

export interface TeamWorkFilters {
  search: string;
  officeId: string;
  role: string;
  teamId: string;
  reportsToId: string;
}

export const NO_FILTERS: TeamWorkFilters = {
  search: '',
  officeId: '',
  role: '',
  teamId: '',
  reportsToId: '',
};

/** Name or employee code, then office, role, team and reporting partner. */
export function filterTeamWork(rows: TeamWorkRow[], f: TeamWorkFilters): TeamWorkRow[] {
  const q = f.search.trim().toLowerCase();
  return rows.filter(
    (r) =>
      (!q || r.fullName.toLowerCase().includes(q) || r.employeeCode.toLowerCase().includes(q)) &&
      (!f.officeId || r.officeId === f.officeId) &&
      (!f.role || r.roles.includes(f.role)) &&
      (!f.teamId || r.teamIds.includes(f.teamId)) &&
      (!f.reportsToId || r.reportsToId === f.reportsToId),
  );
}

export type TeamWorkSortKey =
  'name' | 'open' | 'overdue' | 'dueWeek' | 'doneMonth' | 'hours' | 'timesheet';

const SORT_VALUE: Record<TeamWorkSortKey, (r: TeamWorkRow) => number | string> = {
  name: (r) => r.fullName.toLowerCase(),
  open: (r) => r.openTasks,
  overdue: (r) => r.overdueTasks,
  dueWeek: (r) => r.dueThisWeek,
  doneMonth: (r) => r.doneThisMonth,
  hours: (r) => r.weekMinutes,
  timesheet: (r) => r.timesheetStatus ?? '',
};

/** Column sort; ties keep the most overdue first, then by name. */
export function sortTeamWork(
  rows: TeamWorkRow[],
  key: TeamWorkSortKey,
  dir: 'asc' | 'desc',
): TeamWorkRow[] {
  const v = SORT_VALUE[key];
  const sign = dir === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) => {
    const x = v(a);
    const y = v(b);
    const c =
      typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y));
    return sign * c || b.overdueTasks - a.overdueTasks || a.fullName.localeCompare(b.fullName);
  });
}

/** The pick-lists for the filters, from the rows themselves. */
export function filterOptions(rows: TeamWorkRow[]): {
  offices: Array<{ id: string; name: string }>;
  roles: string[];
  teams: Array<{ id: string; name: string }>;
  reportsTo: Array<{ id: string; name: string }>;
} {
  const offices = new Map<string, string>();
  const teams = new Map<string, string>();
  const bosses = new Map<string, string>();
  const roles = new Set<string>();
  for (const r of rows) {
    if (r.officeId) offices.set(r.officeId, r.officeName ?? r.officeId);
    r.teamIds.forEach((id, i) => teams.set(id, r.teamNames[i] ?? id));
    if (r.reportsToId) bosses.set(r.reportsToId, r.reportsToName ?? r.reportsToId);
    r.roles.forEach((x) => roles.add(x));
  }
  const list = (m: Map<string, string>) =>
    [...m].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
  return {
    offices: list(offices),
    roles: [...roles].sort(),
    teams: list(teams),
    reportsTo: list(bosses),
  };
}

/** "7h 30m" from minutes; "0h" for none. */
export function hoursLabel(minutes: number): string {
  const m = Math.max(0, Math.round(minutes));
  const h = Math.floor(m / 60);
  const r = m % 60;
  return r ? `${h}h ${r}m` : `${h}h`;
}

/** Share of `part` in `whole` as a whole percent, or null when there is no whole. */
export function percent(part: number, whole: number): number | null {
  return whole > 0 ? Math.round((part / whole) * 100) : null;
}

/** Monday of `today`'s week + 6 days: Sunday. */
function weekEnd(today: string): string {
  const d = new Date(`${today}T00:00:00Z`);
  const dow = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - dow + 6);
  return d.toISOString().slice(0, 10);
}

/** What each started status means, on the person's page. */
export const DOING_LABEL: Record<string, { label: string; tone: string }> = {
  in_progress: { label: 'In progress', tone: 'info' },
  paused: { label: 'Paused', tone: 'neutral' },
  blocked: { label: 'Waiting on client', tone: 'warn' },
  in_review: { label: 'In review', tone: 'info' },
};

/** Open tasks they have started, and those they have not. */
export function splitOpenTasks(tasks: TeamWorkTask[]): {
  doing: TeamWorkTask[];
  left: TeamWorkTask[];
} {
  return {
    doing: tasks.filter((t) => t.status !== 'todo'),
    left: tasks.filter((t) => t.status === 'todo'),
  };
}

/** Open tasks as overdue, due this week, and later (or undated). */
export function groupOpenTasks(
  tasks: TeamWorkTask[],
  today: string,
): { overdue: TeamWorkTask[]; thisWeek: TeamWorkTask[]; later: TeamWorkTask[] } {
  const end = weekEnd(today);
  const out = {
    overdue: [] as TeamWorkTask[],
    thisWeek: [] as TeamWorkTask[],
    later: [] as TeamWorkTask[],
  };
  for (const t of tasks) {
    if (t.dueDate && t.dueDate < today) out.overdue.push(t);
    else if (t.dueDate && t.dueDate <= end) out.thisWeek.push(t);
    else out.later.push(t);
  }
  return out;
}

export const ROLE_LABEL: Record<string, string> = {
  managing_partner: 'Managing Partner',
  admin: 'Administrator',
  partner: 'Partner',
  manager: 'Manager',
  senior: 'Senior',
  article: 'Article',
  accountant: 'Accountant',
  hr: 'HR',
};

export const TIMESHEET_LABEL: Record<string, { label: string; tone: string }> = {
  approved: { label: 'Approved', tone: 'success' },
  submitted: { label: 'Submitted', tone: 'info' },
  draft: { label: 'Draft', tone: 'warn' },
  returned: { label: 'Returned', tone: 'danger' },
  not_filed: { label: 'Not filed', tone: 'danger' },
};

export const LEAVE_LABEL: Record<string, string> = {
  casual: 'Casual',
  sick: 'Sick',
  earned: 'Earned',
  unpaid: 'Unpaid',
};
