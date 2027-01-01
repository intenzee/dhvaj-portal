'use client';

import { Fragment, useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, Download } from 'lucide-react';
import {
  FILING_FIGURE_FORM_LABEL,
  PERMISSION,
  workItemHref,
  type FilingFigureForm,
  type FilingFiguresGroupBy,
  type FilingFiguresQuery,
  type FilingFiguresRegister,
  type PeriodSection,
  type Stream,
} from '@hsdg/contracts';
import { apiFetch, downloadFile } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { can } from '@/lib/principal';
import { formatDate } from '@/lib/format';
import { istToday } from '@/lib/people';
import type { OfficeRow } from '@/lib/types';
import {
  filingFiguresQs,
  formatFigure,
  groupFigures,
  recentFys,
} from '@/lib/filing-figures';
import { EntityPicker, type Picked } from '@/components/entity-picker';
import { TableCards } from '@/components/phone';
import {
  Badge,
  Button,
  Card,
  CardBody,
  CardHeader,
  CardTitle,
  EmptyState,
  PageHeader,
  Spinner,
} from '@/components/ui';

const FORMS: FilingFigureForm[] = [
  'gstr1',
  'gstr3b',
  'pmt06',
  'cmp08',
  'gst_inward',
  'gst_annual',
  'tds',
  'income_tax',
  'roc',
];

const select =
  'rounded-lg border border-line-strong bg-surface px-2.5 py-1.5 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-primary-500/40';

function Field({ label, children }: { label: string; children: React.ReactNode }): JSX.Element {
  return (
    <label className="flex flex-col gap-1 text-xs font-medium text-ink-muted">
      {label}
      {children}
    </label>
  );
}

/**
 * Change list 10 — Reports → Filing figures. Every filing's figures in one
 * table per form, with totals, grouped by client or month, and an Excel
 * download of exactly what is on screen. Rows are only the filings the person
 * can already open.
 */
