'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  hoursText,
  type TaskTemplate,
  type TaskTemplatesView,
  type UpsertTaskTemplateInput,
} from '@hsdg/contracts';
import { apiFetch, ApiError } from '@/lib/api';
import { useToast } from '@/lib/toast';
import { activitiesFor } from '@/lib/timesheet';
import { ExpandToggle } from '@/components/inline-panel';
import { Field, Input, Select } from '@/components/form';
import { TableCards } from '@/components/phone';
import { Badge, Button, Card, Spinner } from '@/components/ui';
import { useTimesheetSettings } from './line-form';

export const TASK_TEMPLATES_KEY = ['timesheet', 'task-templates'] as const;

interface DraftItem {
  title: string;
  activityCode: string;
  hours: string;
  dueAfterDays: string;
}

interface Draft {
  serviceId: string;
  name: string;
  active: boolean;
  items: DraftItem[];
}

const BLANK_ITEM: DraftItem = { title: '', activityCode: '', hours: '', dueAfterDays: '' };

function draftOf(t: TaskTemplate | null): Draft {
  if (!t) return { serviceId: '', name: '', active: true, items: [{ ...BLANK_ITEM }] };
  return {
    serviceId: t.serviceId ?? '',
    name: t.name,
    active: t.active,
    items: t.items.map((i) => ({
      title: i.title,
      activityCode: i.activityCode ?? '',
      hours: i.budgetMinutes == null ? '' : String(i.budgetMinutes / 60),
      dueAfterDays: i.dueAfterDays == null ? '' : String(i.dueAfterDays),
    })),
  };
}

/** The draft as the API takes it, or why it cannot go yet. */
export function templateInput(
  id: string | null,
  d: Draft,
): { input: UpsertTaskTemplateInput } | { problem: string } {
  if (d.name.trim().length < 3) return { problem: 'Give the template a name.' };
  const items = d.items.filter((i) => i.title.trim() || i.hours || i.dueAfterDays);
  if (!items.length) return { problem: 'Add at least one task.' };
  const out: UpsertTaskTemplateInput['items'] = [];
  for (const [n, i] of items.entries()) {
    if (i.title.trim().length < 2) return { problem: `Task ${n + 1} needs a title.` };
    const h = i.hours.trim() === '' ? null : Number(i.hours);
    if (h !== null && !(h >= 0 && h <= 10_000))
      return { problem: `Task ${n + 1}: the budget is hours, 0–10,000.` };
    const due = i.dueAfterDays.trim() === '' ? null : Number(i.dueAfterDays);
    if (due !== null && !(Number.isInteger(due) && due >= 0 && due <= 730))
      return { problem: `Task ${n + 1}: due 0–730 days after the start.` };
    out.push({
      title: i.title.trim(),
      activityCode: i.activityCode || null,
      budgetHours: h,
      dueAfterDays: due,
    });
  }
  return {
    input: {
      ...(id ? { id } : {}),
      serviceId: d.serviceId || null,
      name: d.name.trim(),
      active: d.active,
      items: out,
    },
  };
}

