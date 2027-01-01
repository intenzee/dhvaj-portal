'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, Download } from 'lucide-react';
import type { TeamWorkList, TeamWorkRow } from '@hsdg/contracts';
import { apiFetch, ApiError, downloadFile } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { DaySummaryCard } from './day-summary';
import { LeaveHandovers } from './leave-handover';
import { hasRole } from '@/lib/principal';
import { formatDate } from '@/lib/format';
import {
  NO_FILTERS,
  TEAM_WORK_ROLES,
  ROLE_LABEL,
  TIMESHEET_LABEL,
  filterOptions,
  TEAM_WORK_REFUSED,
  filterTeamWork,
  hoursLabel,
  sortTeamWork,
  type TeamWorkFilters,
  type TeamWorkSortKey,
} from '@/lib/team-work';
import { Badge, Button, Card, EmptyState, PageHeader, Spinner } from '@/components/ui';
import { TableCards } from '@/components/phone';

const field =
  'rounded-lg border border-line-strong bg-surface px-2.5 py-1.5 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-primary-500/40';

/** What their running timer is on: the task and client on your work, else just "Other work". */
export function WorkingOn({ row }: { row: TeamWorkRow }): JSX.Element {
  if (row.workingOn) {
    return (
      <Link
        href={`/engagements/${row.workingOn.engagementId}`}
        className="text-primary-700 hover:underline"
      >
        {row.workingOn.taskTitle ?? row.workingOn.engagementCode}
        <span className="block text-xs text-ink-muted">{row.workingOn.entityName}</span>
      </Link>
    );
  }
  if (row.workingElsewhere) return <span className="text-ink-muted">Other work</span>;
  return <span className="text-ink-subtle">—</span>;
}

function SortHeader({
  label,
  k,
  sort,
  onSort,
  className,
}: {
  label: string;
  k: TeamWorkSortKey;
  sort: { key: TeamWorkSortKey; dir: 'asc' | 'desc' } | null;
  onSort: (k: TeamWorkSortKey) => void;
  className?: string;
}): JSX.Element {
  const on = sort?.key === k;
  return (
    <th
      scope="col"
      data-cell={k === 'name' || k === 'timesheet' ? undefined : 'stat'}
      className={className ?? 'px-3 py-2 text-right'}
      aria-sort={on ? (sort!.dir === 'asc' ? 'ascending' : 'descending') : 'none'}
    >
      <button
        type="button"
        onClick={() => onSort(k)}
        className="inline-flex items-center gap-1 font-medium hover:text-ink"
      >
        {label}
        {on &&
          (sort!.dir === 'asc' ? (
            <ArrowUp className="h-3 w-3" aria-hidden />
          ) : (
            <ArrowDown className="h-3 w-3" aria-hidden />
          ))}
      </button>
    </th>
  );
}

/**
 * Change list 13 — Team work. One row per person you look after: the Managing
 * Partner sees everyone; a partner or a manager sees the people below them and
 * anyone working on their clients. Most overdue first.
 */
