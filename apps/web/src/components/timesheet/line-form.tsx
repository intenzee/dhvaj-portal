'use client';

import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import {
  ONE_TIME_CATEGORY_LABEL,
  parseTsHours,
  type OneTimeTask,
  type PickTimesheetEngagement,
  type PickTimesheetTask,
  type TimesheetDayView,
  type TimesheetSettingsView,
  type WorkLocation,
} from '@hsdg/contracts';
import { apiFetch, ApiError } from '@/lib/api';
import { useToast } from '@/lib/toast';
import { activitiesFor, hrs } from '@/lib/timesheet';
import { LocationPicker } from '@/components/attendance/my-day';
import { Field, Input, Select, Textarea } from '@/components/form';
import { Button, Spinner } from '@/components/ui';

export const TS_SETTINGS_KEY = ['timesheet', 'settings'] as const;

/** The firm's timesheet settings and activity codes (everyone reads them). */
export function useTimesheetSettings() {
  return useQuery({
    queryKey: TS_SETTINGS_KEY,
    queryFn: () => apiFetch<TimesheetSettingsView>('/timesheet/settings'),
    staleTime: 5 * 60_000,
  });
}

/** A fixed task the form logs against (from My tasks). */
export interface LineTarget {
  kind: 'engagement' | 'one_time';
  engagementId: string | null;
  taskId: string | null;
  oneTimeTaskId: string | null;
  label: string;
  activityCode: string | null;
}

