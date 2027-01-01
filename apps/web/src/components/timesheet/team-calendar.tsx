'use client';

import { Fragment, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import {
  BILLING_CLASS_LABEL,
  TS_DAY_STATUS_CODE,
  TS_DAY_STATUS_LABEL,
  TS_LINE_STATUS_LABEL,
  addDays,
  hoursText,
  weekStartOf,
  type TeamCalendar,
  type TimesheetDayView,
  type TsDayStatus,
} from '@hsdg/contracts';
import { apiFetch, ApiError } from '@/lib/api';
import { cn } from '@/lib/cn';
import { istToday } from '@/lib/people';
import { dayLabel } from '@/lib/attendance';
import { DAY_CELL, LINE_TONE, lineTitle } from '@/lib/timesheet';
import { useIsPhone } from '@/lib/use-is-phone';
import { Badge, Button, Card, EmptyState, Spinner } from '@/components/ui';

function TheirDay({ employeeId, day }: { employeeId: string; day: string }): JSX.Element {
  const q = useQuery({
    queryKey: ['timesheet', 'day', day, employeeId],
    queryFn: () => apiFetch<TimesheetDayView>(`/timesheet/day/${day}?employeeId=${employeeId}`),
  });
  if (q.isLoading) return <Spinner />;
  if (!q.data)
    return (
      <p className="text-sm text-ink-muted">
        {q.error instanceof ApiError ? q.error.message : 'Could not load the day.'}
      </p>
    );
  const v = q.data;
  return (
    <div className="space-y-2">
      <p className="text-sm font-medium text-ink">
        {dayLabel(v.day, true)} · {TS_DAY_STATUS_LABEL[v.status]} · {hoursText(v.totalMinutes)} of{' '}
        {hoursText(v.standardMinutes)}
      </p>
      {v.shortfallReason && (
        <p className="text-xs text-ink-muted">Short day: {v.shortfallReason}</p>
      )}
      {v.lines.length === 0 ? (
        <p className="text-sm text-ink-muted">Nothing logged.</p>
      ) : (
        <ul className="divide-y divide-line rounded-lg border border-line bg-surface">
          {v.lines.map((l) => (
            <li key={l.id} className="flex items-start justify-between gap-3 px-3 py-2">
              <div className="min-w-0">
                <p className="truncate text-sm text-ink">{lineTitle(l)}</p>
                <p className="truncate text-xs text-ink-muted">
                  {l.activityName} · {BILLING_CLASS_LABEL[l.billingClass]}
                  {l.note ? ` · ${l.note}` : ''}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <span className="text-sm">{hoursText(l.minutes)}</span>
                <Badge tone={LINE_TONE[l.status]}>{TS_LINE_STATUS_LABEL[l.status]}</Badge>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const KEY: TsDayStatus[] = [
  'approved',
  'submitted',
  'draft',
  'returned',
  'missing',
  'not_filed',
  'leave',
  'holiday',
];

/** Who filed which day: the team, a week or two at a time. */
export function TeamTimesheetCalendar(): JSX.Element {
  const today = istToday();
  const [start, setStart] = useState(weekStartOf(addDays(today, -7)));
  const end = addDays(start, 13);
  const phone = useIsPhone();
  const [open, setOpen] = useState<{ employeeId: string; day: string } | null>(null);
  const q = useQuery({
    queryKey: ['timesheet', 'team', start, end],
    queryFn: () => apiFetch<TeamCalendar>(`/timesheet/team?from=${start}&to=${end}`),
  });
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1">
          <Button
            size="sm"
            variant="secondary"
            aria-label="Earlier"
            onClick={() => setStart(addDays(start, -14))}
          >
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <span className="px-2 text-sm text-ink">
            {dayLabel(start)} – {dayLabel(end, true)}
          </span>
          <Button
            size="sm"
            variant="secondary"
            aria-label="Later"
            disabled={end >= today}
            onClick={() => setStart(addDays(start, 14))}
          >
            <ChevronRight className="h-4 w-4" />
          </Button>
        </div>
        <div className="flex flex-wrap gap-1.5 text-xs">
          {KEY.map((s) => (
            <span key={s} className={cn('rounded px-1.5 py-0.5', DAY_CELL[s])}>
              {TS_DAY_STATUS_CODE[s]} {TS_DAY_STATUS_LABEL[s]}
            </span>
          ))}
        </div>
      </div>
      {q.isLoading && <Spinner label="Loading the team…" />}
      {q.isError && (
        <EmptyState>
          {q.error instanceof ApiError ? q.error.message : 'Could not load the team.'}
        </EmptyState>
      )}
      {q.data && q.data.people.length === 0 && (
        <EmptyState>Nobody reports to you yet (People → reporting line).</EmptyState>
      )}
      {q.data && phone && (
        <ul className="space-y-2.5">
          {q.data.people.map((p) => (
            <li
              key={p.employeeId}
              className="rounded-xl border border-line-strong bg-surface px-3.5 py-3"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-[15px] font-semibold text-ink">{p.employeeName}</p>
                  <p className="text-[13px] text-ink-muted">
                    {[p.employeeCode, p.gradeName, p.officeCode].filter(Boolean).join(' · ')}
                  </p>
                </div>
                <Badge tone={p.owed > 0 ? 'danger' : 'neutral'} className="shrink-0">
                  {p.owed} owed
                </Badge>
              </div>
              <div className="mt-2.5 grid grid-cols-7 gap-1">
                {p.days.map((d) => {
                  const on = open?.employeeId === p.employeeId && open.day === d.day;
                  return (
                    <button
                      key={d.day}
                      type="button"
                      aria-label={`${p.employeeName}, ${d.day}: ${TS_DAY_STATUS_LABEL[d.status]}`}
                      aria-expanded={on}
                      onClick={() => setOpen(on ? null : { employeeId: p.employeeId, day: d.day })}
                      className={cn(
                        'flex min-h-11 flex-col items-center justify-center rounded-lg text-[11px]',
                        DAY_CELL[d.status],
                        on && 'ring-2 ring-primary-500',
                      )}
                    >
                      <span>{Number(d.day.slice(8))}</span>
                      <span className="font-semibold">
                        {d.status === 'not_required' || d.status === 'future'
                          ? ''
                          : TS_DAY_STATUS_CODE[d.status]}
                      </span>
                    </button>
                  );
                })}
              </div>
              {open?.employeeId === p.employeeId && (
                <div className="mt-3 border-t border-line pt-3">
                  <TheirDay employeeId={p.employeeId} day={open.day} />
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {q.data && !phone && q.data.people.length > 0 && (
        <Card className="overflow-x-auto">
          <table className="min-w-full text-xs">
            <thead>
              <tr className="border-b border-line bg-surface-raised text-ink-muted">
                <th className="sticky left-0 bg-surface-raised px-3 py-2 text-left font-medium">
                  Person
                </th>
                {q.data.days.map((d) => (
                  <th key={d} className="px-1 py-2 text-center font-medium">
                    {dayLabel(d).replace(/ \w+$/, '')}
                  </th>
                ))}
                <th className="px-3 py-2 text-right font-medium">Owed</th>
              </tr>
            </thead>
            <tbody>
              {q.data.people.map((p) => (
                <Fragment key={p.employeeId}>
                  <tr className="border-b border-line">
                    <td className="sticky left-0 bg-surface px-3 py-1.5">
                      <p className="whitespace-nowrap font-medium text-ink">{p.employeeName}</p>
                      <p className="text-ink-muted">
                        {[p.employeeCode, p.gradeName, p.officeCode].filter(Boolean).join(' · ')}
                      </p>
                    </td>
                    {p.days.map((d) => {
                      const on = open?.employeeId === p.employeeId && open.day === d.day;
                      return (
                        <td key={d.day} className="px-0.5 py-1 text-center">
                          <button
                            type="button"
                            title={`${TS_DAY_STATUS_LABEL[d.status]}${d.minutes ? ` · ${hoursText(d.minutes)}` : ''}`}
                            aria-label={`${p.employeeName}, ${d.day}: ${TS_DAY_STATUS_LABEL[d.status]}`}
                            aria-expanded={on}
                            onClick={() =>
                              setOpen(on ? null : { employeeId: p.employeeId, day: d.day })
                            }
                            className={cn(
                              'w-9 rounded px-1 py-1 font-medium',
                              DAY_CELL[d.status],
                              on && 'ring-2 ring-primary-500',
                            )}
                          >
                            {d.status === 'not_required' || d.status === 'future'
                              ? ''
                              : TS_DAY_STATUS_CODE[d.status]}
                          </button>
                        </td>
                      );
                    })}
                    <td
                      className={cn(
                        'px-3 py-1.5 text-right font-semibold',
                        p.owed > 0 ? 'text-danger-700' : 'text-ink-muted',
                      )}
                    >
                      {p.owed}
                    </td>
                  </tr>
                  {open?.employeeId === p.employeeId && (
                    <tr className="border-b border-line bg-surface-sunken/40">
                      <td colSpan={q.data.days.length + 2} className="px-4 py-3">
                        <TheirDay employeeId={p.employeeId} day={open.day} />
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
        </Card>
      )}
    </div>
  );
}
