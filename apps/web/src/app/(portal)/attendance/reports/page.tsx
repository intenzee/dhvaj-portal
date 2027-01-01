'use client';

import { Suspense, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { Download, Settings } from 'lucide-react';
import {
  TS_REPORTS,
  type TeamCalendar,
  type TsReport,
  type TsReportCode,
  type TsReportFilters,
} from '@hsdg/contracts';
import { apiFetch, ApiError, downloadFile } from '@/lib/api';
import { cn } from '@/lib/cn';
import { istToday } from '@/lib/people';
import { useToast } from '@/lib/toast';
import { thisMonth } from '@/lib/attendance';
import type { OfficeRow } from '@/lib/types';
import { cellShown, filterQuery, monthRange } from '@/lib/timesheet';
import { useTimesheetSettings } from '@/components/timesheet/line-form';
import { ScorecardView } from '@/components/timesheet/scorecard';
import { Field, Input, Select } from '@/components/form';
import { ScrollTabs, TableScroll } from '@/components/phone';
import { Button, Card, EmptyState, PageHeader, Spinner } from '@/components/ui';

function ReportTable({ r }: { r: TsReport }): JSX.Element {
  const right = (k: string) => k === 'hours' || k === 'number' || k === 'percent' || k === 'money';
  return (
    <div className="space-y-3">
      {r.tiles && r.tiles.length > 0 && (
        <div className="grid gap-2 max-md:grid-cols-2 sm:grid-cols-2 lg:grid-cols-4">
          {r.tiles.map((t) => (
            <Card key={t.label} className="px-4 py-3">
              <p className="text-xs text-ink-muted">{t.label}</p>
              <p className="text-xl font-bold text-ink">{cellShown(t.value, t.kind)}</p>
            </Card>
          ))}
        </div>
      )}
      <Card className="overflow-hidden">
        {r.rows.length === 0 ? (
          <div className="px-4 py-8 text-center text-sm text-ink-muted">Nothing in the range.</div>
        ) : (
          <TableScroll>
            <table className="min-w-full text-xs">
              <thead>
                <tr className="border-b border-line bg-surface-raised text-ink-muted">
                  {r.columns.map((c) => (
                    <th
                      key={c.key}
                      className={cn(
                        'whitespace-nowrap px-2.5 py-2 font-medium max-md:first:sticky max-md:first:left-0 max-md:first:bg-surface-raised',
                        right(c.kind) ? 'text-right' : 'text-left',
                      )}
                    >
                      {c.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {r.rows.map((row, i) => (
                  <tr key={i} className="border-b border-line">
                    {r.columns.map((c) => (
                      <td
                        key={c.key}
                        className={cn(
                          'whitespace-nowrap px-2.5 py-1.5 max-md:first:sticky max-md:first:left-0 max-md:first:max-w-[45vw] max-md:first:truncate max-md:first:bg-surface',
                          right(c.kind) && 'text-right',
                          c.kind === 'status' && 'text-center font-medium',
                        )}
                      >
                        {c.kind === 'status' && (row[c.key] ?? '') === ''
                          ? ''
                          : cellShown(row[c.key], c.kind)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
              {r.totals && (
                <tfoot>
                  <tr className="bg-surface-raised font-semibold">
                    {r.columns.map((c) => (
                      <td
                        key={c.key}
                        className={cn(
                          'whitespace-nowrap px-2.5 py-2 max-md:first:sticky max-md:first:left-0 max-md:first:bg-surface-raised',
                          right(c.kind) && 'text-right',
                        )}
                      >
                        {r.totals![c.key] === undefined ? '' : cellShown(r.totals![c.key], c.kind)}
                      </td>
                    ))}
                  </tr>
                </tfoot>
              )}
            </table>
          </TableScroll>
        )}
      </Card>
      {r.note && <p className="text-xs text-ink-muted">{r.note}</p>}
    </div>
  );
}

function Reports(): JSX.Element {
  const params = useSearchParams();
  const router = useRouter();
  const toast = useToast();
  const settings = useTimesheetSettings();
  const code = (TS_REPORTS.find((r) => r.code === params.get('r'))?.code ?? 'R1') as TsReportCode;
  const view = params.get('view') === 'scorecard' ? 'scorecard' : 'reports';
  const month = monthRange(thisMonth());
  const [f, setF] = useState<TsReportFilters>({
    from: month.from,
    to: istToday() < month.to ? istToday() : month.to,
  });
  const [person, setPerson] = useState('');
  const set = (patch: Partial<TsReportFilters>) => setF((x) => ({ ...x, ...patch }));
  const go = (p: Record<string, string>) =>
    router.replace(`/attendance/reports?${new URLSearchParams(p).toString()}`, { scroll: false });
  const query = filterQuery(f);

  const offices = useQuery({
    queryKey: ['offices'],
    queryFn: () => apiFetch<OfficeRow[]>('/offices'),
    staleTime: 300_000,
  });
  // The people you may read, for the person filter and the scorecard.
  const people = useQuery({
    queryKey: ['timesheet', 'team', month.from, month.to],
    queryFn: () => apiFetch<TeamCalendar>(`/timesheet/team?from=${month.from}&to=${month.from}`),
    staleTime: 300_000,
  });
  const report = useQuery({
    queryKey: ['timesheet', 'report', code, query],
    queryFn: () => apiFetch<TsReport>(`/timesheet/reports/${code}?${query}`),
    enabled: view === 'reports' && !!f.from && !!f.to && f.from <= f.to,
  });
  const exportAs = async (format: 'csv' | 'xlsx' | 'pdf') => {
    try {
      await downloadFile(
        `/timesheet/reports/${code}/export?${query}&format=${format}`,
        `${code}.${format}`,
      );
    } catch (err) {
      toast(err instanceof ApiError ? err.message : 'Could not export.', 'error');
    }
  };
  const meta = TS_REPORTS.find((r) => r.code === code)!;

  return (
    <>
      <PageHeader
        title="Timesheet reports"
        subtitle="Filing, hours, utilisation, budgets, profitability and the scorecard — for the people you may read."
        back={{ href: '/attendance', label: 'My timesheet' }}
        actions={
          settings.data?.canEdit ? (
            <Link href="/attendance/settings">
              <Button size="sm" variant="secondary">
                <Settings className="h-4 w-4" /> Timesheet settings
              </Button>
            </Link>
          ) : undefined
        }
      />
      <ScrollTabs className="mb-4">
        <div className="flex gap-1" role="tablist" aria-label="Reports">
          {(
            [
              ['reports', 'Reports'],
              ['scorecard', 'Scorecards'],
            ] as const
          ).map(([id, label]) => (
            <Button
              key={id}
              size="sm"
              role="tab"
              aria-selected={view === id}
              variant={view === id ? 'primary' : 'secondary'}
              onClick={() => go(id === 'scorecard' ? { view: 'scorecard' } : { r: code })}
            >
              {label}
            </Button>
          ))}
        </div>
      </ScrollTabs>

      {view === 'scorecard' ? (
        <div className="space-y-4">
          <Field label="Person" className="max-w-sm">
            <Select value={person} onChange={(e) => setPerson(e.target.value)}>
              <option value="">Me</option>
              {people.data?.people.map((p) => (
                <option key={p.employeeId} value={p.employeeId}>
                  {p.employeeName} ({p.employeeCode})
                </option>
              ))}
            </Select>
          </Field>
          <ScorecardView key={person || 'me'} employeeId={person || undefined} />
        </div>
      ) : (
        <div className="grid gap-4 lg:grid-cols-[15rem_1fr]">
          <Field label="Report" className="md:hidden">
            <Select value={code} onChange={(e) => go({ r: e.target.value })}>
              {TS_REPORTS.map((r) => (
                <option key={r.code} value={r.code}>
                  {r.code} · {r.title}
                </option>
              ))}
            </Select>
          </Field>
          <nav aria-label="Report list" className="space-y-1 max-md:hidden">
            {TS_REPORTS.map((r) => (
              <button
                key={r.code}
                type="button"
                onClick={() => go({ r: r.code })}
                aria-current={r.code === code ? 'page' : undefined}
                className={cn(
                  'block w-full rounded-lg px-3 py-2 text-left text-sm transition',
                  r.code === code
                    ? 'bg-primary-50 font-medium text-primary-700'
                    : 'text-ink hover:bg-surface-sunken',
                )}
              >
                <span className="mr-1.5 text-xs text-ink-muted">{r.code}</span>
                {r.title}
              </button>
            ))}
          </nav>
          <div className="min-w-0 space-y-4">
            <div>
              <h2 className="text-lg font-semibold text-ink max-md:hidden">
                {meta.code} · {meta.title}
              </h2>
              <p className="text-sm text-ink-muted">{meta.about}</p>
            </div>
            <Card className="grid gap-3 p-4 max-md:grid-cols-2 sm:grid-cols-2 lg:grid-cols-5 lg:items-end">
              <Field label="From">
                <Input type="date" value={f.from} onChange={(e) => set({ from: e.target.value })} />
              </Field>
              <Field label="To">
                <Input type="date" value={f.to} onChange={(e) => set({ to: e.target.value })} />
              </Field>
              <Field label="Branch">
                <Select
                  value={f.officeId ?? ''}
                  onChange={(e) => set({ officeId: e.target.value || undefined })}
                >
                  <option value="">All</option>
                  {offices.data
                    ?.filter((o) => o.isActive)
                    .map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.name}
                      </option>
                    ))}
                </Select>
              </Field>
              <Field label="Person">
                <Select
                  value={f.employeeId ?? ''}
                  onChange={(e) => set({ employeeId: e.target.value || undefined })}
                >
                  <option value="">Everyone</option>
                  {people.data?.people.map((p) => (
                    <option key={p.employeeId} value={p.employeeId}>
                      {p.employeeName}
                    </option>
                  ))}
                </Select>
              </Field>
              <div className="flex flex-wrap gap-1.5 max-md:col-span-2">
                {(['csv', 'xlsx', 'pdf'] as const).map((fmt) => (
                  <Button
                    key={fmt}
                    size="sm"
                    variant="secondary"
                    onClick={() => void exportAs(fmt)}
                  >
                    <Download className="h-3.5 w-3.5" /> {fmt.toUpperCase()}
                  </Button>
                ))}
              </div>
            </Card>
            {report.isLoading && <Spinner label="Working out the report…" />}
            {report.isError && (
              <EmptyState>
                {report.error instanceof ApiError
                  ? report.error.message
                  : 'Could not load the report.'}
              </EmptyState>
            )}
            {report.data && <ReportTable r={report.data} />}
          </div>
        </div>
      )}
    </>
  );
}

export default function TimesheetReportsPage(): JSX.Element {
  return (
    <Suspense fallback={<Spinner />}>
      <Reports />
    </Suspense>
  );
}
