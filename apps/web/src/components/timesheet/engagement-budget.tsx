'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { hoursText, type BudgetLevel, type EngagementBudget } from '@hsdg/contracts';
import { apiFetch, ApiError } from '@/lib/api';
import { cn } from '@/lib/cn';
import { useToast } from '@/lib/toast';
import { activitiesFor } from '@/lib/timesheet';
import { Input, Select } from '@/components/form';
import { Badge, Button, Card, CardBody, CardHeader, CardTitle, Spinner } from '@/components/ui';
import { useTimesheetSettings } from './line-form';

const TONE: Record<BudgetLevel, string> = {
  none: 'neutral',
  ok: 'success',
  warn: 'warn',
  over: 'danger',
};
const LABEL: Record<BudgetLevel, string> = {
  none: 'No budget',
  ok: 'In budget',
  warn: 'Near budget',
  over: 'Over budget',
};

function Bar({
  used,
  pending,
  budget,
}: {
  used: number;
  pending: number;
  budget: number | null;
}): JSX.Element | null {
  if (!budget) return null;
  const pct = (m: number) => `${Math.min(100, (m / budget) * 100)}%`;
  return (
    <div className="mt-1 h-1.5 w-full overflow-hidden rounded bg-surface-sunken" aria-hidden>
      <div className="flex h-full">
        <div
          className={cn('h-full', used > budget ? 'bg-danger-600' : 'bg-primary-600')}
          style={{ width: pct(used) }}
        />
        <div className="h-full bg-primary-300" style={{ width: pct(pending) }} />
      </div>
    </div>
  );
}

function BudgetInput({
  value,
  activity,
  withActivity,
  onSave,
  busy,
}: {
  value: number | null;
  activity?: string | null;
  withActivity: boolean;
  onSave: (hours: number | null, activity: string | null) => void;
  busy: boolean;
}): JSX.Element {
  const settings = useTimesheetSettings();
  const [h, setH] = useState(value ? String(value / 60) : '');
  const [a, setA] = useState(activity ?? '');
  const dirty = h !== (value ? String(value / 60) : '') || (withActivity && a !== (activity ?? ''));
  return (
    <div className="flex items-center justify-end gap-1.5">
      {withActivity && (
        <Select
          className="w-36 py-1 text-xs"
          value={a}
          onChange={(e) => setA(e.target.value)}
          aria-label="Activity"
        >
          <option value="">Any activity</option>
          {activitiesFor(settings.data?.activities ?? [], 'engagement').map((x) => (
            <option key={x.code} value={x.code}>
              {x.name}
            </option>
          ))}
        </Select>
      )}
      <Input
        className="w-20 py-1 text-right text-xs"
        inputMode="decimal"
        placeholder="hours"
        aria-label="Budget hours"
        value={h}
        onChange={(e) => setH(e.target.value)}
      />
      <Button
        size="sm"
        variant="secondary"
        disabled={!dirty || busy || (h !== '' && !(Number(h) >= 0))}
        onClick={() => onSave(h === '' ? null : Number(h), a || null)}
      >
        Save
      </Button>
    </div>
  );
}

/** Engagement → Overview: the hours budget and each task's, against approved and pending time. */
export function EngagementBudgetCard({
  engagementId,
}: {
  engagementId: string;
}): JSX.Element | null {
  const qc = useQueryClient();
  const toast = useToast();
  const key = ['timesheet', 'budget', engagementId];
  const q = useQuery({
    queryKey: key,
    queryFn: () => apiFetch<EngagementBudget>(`/timesheet/budgets/engagements/${engagementId}`),
  });
  const save = useMutation({
    mutationFn: (p: { taskId: string | null; hours: number | null; activity: string | null }) =>
      apiFetch<EngagementBudget>(
        `/timesheet/budgets/engagements/${engagementId}${p.taskId ? `/tasks/${p.taskId}` : ''}`,
        {
          method: 'PUT',
          body: { budgetHours: p.hours, ...(p.taskId ? { activityCode: p.activity } : {}) },
        },
      ),
    onSuccess: (b) => {
      qc.setQueryData(key, b);
      toast('Budget saved.', 'success');
    },
    onError: (err) =>
      toast(err instanceof ApiError ? err.message : 'Could not save the budget.', 'error'),
  });
  if (q.isLoading) return <Spinner label="Loading the time budget…" />;
  if (!q.data) return null;
  const b = q.data;
  return (
    <Card>
      <CardHeader className="flex flex-wrap items-center justify-between gap-2">
        <CardTitle>Time budget</CardTitle>
        <Badge tone={TONE[b.level]}>{LABEL[b.level]}</Badge>
      </CardHeader>
      <CardBody className="space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="min-w-[14rem] flex-1">
            <p className="text-sm text-ink">
              {hoursText(b.approvedMinutes)} approved
              {b.pendingMinutes > 0 && ` · ${hoursText(b.pendingMinutes)} waiting`}
              {b.budgetMinutes ? ` of ${hoursText(b.budgetMinutes)}` : ''}
            </p>
            <Bar used={b.approvedMinutes} pending={b.pendingMinutes} budget={b.budgetMinutes} />
          </div>
          {b.canEdit && (
            <BudgetInput
              value={b.budgetMinutes}
              withActivity={false}
              busy={save.isPending}
              onSave={(hours) => save.mutate({ taskId: null, hours, activity: null })}
            />
          )}
        </div>
        {b.tasks.length > 0 && (
          <div className="overflow-x-auto">
            <table className="min-w-full text-sm">
              <thead>
                <tr className="border-b border-line text-xs text-ink-muted">
                  <th className="py-1.5 text-left font-medium">Task</th>
                  <th className="px-2 py-1.5 text-right font-medium">Logged</th>
                  <th className="px-2 py-1.5 text-right font-medium">
                    {b.canEdit ? 'Activity · budget' : 'Budget'}
                  </th>
                </tr>
              </thead>
              <tbody>
                {b.tasks.map((t) => (
                  <tr key={t.taskId} className="border-b border-line">
                    <td className="py-1.5 pr-2">
                      <p className="text-ink">{t.title}</p>
                      <p className="text-xs text-ink-muted">
                        {t.assigneeName ?? 'Unassigned'}
                        {t.level !== 'none' && (
                          <Badge tone={TONE[t.level]} className="ml-1.5">
                            {LABEL[t.level]}
                          </Badge>
                        )}
                      </p>
                      <Bar
                        used={t.approvedMinutes}
                        pending={t.pendingMinutes}
                        budget={t.budgetMinutes}
                      />
                    </td>
                    <td className="whitespace-nowrap px-2 py-1.5 text-right text-xs">
                      {hoursText(t.approvedMinutes)}
                      {t.pendingMinutes > 0 && (
                        <span className="text-ink-muted"> + {hoursText(t.pendingMinutes)}</span>
                      )}
                    </td>
                    <td className="px-2 py-1.5 text-right">
                      {b.canEdit ? (
                        <BudgetInput
                          value={t.budgetMinutes}
                          activity={t.activityCode}
                          withActivity
                          busy={save.isPending}
                          onSave={(hours, activity) =>
                            save.mutate({ taskId: t.taskId, hours, activity })
                          }
                        />
                      ) : (
                        <span className="text-xs">
                          {t.budgetMinutes ? hoursText(t.budgetMinutes) : '—'}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="text-xs text-ink-muted">
          From the timesheets: the dark bar is approved time, the light bar time waiting for review.
          The lead hears when a task or the engagement nears or passes its budget.
        </p>
      </CardBody>
    </Card>
  );
}