export function TeamWorkScreen(): JSX.Element {
  const { principal } = useAuth();
  const allowed = hasRole(principal, ...TEAM_WORK_ROLES);
  const [filters, setFilters] = useState<TeamWorkFilters>(NO_FILTERS);
  const [sort, setSort] = useState<{ key: TeamWorkSortKey; dir: 'asc' | 'desc' } | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const q = useQuery({
    queryKey: ['team-work', 'people'],
    queryFn: () => apiFetch<TeamWorkList>('/team-work/people'),
    enabled: allowed,
  });
  const rows = q.data?.rows;
  const options = useMemo(() => filterOptions(rows ?? []), [rows]);
  const shown = useMemo(() => {
    const f = filterTeamWork(rows ?? [], filters);
    return sort ? sortTeamWork(f, sort.key, sort.dir) : f;
  }, [rows, filters, sort]);

  if (!allowed) {
    return (
      <div>
        <PageHeader title="Team work" />
        <EmptyState>{TEAM_WORK_REFUSED}</EmptyState>
      </div>
    );
  }

  const onSort = (key: TeamWorkSortKey): void =>
    setSort((s) =>
      s?.key === key
        ? { key, dir: s.dir === 'asc' ? 'desc' : 'asc' }
        : { key, dir: key === 'name' || key === 'timesheet' ? 'asc' : 'desc' },
    );
  const set = (k: keyof TeamWorkFilters) => (v: string) => setFilters((f) => ({ ...f, [k]: v }));

  const download = async (): Promise<void> => {
    setDownloading(true);
    setError(null);
    try {
      await downloadFile('/team-work/people/export', 'team-work.xlsx');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Download failed.');
    } finally {
      setDownloading(false);
    }
  };

  return (
    <div>
      <PageHeader
        title="Team work"
        subtitle={
          q.data?.scope === 'all'
            ? 'Everyone in the firm: what they are on, what is left and what is late.'
            : 'The people who report to you and everyone working on your clients. Work on other partners’ clients shows only as counts.'
        }
        actions={
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void download()}
            disabled={downloading}
          >
            <Download className="h-4 w-4" aria-hidden /> {downloading ? 'Preparing…' : 'Excel'}
          </Button>
        }
      />
      {error && <p className="mb-3 text-sm text-danger-700">{error}</p>}
      <DaySummaryCard />
      <LeaveHandovers />

      <div className="filter-grid mb-4 flex flex-wrap items-end gap-2">
        <input
          type="search"
          aria-label="Search name or employee code"
          placeholder="Search name or employee code"
          className={`${field} w-64`}
          value={filters.search}
          onChange={(e) => set('search')(e.target.value)}
        />
        <select
          aria-label="Office"
          className={field}
          value={filters.officeId}
          onChange={(e) => set('officeId')(e.target.value)}
        >
          <option value="">All offices</option>
          {options.offices.map((o) => (
            <option key={o.id} value={o.id}>
              {o.name}
            </option>
          ))}
        </select>
        <select
          aria-label="Role"
          className={field}
          value={filters.role}
          onChange={(e) => set('role')(e.target.value)}
        >
          <option value="">All roles</option>
          {options.roles.map((r) => (
            <option key={r} value={r}>
              {ROLE_LABEL[r] ?? r}
            </option>
          ))}
        </select>
        <select
          aria-label="Team"
          className={field}
          value={filters.teamId}
          onChange={(e) => set('teamId')(e.target.value)}
        >
          <option value="">All teams</option>
          {options.teams.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </select>
        <select
          aria-label="Reports to"
          className={field}
          value={filters.reportsToId}
          onChange={(e) => set('reportsToId')(e.target.value)}
        >
          <option value="">Anyone they report to</option>
          {options.reportsTo.map((b) => (
            <option key={b.id} value={b.id}>
              {b.name}
            </option>
          ))}
        </select>
        {(filters !== NO_FILTERS || sort) && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setFilters(NO_FILTERS);
              setSort(null);
            }}
          >
            Clear
          </Button>
        )}
      </div>

      {q.isLoading ? (
        <Spinner />
      ) : q.isError ? (
        <EmptyState>
          {q.error instanceof ApiError ? q.error.message : 'Could not load your team.'}
        </EmptyState>
      ) : shown.length === 0 ? (
        <EmptyState>{rows?.length ? 'Nobody matches.' : 'Nobody to show yet.'}</EmptyState>
      ) : (
        <Card className="overflow-x-auto">
          <TableCards className="md:overflow-visible">
            <table className="w-full text-sm">
              <thead className="border-b border-line bg-surface-sunken text-xs text-ink-muted">
                <tr>
                  <SortHeader
                    label="Name"
                    k="name"
                    sort={sort}
                    onSort={onSort}
                    className="px-3 py-2 text-left"
                  />
                  <th scope="col" className="px-3 py-2 text-left">
                    Working on now
                  </th>
                  <SortHeader label="Open" k="open" sort={sort} onSort={onSort} />
                  <SortHeader label="Overdue" k="overdue" sort={sort} onSort={onSort} />
                  <SortHeader label="Due this week" k="dueWeek" sort={sort} onSort={onSort} />
                  <SortHeader label="Done this month" k="doneMonth" sort={sort} onSort={onSort} />
                  <SortHeader label="Hours this week" k="hours" sort={sort} onSort={onSort} />
                  <SortHeader
                    label="Timesheet"
                    k="timesheet"
                    sort={sort}
                    onSort={onSort}
                    className="px-3 py-2 text-left"
                  />
                  <th scope="col" className="px-3 py-2 text-left">
                    Today
                  </th>
                </tr>
              </thead>
              <tbody>
                {shown.map((r) => {
                  const ts = r.timesheetStatus ? TIMESHEET_LABEL[r.timesheetStatus] : null;
                  return (
                    <tr
                      key={r.employeeId}
                      className="border-b border-line last:border-0 hover:bg-surface-raised"
                    >
                      <td className="px-3 py-2">
                        <Link
                          href={`/team-work/${r.employeeId}`}
                          className="font-medium text-primary-700 hover:underline"
                        >
                          {r.fullName}
                        </Link>
                        <span className="block text-xs text-ink-muted">
                          {[
                            r.roles.map((x) => ROLE_LABEL[x] ?? x).join(', ') || r.gradeName,
                            r.employeeCode,
                            r.officeName,
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                          {q.data?.scope === 'lead' && !r.reportee && ' · on your clients'}
                        </span>
                      </td>
                      <td className="px-3 py-2">
                        <WorkingOn row={r} />
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums">{r.openTasks}</td>
                      <td className="px-3 py-2 text-right tabular-nums">
                        {r.overdueTasks > 0 ? <Badge tone="danger">{r.overdueTasks}</Badge> : 0}
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums">{r.dueThisWeek}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{r.doneThisMonth}</td>
                      <td className="px-3 py-2 text-right tabular-nums">
                        {hoursLabel(r.weekMinutes)}
                        <span className="text-ink-muted">
                          {' '}
                          / {hoursLabel(r.expectedWeekMinutes)}
                        </span>
                      </td>
                      <td className="px-3 py-2">
                        {ts ? (
                          <span
                            title={r.timesheetDay ? `For ${formatDate(r.timesheetDay)}` : undefined}
                          >
                            <Badge tone={ts.tone}>{ts.label}</Badge>
                          </span>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td className="px-3 py-2">
                        {r.onLeaveToday ? <Badge tone="warn">On leave</Badge> : 'In'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </TableCards>
        </Card>
      )}
    </div>
  );
}