export function EngagementPicker({
  value,
  onPick,
}: {
  value: PickTimesheetEngagement | null;
  onPick: (e: PickTimesheetEngagement | null) => void;
}): JSX.Element {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [debounced, setDebounced] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setDebounced(q.trim()), 250);
    return () => clearTimeout(t);
  }, [q]);
  const list = useQuery({
    queryKey: ['timesheet', 'pick', 'engagements', debounced],
    queryFn: () =>
      apiFetch<PickTimesheetEngagement[]>(
        `/timesheet/pick/engagements${debounced ? `?q=${encodeURIComponent(debounced)}` : ''}`,
      ),
    enabled: open,
    staleTime: 60_000,
  });
  if (value) {
    return (
      <div className="flex items-center justify-between gap-2 rounded-lg border border-line-strong bg-surface px-3 py-2">
        <div className="min-w-0">
          <p className="truncate text-sm font-medium text-ink">{value.clientName}</p>
          <p className="truncate text-xs text-ink-muted">
            {value.engagementCode} · {value.title}
            {!value.onTeam && ' · not on the team — the lead is told'}
          </p>
        </div>
        <Button size="sm" variant="ghost" type="button" onClick={() => onPick(null)}>
          Change
        </Button>
      </div>
    );
  }
  return (
    <div className="relative">
      <Input
        placeholder="Type the client’s name or the engagement code"
        value={q}
        aria-label="Client or engagement"
        onFocus={() => setOpen(true)}
        onChange={(e) => {
          setQ(e.target.value);
          setOpen(true);
        }}
      />
      {open && (
        <div className="absolute z-20 mt-1 max-h-72 w-full overflow-auto rounded-lg border border-line-strong bg-surface shadow-card">
          {list.isLoading && (
            <div className="p-3">
              <Spinner label="Finding engagements…" />
            </div>
          )}
          {list.data?.length === 0 && (
            <p className="p-3 text-sm text-ink-muted">No open engagement matches.</p>
          )}
          <ul role="listbox" aria-label="Engagements">
            {list.data?.map((e) => (
              <li key={e.engagementId}>
                <button
                  type="button"
                  role="option"
                  aria-selected={false}
                  className="block w-full px-3 py-2 text-left hover:bg-surface-sunken"
                  onClick={() => {
                    onPick(e);
                    setOpen(false);
                    setQ('');
                  }}
                >
                  <span className="block truncate text-sm font-medium text-ink">
                    {e.clientName}
                    {e.onTeam && (
                      <span className="ml-1.5 text-xs text-success-700">· your team</span>
                    )}
                  </span>
                  <span className="block truncate text-xs text-ink-muted">
                    {e.engagementCode} · {e.title}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/**
 * Add a line: an engagement task (client → task) or a one-time task, the
 * activity, the hours in quarters, where, and what you did.
 */
export function LineForm({
  day,
  target,
  onDone,
  onCancel,
}: {
  day: string;
  /** Log against this task only (My tasks). */
  target?: LineTarget;
  onDone: (view: TimesheetDayView) => void;
  onCancel?: () => void;
}): JSX.Element {
  const toast = useToast();
  const settings = useTimesheetSettings();
  const [kind, setKind] = useState<'engagement' | 'one_time'>(target?.kind ?? 'engagement');
  const [eng, setEng] = useState<PickTimesheetEngagement | null>(null);
  const [taskId, setTaskId] = useState<string>(target?.taskId ?? '');
  const [oneTimeId, setOneTimeId] = useState<string>(target?.oneTimeTaskId ?? '');
  const [activity, setActivity] = useState<string>(target?.activityCode ?? '');
  const [hours, setHours] = useState('');
  const [location, setLocation] = useState<WorkLocation>('office');
  const [note, setNote] = useState('');

  const engagementId = target ? target.engagementId : (eng?.engagementId ?? null);
  const tasks = useQuery({
    queryKey: ['timesheet', 'pick', 'tasks', engagementId],
    queryFn: () =>
      apiFetch<PickTimesheetTask[]>(`/timesheet/pick/engagements/${engagementId}/tasks`),
    enabled: !target && kind === 'engagement' && !!engagementId,
  });
  const oneTime = useQuery({
    queryKey: ['timesheet', 'one-time'],
    queryFn: () => apiFetch<OneTimeTask[]>('/timesheet/one-time-tasks'),
    enabled: !target && kind === 'one_time',
  });
  const activities = useMemo(
    () => activitiesFor(settings.data?.activities ?? [], kind),
    [settings.data, kind],
  );
  // The task's own activity, when it has one, comes first.
  useEffect(() => {
    if (activity && activities.some((a) => a.code === activity)) return;
    const fromTask = tasks.data?.find((t) => t.id === taskId)?.activityCode;
    setActivity(fromTask ?? activities[0]?.code ?? '');
  }, [activities, activity, taskId, tasks.data]);

  const minutes = parseTsHours(hours);
  const minNote = settings.data?.settings.minNoteChars ?? 10;
  const ready =
    !!activity &&
    minutes !== null &&
    minutes > 0 &&
    minutes % 15 === 0 &&
    note.trim().length >= minNote &&
    (kind === 'engagement' ? !!engagementId : !!(target?.oneTimeTaskId ?? oneTimeId));

  const add = useMutation({
    mutationFn: () =>
      apiFetch<TimesheetDayView>(`/timesheet/day/${day}/lines`, {
        method: 'POST',
        body: {
          kind,
          ...(kind === 'engagement'
            ? { engagementId, taskId: (target?.taskId ?? taskId) || null }
            : { oneTimeTaskId: target?.oneTimeTaskId ?? oneTimeId }),
          activityCode: activity,
          minutes,
          location,
          note: note.trim(),
          merge: true,
        },
      }),
    onSuccess: (v) => {
      toast(`Added ${hrs(minutes)}.`, 'success');
      setHours('');
      setNote('');
      onDone(v);
    },
    onError: (err) =>
      toast(err instanceof ApiError ? err.message : 'Could not add the line.', 'error'),
  });

  if (settings.isLoading) return <Spinner />;
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready) add.mutate();
      }}
    >
      {target ? (
        <p className="text-sm text-ink">
          <span className="font-medium">{target.label}</span>
        </p>
      ) : (
        <>
          <div className="flex gap-1" role="radiogroup" aria-label="Kind of work">
            {(
              [
                ['engagement', 'Engagement task'],
                ['one_time', 'One-time task'],
              ] as const
            ).map(([k, label]) => (
              <Button
                key={k}
                type="button"
                size="sm"
                role="radio"
                aria-checked={kind === k}
                variant={kind === k ? 'primary' : 'secondary'}
                onClick={() => {
                  setKind(k);
                  setActivity('');
                }}
              >
                {label}
              </Button>
            ))}
          </div>
          {kind === 'engagement' ? (
            <div className="grid gap-3 md:grid-cols-2">
              <Field label="Client / engagement" required>
                <EngagementPicker
                  value={eng}
                  onPick={(e) => {
                    setEng(e);
                    setTaskId('');
                  }}
                />
              </Field>
              <Field label="Task" hint="Leave it at “No task” for general work on the engagement.">
                <Select
                  value={taskId}
                  onChange={(e) => {
                    setTaskId(e.target.value);
                    setActivity('');
                  }}
                  disabled={!eng}
                >
                  <option value="">No task</option>
                  {tasks.data?.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.title}
                      {t.mine ? ' (yours)' : ''}
                      {t.budgetMinutes
                        ? ` — ${hrs(t.loggedMinutes)} of ${hrs(t.budgetMinutes)}`
                        : ''}
                    </option>
                  ))}
                </Select>
              </Field>
            </div>
          ) : (
            <Field
              label="One-time task"
              required
              hint="Training, firm admin, business development, a client’s ad hoc ask… Make new ones under My tasks."
            >
              <Select value={oneTimeId} onChange={(e) => setOneTimeId(e.target.value)}>
                <option value="">Pick one…</option>
                {oneTime.data?.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.title} · {ONE_TIME_CATEGORY_LABEL[t.category]}
                    {t.clientName ? ` · ${t.clientName}` : ''}
                  </option>
                ))}
              </Select>
            </Field>
          )}
        </>
      )}
      <div className="grid gap-3 md:grid-cols-[1fr_8rem]">
        <Field label="Activity" required>
          <Select value={activity} onChange={(e) => setActivity(e.target.value)}>
            {activities.map((a) => (
              <option key={a.code} value={a.code}>
                {a.name}
                {a.billingDefault === 'non_chargeable' ? ' (non-chargeable)' : ''}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Hours" required hint="Quarter hours: 1.5, 0.25, 1:45">
          <Input
            inputMode="decimal"
            value={hours}
            onChange={(e) => setHours(e.target.value)}
            placeholder="2.5"
            aria-invalid={hours !== '' && (minutes === null || minutes % 15 !== 0)}
          />
        </Field>
      </div>
      <div>
        <span className="mb-1 block text-sm font-medium text-ink">Where</span>
        <LocationPicker
          value={location}
          onChange={setLocation}
          size="sm"
          label="Where you worked"
        />
      </div>
      <Field
        label="What you did"
        required
        hint={`At least ${minNote} characters — your reviewer reads this.`}
      >
        <Textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} />
      </Field>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" size="sm" disabled={!ready || add.isPending}>
          {add.isPending ? 'Adding…' : 'Add line'}
        </Button>
        {onCancel && (
          <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        )}
        {hours !== '' && minutes !== null && minutes % 15 !== 0 && (
          <span className="text-xs text-danger-700">Hours go in quarter hours.</span>
        )}
      </div>
    </form>
  );
}
