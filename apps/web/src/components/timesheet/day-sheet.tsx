'use client';

import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Copy,
  Lock,
  Plus,
  Send,
  Trash2,
} from 'lucide-react';
import {
  BILLING_CLASS_LABEL,
  TS_DAY_STATUS_CODE,
  TS_DAY_STATUS_LABEL,
  TS_LINE_STATUS_LABEL,
  WORK_LOCATION_LABEL,
  addDays,
  hoursText,
  parseTsHours,
  weekStartOf,
  type PickTimesheetEngagement,
  type ReopenRequest,
  type TimesheetDayView,
  type TimesheetLine,
  type WeekGrid,
  type WorkLocation,
} from '@hsdg/contracts';
import { apiFetch, ApiError } from '@/lib/api';
import { cn } from '@/lib/cn';
import { istToday } from '@/lib/people';
import { useToast } from '@/lib/toast';
import { dayLabel } from '@/lib/attendance';
import { DAY_CELL, DAY_TONE, LINE_TONE, activitiesFor, hrs, lineTitle } from '@/lib/timesheet';
import { ExpandToggle } from '@/components/inline-panel';
import { LocationPicker } from '@/components/attendance/my-day';
import { Field, Input, Select, Textarea } from '@/components/form';
import { useIsPhone } from '@/lib/use-is-phone';
import { Badge, Button, Card, EmptyState, Spinner } from '@/components/ui';
import { EngagementPicker, LineForm, useTimesheetSettings } from './line-form';

const dayKey = (day: string) => ['timesheet', 'day', day] as const;
const weekKey = (day: string) => ['timesheet', 'week', weekStartOf(day)] as const;

function errText(err: unknown, fallback: string): string {
  return err instanceof ApiError ? err.message : fallback;
}

