import {
  addDays,
  hoursText,
  type ActivityCode,
  type TimesheetLine,
  type TsDayStatus,
  type TsLineStatus,
  type TsReportCell,
  type TsReportColumn,
  type TsReportFilters,
} from '@hsdg/contracts';

/** The badge tone of a day's status. */
export const DAY_TONE: Record<TsDayStatus, string> = {
  missing: 'danger',
  draft: 'warn',
  submitted: 'info',
  approved: 'success',
  returned: 'danger',
  locked: 'success',
  not_filed: 'danger',
  holiday: 'neutral',
  leave: 'neutral',
  weekly_off: 'neutral',
  future: 'neutral',
  not_required: 'neutral',
};

/** The filing grid's cell colour of a day's status. */
export const DAY_CELL: Record<TsDayStatus, string> = {
  missing: 'bg-danger-50 text-danger-700',
  draft: 'bg-warning-50 text-warning-700',
  submitted: 'bg-primary-50 text-primary-700',
  approved: 'bg-success-50 text-success-700',
  returned: 'bg-danger-50 text-danger-700',
  locked: 'bg-success-50 text-success-700',
  not_filed: 'bg-danger-100 text-danger-700',
  holiday: 'bg-surface-sunken text-ink-muted',
  leave: 'bg-surface-sunken text-ink-muted',
  weekly_off: 'bg-surface-sunken text-ink-faint',
  future: 'text-ink-faint',
  not_required: 'text-ink-faint',
};

export const LINE_TONE: Record<TsLineStatus, string> = {
  draft: 'warn',
  submitted: 'info',
  approved: 'success',
  returned: 'danger',
};

/** "7.5h"; "—" for nothing. */
export function hrs(minutes: number | null | undefined): string {
  return minutes ? hoursText(minutes) : '—';
}

/** Monday … Sunday of the week starting on `weekStart`. */
export function weekDays(weekStart: string): string[] {
  return Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
}

/** The activities that fit a line's kind, in their order. Pure — tested. */
export function activitiesFor(
  all: readonly ActivityCode[],
  kind: 'engagement' | 'one_time',
): ActivityCode[] {
  return all
    .filter((a) => a.active && (a.appliesTo === 'both' || a.appliesTo === kind))
    .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
}

/** What a line is about, in one line. Pure — tested. */
export function lineTitle(
  l: Pick<TimesheetLine, 'kind' | 'clientName' | 'engagementCode' | 'taskTitle' | 'oneTimeTitle'>,
): string {
  if (l.kind === 'one_time') return l.oneTimeTitle ?? 'One-time task';
  return [l.clientName, l.engagementCode, l.taskTitle].filter(Boolean).join(' · ') || 'Engagement';
}

/** The query string of a report's filters (empty ones left out). Pure — tested. */
export function filterQuery(f: TsReportFilters): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(f)) if (v) p.set(k, String(v));
  return p.toString();
}

/** A report cell as shown on screen. Pure — tested. */
export function cellShown(v: TsReportCell | undefined, kind: TsReportColumn['kind']): string {
  if (v === null || v === undefined || v === '') return '—';
  if (typeof v !== 'number') return v;
  switch (kind) {
    case 'percent':
      return `${Math.round(v * 1000) / 10}%`;
    case 'hours':
      return `${Math.round(v * 100) / 100}h`;
    case 'money':
      return `₹${v.toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;
    default:
      return String(v);
  }
}

/** The first and last day of a month ("2026-11"). Pure — tested. */
export function monthRange(month: string): { from: string; to: string } {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, '0')}` };
}
