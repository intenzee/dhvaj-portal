'use client';

import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  KPI_KEYS,
  KPI_LABEL,
  type ActivityCode,
  type KpiKey,
  type TimesheetSettings,
  type TimesheetSettingsView,
  type UpdateTimesheetSettingsInput,
} from '@hsdg/contracts';
import { apiFetch, ApiError } from '@/lib/api';
import { useToast } from '@/lib/toast';
import { TS_SETTINGS_KEY, useTimesheetSettings } from '@/components/timesheet/line-form';
import { ExpandToggle } from '@/components/inline-panel';
import { TaskTemplatesCard } from '@/components/timesheet/task-templates';
import { Field, Input, Select } from '@/components/form';
import { TableCards } from '@/components/phone';
import { Badge, Button, Card, EmptyState, PageHeader, Spinner } from '@/components/ui';

const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const REMINDERS: [keyof Omit<TimesheetSettings['reminders'], 'enabled'>, string][] = [
  ['dailyAt', 'Today not submitted (employee, with a phone / browser alert)'],
  ['nextDayAt', 'Yesterday still missing (employee, with e-mail)'],
  ['weeklyAt', 'Monday: last week’s gaps (employee and manager)'],
  ['escalationAt', 'Wednesday: before the lock (employee and manager)'],
  ['partnerDigestAt', 'Friday: the branch digest (partners)'],
  ['approverAt', 'Lines past the approval SLA (approver)'],
];

function Section({ title, children }: { title: string; children: React.ReactNode }): JSX.Element {
  return (
    <Card>
      <h2 className="border-b border-line px-4 py-2.5 text-sm font-semibold text-ink">{title}</h2>
      <div className="grid gap-3 p-4 sm:grid-cols-2 lg:grid-cols-3">{children}</div>
    </Card>
  );
}

function ActivityRow({ a, canEdit }: { a: ActivityCode | null; canEdit: boolean }): JSX.Element {
  const qc = useQueryClient();
  const toast = useToast();
  const [open, setOpen] = useState(a === null);
  const [d, setD] = useState<ActivityCode>(
    a ?? {
      code: '',
      name: '',
      billingDefault: 'follow',
      appliesTo: 'both',
      sortOrder: 100,
      active: true,
    },
  );
  const save = useMutation({
    mutationFn: () =>
      apiFetch<TimesheetSettingsView>('/timesheet/activities', { method: 'PUT', body: d }),
    onSuccess: (v) => {
      qc.setQueryData(TS_SETTINGS_KEY, v);
      toast('Saved.', 'success');
      if (a) setOpen(false);
      else
        setD({
          code: '',
          name: '',
          billingDefault: 'follow',
          appliesTo: 'both',
          sortOrder: 100,
          active: true,
        });
    },
    onError: (err) =>
      toast(err instanceof ApiError ? err.message : 'Could not save the activity.', 'error'),
  });
  return (
    <li className="px-4 py-2.5">
      <div className="flex items-center gap-3">
        {canEdit && (
          <button
            type="button"
            className="tap group"
            aria-expanded={open}
            aria-label={a ? `Edit ${a.name}` : 'New activity'}
            onClick={() => setOpen((o) => !o)}
          >
            <ExpandToggle open={open} />
          </button>
        )}
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium text-ink">{a ? a.name : 'New activity'}</p>
          {a && (
            <p className="text-xs text-ink-muted">
              {a.code} ·{' '}
              {a.appliesTo === 'both'
                ? 'any task'
                : a.appliesTo === 'engagement'
                  ? 'engagement tasks'
                  : 'one-time tasks'}
            </p>
          )}
        </div>
        {a && (
          <div className="flex gap-1.5">
            {a.billingDefault === 'non_chargeable' && <Badge>Non-chargeable</Badge>}
            {!a.active && <Badge tone="warn">Off</Badge>}
          </div>
        )}
      </div>
      {open && canEdit && (
        <div className="ml-8 mt-3 grid max-md:ml-0 gap-3 rounded-lg border border-line bg-surface-sunken/40 p-3 sm:grid-cols-3">
          <Field label="Code" hint="lower_case, fixed once made">
            <Input
              value={d.code}
              disabled={!!a}
              onChange={(e) => setD({ ...d, code: e.target.value })}
              maxLength={40}
            />
          </Field>
          <Field label="Name">
            <Input
              value={d.name}
              onChange={(e) => setD({ ...d, name: e.target.value })}
              maxLength={80}
            />
          </Field>
          <Field label="Order">
            <Input
              type="number"
              value={d.sortOrder}
              onChange={(e) => setD({ ...d, sortOrder: Number(e.target.value) || 0 })}
            />
          </Field>
          <Field label="Billing">
            <Select
              value={d.billingDefault}
              onChange={(e) =>
                setD({ ...d, billingDefault: e.target.value as ActivityCode['billingDefault'] })
              }
            >
              <option value="follow">Follows the engagement</option>
              <option value="non_chargeable">Always non-chargeable</option>
            </Select>
          </Field>
          <Field label="For">
            <Select
              value={d.appliesTo}
              onChange={(e) =>
                setD({ ...d, appliesTo: e.target.value as ActivityCode['appliesTo'] })
              }
            >
              <option value="both">Any task</option>
              <option value="engagement">Engagement tasks</option>
              <option value="one_time">One-time tasks</option>
            </Select>
          </Field>
          <label className="flex items-center gap-2 self-end pb-2 text-sm">
            <input
              type="checkbox"
              checked={d.active}
              onChange={(e) => setD({ ...d, active: e.target.checked })}
            />{' '}
            In use
          </label>
          <div className="sm:col-span-3">
            <Button
              size="sm"
              disabled={save.isPending || !d.code || !d.name.trim()}
              onClick={() => save.mutate()}
            >
              Save activity
            </Button>
          </div>
        </div>
      )}
    </li>
  );
}

