'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import {
  ONE_TIME_CATEGORIES,
  ONE_TIME_CATEGORY_LABEL,
  budgetLevel,
  type MyTaskItem,
  type OneTimeCategory,
  type OneTimeTask,
  type TimesheetDayView,
} from '@hsdg/contracts';
import { apiFetch, ApiError } from '@/lib/api';
import { cn } from '@/lib/cn';
import { istToday } from '@/lib/people';
import { useToast } from '@/lib/toast';
import { dayLabel } from '@/lib/attendance';
import { hrs } from '@/lib/timesheet';
import { EntityPicker, type Picked } from '@/components/entity-picker';
import { ExpandToggle } from '@/components/inline-panel';
import { Field, Input, Select } from '@/components/form';
import { Badge, Button, Card, EmptyState, Spinner } from '@/components/ui';
import { LineForm, useTimesheetSettings } from './line-form';

const BUDGET_TONE = { none: 'neutral', ok: 'success', warn: 'warn', over: 'danger' } as const;

function NewOneTimeTask({ onDone }: { onDone: () => void }): JSX.Element {
  const toast = useToast();
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState<OneTimeCategory>('training');
  const [client, setClient] = useState<Picked | null>(null);
  const [due, setDue] = useState('');
  const create = useMutation({
    mutationFn: () =>
      apiFetch<OneTimeTask>('/timesheet/one-time-tasks', {
        method: 'POST',
        body: {
          title: title.trim(),
          category,
          entityId: category === 'client_ad_hoc' ? (client?.id ?? null) : null,
          dueDate: due || null,
        },
      }),
    onSuccess: () => {
      toast('Task made — log time against it.', 'success');
      setTitle('');
      setClient(null);
      setDue('');
      onDone();
    },
    onError: (err) =>
      toast(err instanceof ApiError ? err.message : 'Could not make the task.', 'error'),
  });
  return (
    <form
      className="grid gap-3 md:grid-cols-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (title.trim().length >= 3) create.mutate();
      }}
    >
      <Field label="What it is" required className="md:col-span-2">
        <Input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          maxLength={200}
          placeholder="Ind AS 116 session"
        />
      </Field>
      <Field label="Kind" required>
        <Select value={category} onChange={(e) => setCategory(e.target.value as OneTimeCategory)}>
          {ONE_TIME_CATEGORIES.map((c) => (
            <option key={c} value={c}>
              {ONE_TIME_CATEGORY_LABEL[c]}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Due" hint="Optional">
        <Input type="date" value={due} onChange={(e) => setDue(e.target.value)} />
      </Field>
      {category === 'client_ad_hoc' && (
        <Field
          label="Client"
          className="md:col-span-2"
          hint="Billable ad hoc time: your approver puts it on an engagement or writes it off."
        >
          <EntityPicker value={client} onChange={setClient} exclude={new Set()} />
        </Field>
      )}
      <div className="md:col-span-2">
        <Button type="submit" size="sm" disabled={title.trim().length < 3 || create.isPending}>
          Make the task
        </Button>
      </div>
    </form>
  );
}

function TaskRow({
  t,
  onLogged,
}: {
  t: MyTaskItem;
  onLogged: (v: TimesheetDayView) => void;
}): JSX.Element {
  const qc = useQueryClient();
  const toast = useToast();
  const settings = useTimesheetSettings();
  const [open, setOpen] = useState(false);
  const [day, setDay] = useState(istToday());
  const close = useMutation({
    mutationFn: () =>
      apiFetch<OneTimeTask>(`/timesheet/one-time-tasks/${t.oneTimeTaskId}/close`, {
        method: 'POST',
      }),
    onSuccess: () => {
      toast('Closed.', 'success');
      void qc.invalidateQueries({ queryKey: ['timesheet', 'my-tasks'] });
      void qc.invalidateQueries({ queryKey: ['timesheet', 'one-time'] });
    },
    onError: (err) => toast(err instanceof ApiError ? err.message : 'Could not close it.', 'error'),
  });
  const level = budgetLevel(
    t.loggedMinutes,
    t.budgetMinutes,
    settings.data?.settings.budgetWarnPct ?? 80,
  );
  const label =
    t.kind === 'engagement'
      ? [t.clientName, t.engagementCode, t.title].filter(Boolean).join(' · ')
      : t.title;
  return (
    <li className="px-4 py-3">
      <div className="flex items-start gap-3">
        <button
          type="button"
          className="tap group mt-0.5"
          aria-label={open ? 'Collapse' : `Log time on ${t.title}`}
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
        >
          <ExpandToggle open={open} />
        </button>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium text-ink max-md:whitespace-normal">
            {t.title}
          </p>
          <p className="truncate text-xs text-ink-muted max-md:whitespace-normal">
            {t.kind === 'engagement'
              ? `${t.clientName ?? ''} · ${t.engagementCode ?? ''}`
              : t.category
                ? ONE_TIME_CATEGORY_LABEL[t.category]
                : 'One-time task'}
            {t.dueDate && (
              <span className={cn(t.overdue && 'font-medium text-danger-700')}>
                {' '}
                · due {dayLabel(t.dueDate)}
                {t.overdue && ' (overdue)'}
              </span>
            )}
          </p>
        </div>
        <div className="flex shrink-0 flex-col items-end gap-1 text-xs">
          <span className="font-medium text-ink">
            {hrs(t.loggedMinutes)}
            {t.budgetMinutes ? ` of ${hrs(t.budgetMinutes)}` : ''}
          </span>
          {t.budgetMinutes ? (
            <Badge tone={BUDGET_TONE[level]}>
              {level === 'over' ? 'Over budget' : level === 'warn' ? 'Near budget' : 'In budget'}
            </Badge>
          ) : null}
        </div>
      </div>
      {open && (
        <div className="ml-8 mt-3 space-y-3 max-md:ml-0 rounded-lg border border-line bg-surface-sunken/40 p-3">
          <Field label="Day" className="max-w-[12rem]">
            <Input
              type="date"
              value={day}
              max={istToday()}
              onChange={(e) => e.target.value && setDay(e.target.value)}
            />
          </Field>
          <LineForm
            key={day}
            day={day}
            target={{
              kind: t.kind,
              engagementId: t.engagementId,
              taskId: t.taskId,
              oneTimeTaskId: t.oneTimeTaskId,
              label,
              activityCode: t.activityCode,
            }}
            onDone={(v) => {
              setOpen(false);
              onLogged(v);
            }}
            onCancel={() => setOpen(false)}
          />
          {t.kind === 'one_time' && (
            <Button
              size="sm"
              variant="ghost"
              disabled={close.isPending}
              onClick={() => close.mutate()}
            >
              Mark this one-time task done
            </Button>
          )}
        </div>
      )}
    </li>
  );
}

/** My timesheet → My tasks: what is assigned to me, and my one-time tasks. */
export function MyTasksTab({ onDay }: { onDay: (day: string) => void }): JSX.Element {
  const qc = useQueryClient();
  const [making, setMaking] = useState(false);
  const q = useQuery({
    queryKey: ['timesheet', 'my-tasks'],
    queryFn: () => apiFetch<MyTaskItem[]>('/timesheet/my-tasks'),
  });
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['timesheet'] });
  };
  const eng = q.data?.filter((t) => t.kind === 'engagement') ?? [];
  const one = q.data?.filter((t) => t.kind === 'one_time') ?? [];
  return (
    <div className="space-y-4">
      <Card>
        <div className="border-b border-line px-4 py-3">
          <button
            type="button"
            className="group flex items-center gap-2 text-sm font-medium text-primary-700"
            aria-expanded={making}
            onClick={() => setMaking((m) => !m)}
          >
            <ExpandToggle open={making} /> <Plus className="h-3.5 w-3.5" aria-hidden /> New one-time
            task
          </button>
          {making && (
            <div className="ml-7 mt-3 max-md:ml-0">
              <NewOneTimeTask
                onDone={() => {
                  setMaking(false);
                  refresh();
                }}
              />
            </div>
          )}
        </div>
        {q.isLoading && (
          <div className="p-4">
            <Spinner label="Loading your tasks…" />
          </div>
        )}
        {q.isError && <EmptyState>Could not load your tasks.</EmptyState>}
        {q.data && q.data.length === 0 && (
          <div className="px-4 py-6 text-center text-sm text-ink-muted">
            Nothing assigned to you — make a one-time task for training, firm work or a client’s ad
            hoc ask.
          </div>
        )}
        {[
          ['Engagement tasks', eng],
          ['One-time tasks', one],
        ].map(([title, list]) =>
          (list as MyTaskItem[]).length ? (
            <section key={title as string}>
              <h3 className="border-b border-line bg-surface-raised px-4 py-1.5 text-xs font-semibold uppercase tracking-wide text-ink-muted">
                {title as string}
              </h3>
              <ul className="divide-y divide-line">
                {(list as MyTaskItem[]).map((t) => (
                  <TaskRow
                    key={t.taskId ?? t.oneTimeTaskId}
                    t={t}
                    onLogged={(v) => {
                      refresh();
                      onDay(v.day);
                    }}
                  />
                ))}
              </ul>
            </section>
          ) : null,
        )}
      </Card>
    </div>
  );
}