export default function FilingFiguresPage(): JSX.Element {
  const { principal } = useAuth();
  const allowed = can(principal, PERMISSION.engagementRead);
  const fys = recentFys(istToday());
  const [fy, setFy] = useState<string>(fys[0]!);
  const [fromMonth, setFromMonth] = useState('');
  const [toMonth, setToMonth] = useState('');
  const [stream, setStream] = useState<FilingFiguresQuery['stream'] | ''>('');
  const [form, setForm] = useState<FilingFigureForm | ''>('');
  const [officeCode, setOfficeCode] = useState('');
  const [filed, setFiled] = useState<FilingFiguresQuery['filed'] | ''>('');
  const [client, setClient] = useState<Picked | null>(null);
  const [groupBy, setGroupBy] = useState<FilingFiguresGroupBy>('client');
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const query: FilingFiguresQuery = {
    fy: fy || undefined,
    fromMonth: fromMonth || undefined,
    toMonth: toMonth || undefined,
    stream: stream || undefined,
    form: form || undefined,
    officeCode: officeCode || undefined,
    filed: filed || undefined,
    entityId: client?.id,
  };
  const qs = filingFiguresQs(query);
  const register = useQuery({
    queryKey: ['reports', 'filing-figures', qs],
    queryFn: () => apiFetch<FilingFiguresRegister>(`/reports/filing-figures${qs}`),
    enabled: allowed,
  });
  const offices = useQuery({
    queryKey: ['admin', 'offices'],
    queryFn: () => apiFetch<OfficeRow[]>('/offices'),
    enabled: allowed,
  });

  if (!allowed) {
    return (
      <div>
        <PageHeader title="Filing figures" back={{ href: '/reports', label: 'Reports & MIS' }} />
        <EmptyState>You don’t have access to filings.</EmptyState>
      </div>
    );
  }

  const download = async (): Promise<void> => {
    setDownloading(true);
    setError(null);
    try {
      await downloadFile(`/reports/filing-figures/export${qs}`, 'filing-figures.xlsx');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Download failed.');
    } finally {
      setDownloading(false);
    }
  };

  const reg = register.data;
  const missingCount = reg?.rows.filter((r) => r.missing.length).length ?? 0;

  return (
    <div>
      <PageHeader
        title="Filing figures"
        subtitle="The figures entered on every filing — taxable value, tax, ITC, cash paid and the rest — in one place, with totals."
        back={{ href: '/reports', label: 'Reports & MIS' }}
        actions={
          <Button onClick={() => void download()} disabled={downloading || !reg?.rows.length}>
            <Download className="h-4 w-4" aria-hidden />
            {downloading ? 'Preparing…' : 'Download to Excel'}
          </Button>
        }
      />

      <Card className="mb-4">
        <CardBody>
          <div className="grid gap-3 grid-cols-[repeat(auto-fill,minmax(10rem,1fr))]">
            <Field label="Financial year">
              <select className={select} value={fy} onChange={(e) => setFy(e.target.value)}>
                <option value="">Any</option>
                {fys.map((y) => (
                  <option key={y} value={y}>
                    FY {y}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="From month">
              <input
                type="month"
                className={select}
                value={fromMonth}
                onChange={(e) => setFromMonth(e.target.value)}
              />
            </Field>
            <Field label="To month">
              <input
                type="month"
                className={select}
                value={toMonth}
                onChange={(e) => setToMonth(e.target.value)}
              />
            </Field>
            <Field label="Stream">
              <select
                className={select}
                value={stream}
                onChange={(e) => {
                  setStream(e.target.value as FilingFiguresQuery['stream'] | '');
                  setForm('');
                }}
              >
                <option value="">All</option>
                <option value="gst">GST</option>
                <option value="tds">TDS</option>
                <option value="income_tax">Income tax</option>
                <option value="roc">ROC</option>
              </select>
            </Field>
            <Field label="Form">
              <select
                className={select}
                value={form}
                onChange={(e) => setForm(e.target.value as FilingFigureForm | '')}
              >
                <option value="">All</option>
                {FORMS.map((f) => (
                  <option key={f} value={f}>
                    {FILING_FIGURE_FORM_LABEL[f]}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Office">
              <select
                className={select}
                value={officeCode}
                onChange={(e) => setOfficeCode(e.target.value)}
              >
                <option value="">All</option>
                {(offices.data ?? []).map((o) => (
                  <option key={o.id} value={o.code}>
                    {o.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Filed">
              <select
                className={select}
                value={filed}
                onChange={(e) => setFiled(e.target.value as FilingFiguresQuery['filed'] | '')}
              >
                <option value="">Filed and not filed</option>
                <option value="filed">Filed</option>
                <option value="not_filed">Not filed</option>
              </select>
            </Field>
            <Field label="Group by">
              <select
                className={select}
                value={groupBy}
                onChange={(e) => setGroupBy(e.target.value as FilingFiguresGroupBy)}
              >
                <option value="client">Client</option>
                <option value="month">Month</option>
              </select>
            </Field>
          </div>
          <div className="mt-3 max-w-md">
            <Field label="Client">
              <EntityPicker value={client} onChange={setClient} exclude={new Set()} />
            </Field>
          </div>
        </CardBody>
      </Card>

      {error && (
        <p role="alert" className="mb-3 text-sm text-danger-700">
          {error}
        </p>
      )}

      {register.isLoading ? (
        <Spinner />
      ) : register.isError ? (
        <EmptyState>
          {register.error instanceof Error ? register.error.message : 'Could not load the figures.'}
        </EmptyState>
      ) : !reg || reg.rows.length === 0 ? (
        <EmptyState>No filings match these filters.</EmptyState>
      ) : (
        <div className="space-y-4">
          <p className="flex flex-wrap items-center gap-2 text-sm text-ink-muted">
            {reg.total} filing{reg.total === 1 ? '' : 's'}
            {missingCount > 0 && (
              <Badge tone="warn">
                <AlertTriangle className="mr-1 h-3 w-3" aria-hidden />
                {missingCount} with figures missing
              </Badge>
            )}
            {reg.truncated && (
              <Badge tone="warn">Showing the first {reg.total} — narrow the filters</Badge>
            )}
          </p>
          {reg.sheets.map((sheet) => {
            const rows = reg.rows.filter((r) => r.form === sheet.form);
            const groups = groupFigures(rows, groupBy, sheet.columns);
            const totals = reg.totals[sheet.form] ?? {};
            const span = 6 + sheet.columns.length;
            return (
              <Card key={sheet.form} data-form={sheet.form}>
                <CardHeader>
                  <CardTitle>
                    {sheet.label}{' '}
                    <span className="text-sm font-normal text-ink-muted">· {rows.length}</span>
                  </CardTitle>
                </CardHeader>
                <TableCards>
                  <table className="min-w-full text-sm">
                    <thead className="bg-surface-sunken text-left text-xs text-ink-muted">
                      <tr>
                        <th className="px-3 py-2 font-medium">Client</th>
                        <th className="px-3 py-2 font-medium">Registration</th>
                        <th className="px-3 py-2 font-medium">Period</th>
                        <th className="px-3 py-2 font-medium">Due</th>
                        <th className="px-3 py-2 font-medium">Filed</th>
                        <th className="px-3 py-2 font-medium">ARN / Ack</th>
                        {sheet.columns.map((c) => (
                          <th
                            key={c.key}
                            className={
                              c.kind === 'amount' || c.kind === 'integer'
                                ? 'px-3 py-2 text-right font-medium'
                                : 'px-3 py-2 font-medium'
                            }
                          >
                            {c.label}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {groups.map((g) => (
                        <Fragment key={g.key}>
                          {groups.length > 1 && (
                            <tr className="border-t border-line bg-surface-raised">
                              <td colSpan={span} className="px-3 py-1.5 text-xs font-semibold text-ink">
                                {g.label}
                              </td>
                            </tr>
                          )}
                          {g.rows.map((r) => (
                            <tr key={r.instanceId} className="border-t border-line">
                              <td className="px-3 py-2">
                                <Link
                                  href={`/entities/${r.entityId}`}
                                  className="text-primary-700 hover:underline"
                                >
                                  {r.client}
                                </Link>
                              </td>
                              <td className="px-3 py-2 font-mono text-xs">{r.registration ?? '—'}</td>
                              <td className="px-3 py-2">
                                <Link
                                  href={workItemHref({
                                    engagementId: r.engagementId,
                                    engagementKind: 'compliance',
                                    instanceId: r.instanceId,
                                    stream: r.stream as Stream | null,
                                    financialYear: r.financialYear,
                                    periodKey: r.periodKey,
                                    section: r.section as PeriodSection | null,
                                    registrationNumber: r.registration,
                                  })}
                                  className="text-primary-700 hover:underline"
                                >
                                  {r.period}
                                </Link>
                                {r.missing.length > 0 && (
                                  <span
                                    className="ml-1.5 inline-flex"
                                    title={`Missing: ${r.missing.join(', ')}`}
                                  >
                                    <Badge tone="warn">Missing</Badge>
                                  </span>
                                )}
                              </td>
                              <td className="px-3 py-2 whitespace-nowrap">{formatDate(r.due)}</td>
                              <td className="px-3 py-2 whitespace-nowrap">
                                {r.filedOn ? formatDate(r.filedOn) : <Badge>Not filed</Badge>}
                              </td>
                              <td className="px-3 py-2 font-mono text-xs">{r.reference ?? ''}</td>
                              {sheet.columns.map((c) => (
                                <td
                                  key={c.key}
                                  className={
                                    c.kind === 'amount' || c.kind === 'integer'
                                      ? 'px-3 py-2 text-right tabular-nums'
                                      : 'px-3 py-2'
                                  }
                                >
                                  {formatFigure(c, r.figures[c.key])}
                                </td>
                              ))}
                            </tr>
                          ))}
                          {groups.length > 1 && (
                            <tr className="border-t border-line text-xs text-ink-muted">
                              <td colSpan={6} className="px-3 py-1.5 text-right">
                                {g.label} total
                              </td>
                              {sheet.columns.map((c) => (
                                <td key={c.key} className="px-3 py-1.5 text-right tabular-nums">
                                  {c.kind === 'amount' ? formatFigure(c, g.totals[c.key]) : ''}
                                </td>
                              ))}
                            </tr>
                          )}
                        </Fragment>
                      ))}
                      <tr className="border-t-2 border-line-strong font-semibold">
                        <td colSpan={6} className="px-3 py-2 text-right">
                          Total
                        </td>
                        {sheet.columns.map((c) => (
                          <td key={c.key} className="px-3 py-2 text-right tabular-nums">
                            {c.kind === 'amount' ? formatFigure(c, totals[c.key]) : ''}
                          </td>
                        ))}
                      </tr>
                    </tbody>
                  </table>
                </TableCards>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