/** One line: what, hours, status; + opens the edit below it. */
function LineRow({
  line,
  onView,
}: {
  line: TimesheetLine;
  onView: (v: TimesheetDayView) => void;
}): JSX.Element {
  const toast = useToast();
  const settings = useTimesheetSettings();
  const [open, setOpen] = useState(false);
  const [hours, setHours] = useState(String(line.minutes / 60));
  const [note, setNote] = useState(line.note ?? '');
  const [activity, setActivity] = useState(line.activityCode);
  const [location, setLocation] = useState<WorkLocation>(line.location);
  useEffect(() => {
    setHours(String(line.minutes / 60));
    setNote(line.note ?? '');
    setActivity(line.activityCode);
    setLocation(line.location);
  }, [line]);
  const minutes = parseTsHours(hours);
  const save = useMutation({
    mutationFn: () =>
      apiFetch<TimesheetDayView>(`/timesheet/lines/${line.id}`, {
        method: 'PATCH',
        body: {
          version: line.version,
          ...(line.hoursLocked || minutes === line.minutes ? {} : { minutes }),
          ...(note.trim() !== (line.note ?? '') ? { note: note.trim() } : {}),
          ...(activity !== line.activityCode ? { activityCode: activity } : {}),
          ...(location !== line.location ? { location } : {}),
        },
      }),
    onSuccess: (v) => {
      toast('Saved.', 'success');
      setOpen(false);
      onView(v);
    },
    onError: (err) => toast(errText(err, 'Could not save the line.'), 'error'),
  });
  const remove = useMutation({
    mutationFn: () =>
      apiFetch<TimesheetDayView>(`/timesheet/lines/${line.id}`, { method: 'DELETE' }),
    onSuccess: (v) => onView(v),
    onError: (err) => toast(errText(err, 'Could not take the line out.'), 'error'),
  });
  const [target, setTarget] = useState<PickTimesheetEngagement | null>(null);
  const convert = useMutation({
    mutationFn: () =>
      apiFetch<TimesheetDayView>(`/timesheet/lines/${line.id}/convert`, {
        method: 'POST',
        body: { engagementId: target!.engagementId, taskId: null },
      }),
    onSuccess: (v) => {
      toast('Moved onto the engagement.', 'success');
      setTarget(null);
      setOpen(false);
      onView(v);
    },
    onError: (err) => toast(errText(err, 'Could not move the line.'), 'error'),
  });
  const activities = activitiesFor(settings.data?.activities ?? [], line.kind);
  return (
    <li className={cn('px-4 py-3', line.status === 'returned' && 'bg-danger-50/40')}>
      <div className="flex items-start gap-3">
        <button
          type="button"
          className="tap group mt-0.5"
          aria-label={
            open ? 'Collapse the line' : line.editable ? 'Edit the line' : 'Open the line'
          }
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
        >
          <ExpandToggle open={open} />
        </button>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium text-ink max-md:whitespace-normal">
            {lineTitle(line)}
          </p>
          <p className="truncate text-xs text-ink-muted max-md:whitespace-normal">
            {line.activityName} · {WORK_LOCATION_LABEL[line.location]} ·{' '}
            {BILLING_CLASS_LABEL[line.billingClass]}
            {line.writtenOff && ' (written off)'}
            {line.compOff && ' · comp-off'}
            {line.unplanned && ' · not on the team'}
            {line.source === 'clock' && ' · from the task clock'}
          </p>
          {line.note && !open && (
            <p className="mt-0.5 line-clamp-2 text-xs text-ink">{line.note}</p>
          )}
          {line.status === 'returned' && line.reviewerComment && (
            <p className="mt-1 text-xs text-danger-700">
              Returned by {line.reviewedByName ?? 'your reviewer'}: {line.reviewerComment}
            </p>
          )}
          {line.convertOrWriteOff && (
            <p className="mt-1 text-xs text-warning-700">
              Client ad hoc time: your approver will put it on an engagement or write it off.
            </p>
          )}
        </div>
        <div className="flex shrink-0 flex-col items-end gap-1">
          <span className="text-sm font-semibold text-ink">{hoursText(line.minutes)}</span>
          <Badge tone={LINE_TONE[line.status]}>{TS_LINE_STATUS_LABEL[line.status]}</Badge>
        </div>
      </div>
      {open && (
        <div className="ml-8 mt-3 space-y-3 max-md:ml-0 rounded-lg border border-line bg-surface-sunken/40 p-3">
          {line.editable ? (
            <>
              <div className="grid gap-3 md:grid-cols-[1fr_8rem]">
                <Field label="Activity">
                  <Select value={activity} onChange={(e) => setActivity(e.target.value)}>
                    {activities.map((a) => (
                      <option key={a.code} value={a.code}>
                        {a.name}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field
                  label="Hours"
                  hint={line.hoursLocked ? 'From the task clock — fixed.' : 'Quarter hours'}
                >
                  <Input
                    inputMode="decimal"
                    value={hours}
                    disabled={line.hoursLocked}
                    onChange={(e) => setHours(e.target.value)}
                  />
                </Field>
              </div>
              <LocationPicker
                value={location}
                onChange={setLocation}
                size="sm"
                label="Where you worked"
              />
              <Field label="What you did">
                <Textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} />
              </Field>
              {line.kind === 'one_time' && line.oneTimeCategory === 'client_ad_hoc' && (
                <Field
                  label="Put it on an engagement"
                  hint="Client ad hoc time billed through an engagement — it then follows that engagement’s billing."
                >
                  <div className="flex flex-wrap items-start gap-2">
                    <div className="min-w-[16rem] flex-1 max-md:min-w-0 max-md:basis-full">
                      <EngagementPicker value={target} onPick={setTarget} />
                    </div>
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={!target || convert.isPending}
                      onClick={() => convert.mutate()}
                    >
                      Move
                    </Button>
                  </div>
                </Field>
              )}
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  disabled={save.isPending || minutes === null || minutes % 15 !== 0}
                  onClick={() => save.mutate()}
                >
                  Save
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={remove.isPending}
                  onClick={() => remove.mutate()}
                >
                  <Trash2 className="h-3.5 w-3.5" /> Take out
                </Button>
              </div>
            </>
          ) : (
            <dl className="grid gap-1 text-xs text-ink-muted sm:grid-cols-2">
              <div>
                <dt className="inline font-medium text-ink">Approver: </dt>
                <dd className="inline">{line.approverName ?? 'none — goes through on its own'}</dd>
              </div>
              {line.reviewedByName && (
                <div>
                  <dt className="inline font-medium text-ink">Reviewed: </dt>
                  <dd className="inline">
                    {line.reviewedByName}
                    {line.reviewedAt
                      ? `, ${new Date(line.reviewedAt).toLocaleString('en-IN')}`
                      : ''}
                  </dd>
                </div>
              )}
              {line.writeOffReason && (
                <div className="sm:col-span-2">
                  <dt className="inline font-medium text-ink">Written off: </dt>
                  <dd className="inline">{line.writeOffReason}</dd>
                </div>
              )}
              <div className="sm:col-span-2">
                <dt className="inline font-medium text-ink">Note: </dt>
                <dd className="inline">{line.note ?? '—'}</dd>
              </div>
              <p className="sm:col-span-2">
                {line.status === 'submitted'
                  ? 'Waiting for review — it cannot change now.'
                  : 'Approved — to change it, ask to reopen the day.'}
              </p>
            </dl>
          )}
        </div>
      )}
    </li>
  );
}

/** Submit: the reason for a short day and the note for a long one, when asked. */
function SubmitBar({
  view,
  onView,
}: {
  view: TimesheetDayView;
  onView: (v: TimesheetDayView) => void;
}): JSX.Element | null {
  const toast = useToast();
  const [shortfall, setShortfall] = useState(view.shortfallReason ?? '');
  const [longNote, setLongNote] = useState(view.longDayNote ?? '');
  const codes = new Set([...view.blocks, ...view.warnings].map((c) => c.code));
  const submit = useMutation({
    mutationFn: () =>
      apiFetch<TimesheetDayView>(`/timesheet/day/${view.day}/submit`, {
        method: 'POST',
        body: {
          shortfallReason: shortfall.trim() || null,
          longDayNote: longNote.trim() || null,
        },
      }),
    onSuccess: (v) => {
      toast(
        v.status === 'approved' ? 'Submitted — nothing needed review.' : 'Submitted for review.',
        'success',
      );
      onView(v);
    },
    onError: (err) => toast(errText(err, 'Could not submit the day.'), 'error'),
  });
  if (
    !view.editable ||
    view.lines.every((l) => l.status === 'approved' || l.status === 'submitted')
  ) {
    return null;
  }
  // The reason and note fields clear their own blocks.
  const other = view.blocks.filter((b) => b.code !== 'short_day' && b.code !== 'long_day');
  const shortOk = !codes.has('short_day') || shortfall.trim().length >= 3;
  const longOk = !codes.has('long_day') || longNote.trim().length >= 3;
  return (
    <div className="space-y-3 border-t border-line px-4 py-3">
      {codes.has('short_day') && (
        <Field
          label={`Short of ${hoursText(view.standardMinutes)} — why?`}
          required
          hint="Left early, waiting on the client, no work assigned…"
        >
          <Input value={shortfall} onChange={(e) => setShortfall(e.target.value)} maxLength={500} />
        </Field>
      )}
      {codes.has('long_day') && (
        <Field label="A long day — what kept you?" required>
          <Input value={longNote} onChange={(e) => setLongNote(e.target.value)} maxLength={500} />
        </Field>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          className="max-md:w-full"
          disabled={submit.isPending || other.length > 0 || !shortOk || !longOk}
          onClick={() => submit.mutate()}
        >
          <Send className="h-3.5 w-3.5" /> Submit the day
        </Button>
        <span className="text-xs text-ink-muted">
          Lines go to each task’s approver; approved engagement time becomes billable.
        </span>
      </div>
    </div>
  );
}

/** Ask a partner to reopen a locked or approved day; or see / withdraw the ask. */
function ReopenBox({
  view,
  onChanged,
}: {
  view: TimesheetDayView;
  onChanged: () => void;
}): JSX.Element | null {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const mine = useQuery({
    queryKey: ['timesheet', 'reopens', 'mine'],
    queryFn: () => apiFetch<ReopenRequest[]>('/timesheet/reopen-requests/mine'),
    enabled: view.pendingReopen,
  });
  const ask = useMutation({
    mutationFn: () =>
      apiFetch<ReopenRequest>(`/timesheet/day/${view.day}/reopen`, {
        method: 'POST',
        body: { reason: reason.trim() },
      }),
    onSuccess: () => {
      toast('Asked. A partner decides; you will hear in the bell.', 'success');
      setOpen(false);
      setReason('');
      onChanged();
    },
    onError: (err) => toast(errText(err, 'Could not ask to reopen.'), 'error'),
  });
  const pending = mine.data?.find((r) => r.day === view.day && r.status === 'pending');
  const cancel = useMutation({
    mutationFn: () =>
      apiFetch<void>(`/timesheet/reopen-requests/${pending!.id}`, { method: 'DELETE' }),
    onSuccess: () => onChanged(),
    onError: (err) => toast(errText(err, 'Could not withdraw it.'), 'error'),
  });
  if (view.pendingReopen) {
    return (
      <div className="flex flex-wrap items-center gap-2 border-t border-line px-4 py-3 text-sm text-ink-muted">
        <Lock className="h-4 w-4" aria-hidden /> You asked to reopen this day
        {pending ? ` (“${pending.reason}”)` : ''} — a partner decides.
        {pending && (
          <Button
            size="sm"
            variant="ghost"
            disabled={cancel.isPending}
            onClick={() => cancel.mutate()}
          >
            Withdraw
          </Button>
        )}
      </div>
    );
  }
  if (!view.canRequestReopen) return null;
  return (
    <div className="border-t border-line px-4 py-3">
      <button
        type="button"
        className="group flex items-center gap-2 text-sm text-ink"
        onClick={() => setOpen((o) => !o)}
      >
        <ExpandToggle open={open} /> Ask to reopen this day
      </button>
      {open && (
        <div className="ml-7 mt-2 space-y-2 max-md:ml-0">
          <Field label="Why" required hint="A partner reads this. At least 10 characters.">
            <Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} />
          </Field>
          <Button
            size="sm"
            disabled={reason.trim().length < 10 || ask.isPending}
            onClick={() => ask.mutate()}
          >
            Ask a partner
          </Button>
        </div>
      )}
    </div>
  );
}

type HoursBox = (
  r: WeekGrid['rows'][number],
  d: WeekGrid['days'][number],
  className: string,
) => JSX.Element;

/** The week on a phone: a day at a time, each task's hours under it. */
function WeekList({
  week: w,
  box,
  onPick,
}: {
  week: WeekGrid;
  box: HoursBox;
  onPick: (d: string) => void;
}): JSX.Element {
  const today = istToday();
  const [open, setOpen] = useState<string | null>(
    w.days.some((d) => d.day === today) ? today : null,
  );
  return (
    <div>
      <ul className="divide-y divide-line">
        {w.days.map((d) => {
          const on = open === d.day;
          // A shut day lists only what was logged on it.
          const rows = w.rows.filter((r) => d.editable || r.cells[d.day]);
          return (
            <li key={d.day}>
              <button
                type="button"
                aria-expanded={on}
                onClick={() => setOpen(on ? null : d.day)}
                className="group flex min-h-12 w-full items-center gap-3 px-4 py-2.5 text-left"
              >
                <ExpandToggle open={on} />
                <span className="flex-1 text-sm font-medium text-ink">{dayLabel(d.day)}</span>
                <span className={cn('rounded px-1.5 py-0.5 text-xs', DAY_CELL[d.status])}>
                  {TS_DAY_STATUS_LABEL[d.status]}
                </span>
                <span
                  className={cn(
                    'w-14 text-right text-sm font-semibold',
                    d.totalMinutes < w.standardMinutes && d.status !== 'weekly_off'
                      ? 'text-warning-700'
                      : 'text-ink',
                  )}
                >
                  {hrs(d.totalMinutes)}
                </span>
              </button>
              {on && (
                <div className="space-y-3 bg-surface-sunken/40 px-4 py-3">
                  {rows.length === 0 && (
                    <p className="text-sm text-ink-muted">Nothing logged on this day.</p>
                  )}
                  {rows.map((r) => (
                    <div key={r.key} className="flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-ink">{r.label}</p>
                        {r.sublabel && <p className="text-xs text-ink-muted">{r.sublabel}</p>}
                      </div>
                      <div className="shrink-0">{box(r, d, 'w-20 text-center')}</div>
                    </div>
                  ))}
                  <Button size="sm" variant="secondary" onClick={() => onPick(d.day)}>
                    Open the day
                  </Button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
      <p className="flex justify-between border-t border-line px-4 py-3 text-sm font-semibold text-ink">
        <span>The week</span>
        <span>{hoursText(w.days.reduce((s, d) => s + d.totalMinutes, 0))}</span>
      </p>
      <p className="px-4 pb-3 text-xs text-ink-muted">
        Hours here use the task’s activity, place and note; add a new task on the day view. 0 or
        blank takes the line out.
      </p>
    </div>
  );
}

/** The week as a grid: rows of tasks, a column a day; editable cells save on leaving them. */
function WeekTable({ day, onPick }: { day: string; onPick: (d: string) => void }): JSX.Element {
  const qc = useQueryClient();
  const toast = useToast();
  const phone = useIsPhone();
  const q = useQuery({
    queryKey: weekKey(day),
    queryFn: () => apiFetch<WeekGrid>(`/timesheet/week/${day}`),
  });
  const save = useMutation({
    mutationFn: (body: Record<string, unknown>) =>
      apiFetch<WeekGrid>('/timesheet/week/cell', { method: 'PUT', body }),
    onSuccess: (w) => {
      qc.setQueryData(weekKey(day), w);
      void qc.invalidateQueries({ queryKey: ['timesheet', 'day'] });
    },
    onError: (err) => {
      toast(errText(err, 'Could not save the hours.'), 'error');
      void q.refetch();
    },
  });
  if (q.isLoading) return <Spinner label="Loading the week…" />;
  if (!q.data) return <EmptyState>{errText(q.error, 'Could not load the week.')}</EmptyState>;
  const w = q.data;
  /** One task's hours on one day: a box to type in, or the hours when the day is shut. */
  const box = (r: WeekGrid['rows'][number], d: WeekGrid['days'][number], className: string) =>
    d.editable ? (
      <Input
        key={`${r.key}:${d.day}:${r.cells[d.day] ?? 0}`}
        aria-label={`${r.label}, ${dayLabel(d.day)}`}
        className={className}
        inputMode="decimal"
        defaultValue={r.cells[d.day] ? String(r.cells[d.day]! / 60) : ''}
        onBlur={(e) => {
          const text = e.target.value.trim();
          const m = text === '' ? 0 : parseTsHours(text);
          if (m === null || m % 15 !== 0) {
            toast('Hours go in quarter hours.', 'error');
            return;
          }
          if (m === (r.cells[d.day] ?? 0)) return;
          save.mutate({
            day: d.day,
            kind: r.kind,
            ...(r.kind === 'engagement'
              ? { engagementId: r.engagementId, taskId: r.taskId }
              : { oneTimeTaskId: r.oneTimeTaskId }),
            activityCode: r.activityCode,
            minutes: m,
            location: r.location,
            note: r.note ?? '',
          });
        }}
      />
    ) : (
      <span className="text-ink-muted">{r.cells[d.day] ? hoursText(r.cells[d.day]!) : ''}</span>
    );
  if (phone) return <WeekList week={w} box={box} onPick={onPick} />;
  return (
    <div className="overflow-x-auto">
      <table className="min-w-full text-sm">
        <thead>
          <tr className="border-b border-line bg-surface-raised text-xs text-ink-muted">
            <th className="px-3 py-2 text-left font-medium">Task</th>
            {w.days.map((d) => (
              <th key={d.day} className="px-2 py-2 text-center font-medium">
                <button
                  type="button"
                  className="hover:text-primary-600"
                  onClick={() => onPick(d.day)}
                >
                  {dayLabel(d.day)}
                </button>
                <span className={cn('mt-0.5 block rounded px-1 text-[10px]', DAY_CELL[d.status])}>
                  {TS_DAY_STATUS_LABEL[d.status]}
                </span>
              </th>
            ))}
            <th className="px-3 py-2 text-right font-medium">Total</th>
          </tr>
        </thead>
        <tbody>
          {w.rows.length === 0 && (
            <tr>
              <td colSpan={9} className="px-3 py-6 text-center text-ink-muted">
                No lines this week yet — add one on a day; it shows here as a row.
              </td>
            </tr>
          )}
          {w.rows.map((r) => (
            <tr key={r.key} className="border-b border-line">
              <td className="max-w-[16rem] px-3 py-2">
                <p className="truncate font-medium text-ink">{r.label}</p>
                {r.sublabel && <p className="truncate text-xs text-ink-muted">{r.sublabel}</p>}
              </td>
              {w.days.map((d) => (
                <td key={d.day} className="px-1 py-1 text-center">
                  {box(r, d, 'w-16 px-1.5 py-1 text-center')}
                </td>
              ))}
              <td className="px-3 py-2 text-right font-medium">
                {hoursText(Object.values(r.cells).reduce((s, m) => s + m, 0))}
              </td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="text-xs text-ink-muted">
            <td className="px-3 py-2 font-medium">Day total</td>
            {w.days.map((d) => (
              <td
                key={d.day}
                className={cn(
                  'px-2 py-2 text-center',
                  d.totalMinutes < w.standardMinutes &&
                    d.status !== 'weekly_off' &&
                    'text-warning-700',
                )}
              >
                {hrs(d.totalMinutes)}
              </td>
            ))}
            <td className="px-3 py-2 text-right font-semibold text-ink">
              {hoursText(w.days.reduce((s, d) => s + d.totalMinutes, 0))}
            </td>
          </tr>
        </tfoot>
      </table>
      <p className="px-3 py-2 text-xs text-ink-muted">
        A cell uses its row’s activity, place and note; add a new task on the day view. 0 or blank
        takes the line out.
      </p>
    </div>
  );
}

/** My timesheet → Timesheet: the day's lines, submitting, the week. */
export function TimesheetTab({ initialDay }: { initialDay?: string }): JSX.Element {
  const qc = useQueryClient();
  const toast = useToast();
  const today = istToday();
  const [day, setDay] = useState(initialDay ?? today);
  const [mode, setMode] = useState<'day' | 'week'>('day');
  const [adding, setAdding] = useState(false);
  const phone = useIsPhone();
  const q = useQuery({
    queryKey: dayKey(day),
    queryFn: () => apiFetch<TimesheetDayView>(`/timesheet/day/${day}`),
  });
  const week = useQuery({
    queryKey: weekKey(day),
    queryFn: () => apiFetch<WeekGrid>(`/timesheet/week/${day}`),
  });
  const onView = (v: TimesheetDayView) => {
    qc.setQueryData(dayKey(v.day), v);
    void qc.invalidateQueries({ queryKey: ['timesheet', 'week'] });
    void qc.invalidateQueries({ queryKey: ['timesheet', 'my-tasks'] });
    void qc.invalidateQueries({ queryKey: ['attendance'] });
  };
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: dayKey(day) });
    void qc.invalidateQueries({ queryKey: ['timesheet', 'reopens'] });
  };
  const copy = useMutation({
    mutationFn: () =>
      apiFetch<TimesheetDayView>(`/timesheet/day/${day}/copy`, { method: 'POST', body: {} }),
    onSuccess: (v) => {
      toast('Copied the lines of your last filed day — check the hours and notes.', 'success');
      onView(v);
    },
    onError: (err) => toast(errText(err, 'Nothing to copy.'), 'error'),
  });
  const v = q.data;
  const worked = useMemo(() => (v ? v.lines.reduce((s, l) => s + l.minutes, 0) : 0), [v]);
  const auto = v ? v.autoLines.reduce((s, a) => s + a.minutes, 0) : 0;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1 max-md:w-full">
          <Button
            size="sm"
            variant="secondary"
            aria-label="The day before"
            onClick={() => setDay(addDays(day, -1))}
          >
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <Input
            type="date"
            className="w-40 py-1.5 max-md:w-auto max-md:min-w-0 max-md:flex-1"
            value={day}
            max={today}
            aria-label="Day"
            onChange={(e) => e.target.value && setDay(e.target.value)}
          />
          <Button
            size="sm"
            variant="secondary"
            aria-label="The day after"
            disabled={day >= today}
            onClick={() => setDay(addDays(day, 1))}
          >
            <ChevronRight className="h-4 w-4" />
          </Button>
          {day !== today && (
            <Button size="sm" variant="ghost" onClick={() => setDay(today)}>
              Today
            </Button>
          )}
        </div>
        <div
          className="flex gap-1 max-md:w-full max-md:[&>button]:flex-1"
          role="tablist"
          aria-label="View"
        >
          {(['day', 'week'] as const).map((m) => (
            <Button
              key={m}
              size="sm"
              role="tab"
              aria-selected={mode === m}
              variant={mode === m ? 'primary' : 'secondary'}
              onClick={() => setMode(m)}
            >
              {m === 'day' ? 'Day' : 'Week'}
            </Button>
          ))}
        </div>
      </div>

      {week.data && mode === 'day' && (
        <div className="grid grid-cols-7 gap-1" aria-label="This week">
          {week.data.days.map((d) => (
            <button
              key={d.day}
              type="button"
              onClick={() => setDay(d.day)}
              disabled={d.day > today}
              aria-label={
                phone
                  ? `${dayLabel(d.day)}: ${TS_DAY_STATUS_LABEL[d.status]}${d.totalMinutes ? `, ${hoursText(d.totalMinutes)}` : ''}`
                  : undefined
              }
              className={cn(
                'rounded-lg border px-1 py-1.5 text-center text-xs transition',
                d.day === day ? 'border-primary-600 ring-2 ring-primary-500/30' : 'border-line',
                DAY_CELL[d.status],
              )}
            >
              {phone ? (
                <>
                  <span className="block text-[11px]">{dayLabel(d.day).slice(0, 3)}</span>
                  <span className="block text-sm font-semibold">{Number(d.day.slice(8))}</span>
                  <span className="block text-[11px]">
                    {d.totalMinutes ? hrs(d.totalMinutes) : TS_DAY_STATUS_CODE[d.status] || '·'}
                  </span>
                </>
              ) : (
                <>
                  <span className="block font-medium">{dayLabel(d.day)}</span>
                  <span className="block">
                    {d.totalMinutes ? hoursText(d.totalMinutes) : TS_DAY_STATUS_LABEL[d.status]}
                  </span>
                </>
              )}
            </button>
          ))}
        </div>
      )}

      {mode === 'week' ? (
        <Card>
          <WeekTable
            day={day}
            onPick={(d) => {
              setDay(d);
              setMode('day');
            }}
          />
        </Card>
      ) : q.isLoading ? (
        <Spinner label="Loading the day…" />
      ) : !v ? (
        <EmptyState>{errText(q.error, 'Could not load the day.')}</EmptyState>
      ) : (
        <Card>
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-line px-4 py-3">
            <div>
              <h2 className="text-base font-semibold text-ink">
                {dayLabel(v.day, true)}
                {v.holidayName && (
                  <span className="ml-2 text-sm font-normal text-ink-muted">· {v.holidayName}</span>
                )}
              </h2>
              <p className="text-sm text-ink-muted">
                {hoursText(worked + auto)} of {hoursText(v.standardMinutes)}
                {v.dayType !== 'working' &&
                  ` · ${v.dayType === 'half_leave' ? 'half-day leave' : v.dayType.replace('_', ' ')}`}
                {v.lockedReason && ` · ${v.lockedReason}`}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone={DAY_TONE[v.status]}>{TS_DAY_STATUS_LABEL[v.status]}</Badge>
              {v.editable && v.lines.length === 0 && (
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={copy.isPending}
                  onClick={() => copy.mutate()}
                >
                  <Copy className="h-3.5 w-3.5" /> Copy my last day
                </Button>
              )}
            </div>
          </div>

          {v.clockRunning && (
            <p className="flex items-center gap-2 border-b border-line bg-warning-50 px-4 py-2 text-sm text-warning-700">
              <AlertTriangle className="h-4 w-4" aria-hidden /> A task clock is running — stop it
              and its time joins the day.
            </p>
          )}

          {v.autoLines.length > 0 && (
            <ul className="divide-y divide-line border-b border-line">
              {v.autoLines.map((a) => (
                <li
                  key={a.kind}
                  className="flex items-center justify-between px-4 py-2 text-sm text-ink-muted"
                >
                  <span>{a.label}</span>
                  <span>{hoursText(a.minutes)}</span>
                </li>
              ))}
            </ul>
          )}

          {v.lines.length === 0 && !adding ? (
            <div className="px-4 py-6 text-center text-sm text-ink-muted">
              {v.editable ? 'Nothing logged for the day yet.' : 'Nothing was logged for the day.'}
            </div>
          ) : (
            <ul className="divide-y divide-line">
              {v.lines.map((l) => (
                <LineRow key={l.id} line={l} onView={onView} />
              ))}
            </ul>
          )}

          {v.editable && (
            <div className="border-t border-line px-4 py-3">
              <button
                type="button"
                className="group flex items-center gap-2 text-sm font-medium text-primary-700"
                aria-expanded={adding}
                onClick={() => setAdding((a) => !a)}
              >
                <ExpandToggle open={adding} /> <Plus className="h-3.5 w-3.5" aria-hidden /> Add a
                line
              </button>
              {adding && (
                <div className="ml-7 mt-3 max-md:ml-0">
                  <LineForm day={v.day} onDone={onView} onCancel={() => setAdding(false)} />
                </div>
              )}
            </div>
          )}

          {(v.blocks.length > 0 || v.warnings.length > 0) && v.lines.length > 0 && (
            <ul className="space-y-1 border-t border-line px-4 py-3 text-xs">
              {v.blocks
                .filter((b) => b.code !== 'short_day' && b.code !== 'long_day')
                .map((b) => (
                  <li key={b.code} className="text-danger-700">
                    {b.message}
                  </li>
                ))}
              {v.warnings.map((w) => (
                <li key={w.code} className="text-warning-700">
                  {w.message}
                </li>
              ))}
            </ul>
          )}

          <SubmitBar key={`${v.day}:${v.status}`} view={v} onView={onView} />
          <ReopenBox view={v} onChanged={refresh} />
        </Card>
      )}
    </div>
  );
}