export default function TimesheetSettingsPage(): JSX.Element {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useTimesheetSettings();
  const [s, setS] = useState<TimesheetSettings | null>(null);
  useEffect(() => {
    if (q.data) setS(q.data.settings);
  }, [q.data]);
  const save = useMutation({
    mutationFn: (body: UpdateTimesheetSettingsInput) =>
      apiFetch<TimesheetSettingsView>('/timesheet/settings', { method: 'PATCH', body }),
    onSuccess: (v) => {
      qc.setQueryData(TS_SETTINGS_KEY, v);
      toast('Settings saved.', 'success');
    },
    onError: (err) =>
      toast(err instanceof ApiError ? err.message : 'Could not save the settings.', 'error'),
  });
  if (q.isLoading || (q.data && !s)) return <Spinner />;
  if (!q.data || !s) return <EmptyState>Could not load the settings.</EmptyState>;
  const can = q.data.canEdit;
  const num = (k: keyof TimesheetSettings, label: string, hint?: string, scale = 1) => (
    <Field label={label} hint={hint}>
      <Input
        type="number"
        step={scale === 60 ? 0.25 : 1}
        disabled={!can}
        value={Number(s[k]) / scale}
        onChange={(e) => setS({ ...s, [k]: Math.round(Number(e.target.value) * scale) })}
      />
    </Field>
  );
  const yes = (k: keyof TimesheetSettings, label: string) => (
    <label className="flex items-center gap-2 self-end pb-2 text-sm">
      <input
        type="checkbox"
        disabled={!can}
        checked={Boolean(s[k])}
        onChange={(e) => setS({ ...s, [k]: e.target.checked })}
      />
      {label}
    </label>
  );
  const { updatedAt, updatedByName, ...body } = s;
  return (
    <>
      <PageHeader
        title="Timesheet settings"
        subtitle={
          updatedAt
            ? `Last changed ${new Date(updatedAt).toLocaleString('en-IN')}${updatedByName ? ` by ${updatedByName}` : ''}.`
            : 'The firm’s timesheet rules.'
        }
        back={{ href: '/attendance/reports', label: 'Timesheet reports' }}
        actions={
          can ? (
            <Button disabled={save.isPending} onClick={() => save.mutate(body)}>
              Save settings
            </Button>
          ) : (
            <Badge>Read only — HR, the Managing Partner and admins change these</Badge>
          )
        }
      />
      <div className="space-y-4">
        <Section title="The day">
          {num('standardMinutes', 'Standard day (hours)', 'Short of this needs a reason.', 60)}
          {num('longDayMinutes', 'Long day from (hours)', 'Over this needs a note.', 60)}
          {num('maxDayMinutes', 'Most in a day (hours)', undefined, 60)}
          {num('minNoteChars', 'Shortest note (characters)')}
          {num('backDateDays', 'Days back you may log')}
          {yes('saturdayWorking', 'Saturday is a working day')}
          <Field label="Live from" hint="Days before this are not asked for.">
            <Input
              type="date"
              disabled={!can}
              value={s.goLiveOn}
              onChange={(e) => setS({ ...s, goLiveOn: e.target.value })}
            />
          </Field>
        </Section>
        <Section title="Approval and the lock">
          <Field label="Last week locks on" hint="At 23:59 IST; unfiled days become Not filed.">
            <Select
              disabled={!can}
              value={s.lockWeekday}
              onChange={(e) => setS({ ...s, lockWeekday: Number(e.target.value) })}
            >
              {WEEKDAYS.map((w, i) => (
                <option key={w} value={i + 1}>
                  {w}
                </option>
              ))}
            </Select>
          </Field>
          {num('approvalSlaDays', 'Approve within (days)', 'Then the approver is reminded.')}
          {num('budgetWarnPct', 'Budget warning at (%)')}
          {yes('oneTimeNeedsApproval', 'One-time task time needs approval')}
          {yes('billApprovedOnly', 'Only approved time is billable')}
        </Section>
        <Section title="Reminders (IST)">
          <label className="flex items-center gap-2 text-sm sm:col-span-2 lg:col-span-3">
            <input
              type="checkbox"
              disabled={!can}
              checked={s.reminders.enabled}
              onChange={(e) =>
                setS({ ...s, reminders: { ...s.reminders, enabled: e.target.checked } })
              }
            />
            Send reminders
          </label>
          {REMINDERS.map(([k, label]) => (
            <Field key={k} label={label}>
              <Input
                type="time"
                disabled={!can || !s.reminders.enabled}
                value={s.reminders[k]}
                onChange={(e) => setS({ ...s, reminders: { ...s.reminders, [k]: e.target.value } })}
              />
            </Field>
          ))}
        </Section>
        <Card>
          <h2 className="border-b border-line px-4 py-2.5 text-sm font-semibold text-ink">
            Scorecard KPIs
          </h2>
          <div className="overflow-x-auto p-4">
            <TableCards className="md:overflow-visible">
              <table className="min-w-full text-sm">
                <thead>
                  <tr className="text-xs text-ink-muted">
                    <th className="py-1 text-left font-medium">KPI</th>
                    <th className="px-2 py-1 text-right font-medium">Weight</th>
                    <th className="px-2 py-1 text-right font-medium">Target (%)</th>
                  </tr>
                </thead>
                <tbody>
                  {KPI_KEYS.map((k: KpiKey) => (
                    <tr key={k}>
                      <td className="py-1 text-ink">{KPI_LABEL[k]}</td>
                      <td className="px-2 py-1 text-right">
                        <Input
                          type="number"
                          className="ml-auto w-20 py-1 text-right"
                          disabled={!can}
                          value={s.kpi.weights[k]}
                          onChange={(e) =>
                            setS({
                              ...s,
                              kpi: {
                                ...s.kpi,
                                weights: { ...s.kpi.weights, [k]: Number(e.target.value) || 0 },
                              },
                            })
                          }
                        />
                      </td>
                      <td className="px-2 py-1 text-right">
                        {k === 'utilisation' ? (
                          <span className="text-xs text-ink-muted">by grade, below</span>
                        ) : (
                          <Input
                            type="number"
                            className="ml-auto w-20 py-1 text-right"
                            disabled={!can}
                            value={Math.round(s.kpi.targets[k] * 100)}
                            onChange={(e) =>
                              setS({
                                ...s,
                                kpi: {
                                  ...s.kpi,
                                  targets: {
                                    ...s.kpi.targets,
                                    [k]: (Number(e.target.value) || 0) / 100,
                                  },
                                },
                              })
                            }
                          />
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableCards>
            <p className="mb-2 mt-4 text-xs font-medium text-ink-muted">
              Utilisation target by grade (%)
            </p>
            <div className="flex flex-wrap gap-3">
              {Object.entries(s.kpi.utilisationTargets).map(([g, v]) => (
                <Field
                  key={g}
                  label={g === 'default' ? 'Any other grade' : g}
                  className="w-32 max-md:w-[calc(50%-0.375rem)]"
                >
                  <Input
                    type="number"
                    disabled={!can}
                    value={Math.round(v * 100)}
                    onChange={(e) =>
                      setS({
                        ...s,
                        kpi: {
                          ...s.kpi,
                          utilisationTargets: {
                            ...s.kpi.utilisationTargets,
                            [g]: (Number(e.target.value) || 0) / 100,
                          },
                        },
                      })
                    }
                  />
                </Field>
              ))}
            </div>
          </div>
        </Card>
        <Card>
          <h2 className="border-b border-line px-4 py-2.5 text-sm font-semibold text-ink">
            Activity codes
          </h2>
          <ul className="divide-y divide-line">
            {q.data.activities.map((a) => (
              <ActivityRow key={a.code} a={a} canEdit={can} />
            ))}
            {can && <ActivityRow a={null} canEdit />}
          </ul>
        </Card>
        <TaskTemplatesCard />
      </div>
    </>
  );
}