function TemplateRow({
  t,
  view,
}: {
  t: TaskTemplate | null;
  view: TaskTemplatesView;
}): JSX.Element {
  const qc = useQueryClient();
  const toast = useToast();
  const settings = useTimesheetSettings();
  const acts = activitiesFor(settings.data?.activities ?? [], 'engagement');
  const [open, setOpen] = useState(false);
  const [d, setD] = useState<Draft>(() => draftOf(t));
  const built = templateInput(t?.id ?? null, d);
  const save = useMutation({
    mutationFn: (input: UpsertTaskTemplateInput) =>
      apiFetch<TaskTemplatesView>('/timesheet/task-templates', { method: 'PUT', body: input }),
    onSuccess: (v) => {
      qc.setQueryData(TASK_TEMPLATES_KEY, v);
      toast('Template saved.', 'success');
      setOpen(false);
      if (!t) setD(draftOf(null));
    },
    onError: (err) =>
      toast(err instanceof ApiError ? err.message : 'Could not save the template.', 'error'),
  });
  const setItem = (n: number, patch: Partial<DraftItem>) =>
    setD({ ...d, items: d.items.map((i, k) => (k === n ? { ...i, ...patch } : i)) });
  const total = d.items.reduce((s, i) => s + (Number(i.hours) || 0), 0);
  return (
    <li className="px-4 py-2.5">
      <button
        type="button"
        className="group flex w-full items-center gap-3 text-left"
        aria-expanded={open}
        aria-label={t ? `${view.canEdit ? 'Edit' : 'Show'} ${t.name}` : 'New template'}
        onClick={() => setOpen((o) => !o)}
      >
        <ExpandToggle open={open} />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium text-ink">{t ? t.name : 'New template'}</p>
          {t && (
            <p className="text-xs text-ink-muted">
              {t.serviceName ?? 'Any service'} · {t.items.length} task
              {t.items.length === 1 ? '' : 's'}
              {t.totalMinutes > 0 && ` · ${hoursText(t.totalMinutes)}`}
              {t.updatedByName && ` · last changed by ${t.updatedByName}`}
            </p>
          )}
        </div>
        {t && !t.active && <Badge tone="warn">Off</Badge>}
      </button>
      {open && (
        <div className="ml-8 mt-3 space-y-3 max-md:ml-0 rounded-lg border border-line bg-surface-sunken/40 p-3">
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Name">
              <Input
                value={d.name}
                disabled={!view.canEdit}
                maxLength={120}
                onChange={(e) => setD({ ...d, name: e.target.value })}
              />
            </Field>
            <Field label="For the service" hint="Offered first on its engagements">
              <Select
                value={d.serviceId}
                disabled={!view.canEdit}
                onChange={(e) => setD({ ...d, serviceId: e.target.value })}
              >
                <option value="">Any service</option>
                {view.services.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.lineName ? `${s.lineName} — ${s.name}` : s.name}
                  </option>
                ))}
              </Select>
            </Field>
            <label className="flex items-center gap-2 self-end pb-2 text-sm">
              <input
                type="checkbox"
                checked={d.active}
                disabled={!view.canEdit}
                onChange={(e) => setD({ ...d, active: e.target.checked })}
              />{' '}
              In use
            </label>
          </div>
          <TableCards>
            <table className="min-w-full text-sm">
              <thead>
                <tr className="text-xs text-ink-muted">
                  <th data-cell="full" className="py-1 text-left font-medium">
                    Task
                  </th>
                  <th className="px-2 py-1 text-left font-medium">Activity</th>
                  <th className="px-2 py-1 text-right font-medium">Hours</th>
                  <th className="px-2 py-1 text-right font-medium">Due after (days)</th>
                  {view.canEdit && (
                    <th data-cell="action" className="sr-only">
                      Remove
                    </th>
                  )}
                </tr>
              </thead>
              <tbody>
                {d.items.map((i, n) => (
                  <tr key={n}>
                    <td className="py-1 pr-2">
                      <Input
                        aria-label={`Task ${n + 1} title`}
                        className="min-w-[14rem] py-1 max-md:min-w-0"
                        value={i.title}
                        disabled={!view.canEdit}
                        maxLength={200}
                        onChange={(e) => setItem(n, { title: e.target.value })}
                      />
                    </td>
                    <td className="px-2 py-1">
                      <Select
                        aria-label={`Task ${n + 1} activity`}
                        className="w-36 py-1 text-xs"
                        value={i.activityCode}
                        disabled={!view.canEdit}
                        onChange={(e) => setItem(n, { activityCode: e.target.value })}
                      >
                        <option value="">Any activity</option>
                        {acts.map((a) => (
                          <option key={a.code} value={a.code}>
                            {a.name}
                          </option>
                        ))}
                      </Select>
                    </td>
                    <td className="px-2 py-1">
                      <Input
                        aria-label={`Task ${n + 1} hours`}
                        className="ml-auto w-20 py-1 text-right"
                        inputMode="decimal"
                        value={i.hours}
                        disabled={!view.canEdit}
                        onChange={(e) => setItem(n, { hours: e.target.value })}
                      />
                    </td>
                    <td className="px-2 py-1">
                      <Input
                        aria-label={`Task ${n + 1} due after days`}
                        className="ml-auto w-20 py-1 text-right"
                        inputMode="numeric"
                        value={i.dueAfterDays}
                        disabled={!view.canEdit}
                        onChange={(e) => setItem(n, { dueAfterDays: e.target.value })}
                      />
                    </td>
                    {view.canEdit && (
                      <td className="py-1 pl-2 text-right">
                        <Button
                          size="sm"
                          variant="ghost"
                          aria-label={`Remove task ${n + 1}`}
                          disabled={d.items.length === 1}
                          onClick={() => setD({ ...d, items: d.items.filter((_, k) => k !== n) })}
                        >
                          −
                        </Button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </TableCards>
          {view.canEdit && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Button
                size="sm"
                variant="secondary"
                disabled={d.items.length >= 100}
                onClick={() => setD({ ...d, items: [...d.items, { ...BLANK_ITEM }] })}
              >
                + Add a task
              </Button>
              <div className="flex items-center gap-3">
                <span className="text-xs text-ink-muted">
                  {'problem' in built ? built.problem : `${total} h in all`}
                </span>
                <Button
                  size="sm"
                  disabled={save.isPending || 'problem' in built}
                  onClick={() => 'input' in built && save.mutate(built.input)}
                >
                  Save template
                </Button>
              </div>
            </div>
          )}
        </div>
      )}
    </li>
  );
}

/**
 * Settings → Task templates: the tasks an engagement of a service usually has,
 * with their activity, hours budget and due date. The engagement's manager adds
 * one from the engagement's Time budget card.
 */
export function TaskTemplatesCard(): JSX.Element {
  const q = useQuery({
    queryKey: TASK_TEMPLATES_KEY,
    queryFn: () => apiFetch<TaskTemplatesView>('/timesheet/task-templates'),
  });
  return (
    <Card>
      <h2 className="border-b border-line px-4 py-2.5 text-sm font-semibold text-ink">
        Task templates
      </h2>
      {q.isLoading ? (
        <div className="p-4">
          <Spinner label="Loading the templates…" />
        </div>
      ) : !q.data ? (
        <p className="p-4 text-sm text-ink-muted">Could not load the templates.</p>
      ) : (
        <>
          <p className="px-4 pt-3 text-xs text-ink-muted">
            By engagement type. On an engagement, its partner or manager adds a template’s tasks
            from the Time budget card; due dates count from the engagement’s start.
          </p>
          <ul className="divide-y divide-line">
            {q.data.templates.map((t) => (
              <TemplateRow key={`${t.id}-${t.updatedAt}`} t={t} view={q.data} />
            ))}
            {q.data.canEdit && <TemplateRow key="new" t={null} view={q.data} />}
          </ul>
        </>
      )}
    </Card>
  );
}
