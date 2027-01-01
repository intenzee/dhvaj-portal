'use client';

import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import {
  STREAM_LABEL,
  STREAM_LEAD_ROLES,
  feeWithPeriod,
  rupees,
  type ActivityPage,
  type EngagementOverview,
  type EngagementTabs,
  type OverviewDueItem,
  type Stream,
  type WorkItemRef,
  workItemHref,
} from '@hsdg/contracts';
import { apiFetch } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { hasRole } from '@/lib/principal';
import { StreamLeadEditor } from '@/components/engagement/stream-lead-editor';
import { formatDate, formatMoney } from '@/lib/format';
import { Card, CardBody, CardHeader, CardTitle, EmptyState } from '@/components/ui';
import { FilingStatusBadge, daysLeftText, dueTone } from '@/components/filing/filing-status';
import { TableScroll } from '@/components/phone';

export const tabsKey = (engagementId: string) => ['engagement', engagementId, 'tabs'] as const;

/** GET /engagements/:id/tabs — kind, years, streams in scope, Overview widgets. */
export function useEngagementTabs(engagementId: string) {
  return useQuery({
    queryKey: tabsKey(engagementId),
    queryFn: () => apiFetch<EngagementTabs>(`/engagements/${engagementId}/tabs`),
  });
}

/** An Overview due item as a work link (its filing's month and part in the stream tab). */
export function dueItemRef(engagementId: string, d: OverviewDueItem): WorkItemRef {
  return {
    engagementId,
    engagementKind: 'compliance',
    instanceId: d.instanceId,
    stream: d.stream,
    periodKey: d.periodKey,
    section: d.section,
    registrationNumber: d.registrationNumber,
  };
}

function hours(n: number): string {
  return `${Math.round(n * 10) / 10}h`;
}

/**
 * Change 3 — the Overview widgets: due in the next 30 days, overdue, waiting
 * on the client, hours (month / year vs budget), fee vs invoiced, and the
 * pinned comments.
 */
export function OverviewWidgets({
  engagementId,
  tabs,
}: {
  engagementId: string;
  tabs: EngagementTabs;
}): JSX.Element {
  const o = tabs.overview;
  const pinned = useQuery({
    queryKey: ['engagement', engagementId, 'activity', 'pinned'],
    queryFn: () =>
      apiFetch<ActivityPage>(`/engagements/${engagementId}/activity?pinned=true&limit=10`),
  });
  const DueList = ({ items, empty }: { items: OverviewDueItem[]; empty: string }) =>
    items.length === 0 ? (
      <EmptyState>{empty}</EmptyState>
    ) : (
      <ul className="divide-y divide-line text-sm">
        {items.map((d) => (
          <li key={d.instanceId} className="flex flex-wrap items-center gap-2 py-1.5">
            <Link
              href={workItemHref(dueItemRef(engagementId, d))}
              className="font-medium text-primary-700 hover:underline"
            >
              {d.label}
            </Link>
            <span className="text-xs text-ink-muted">
              {d.periodLabel}
              {d.stream && ` · ${STREAM_LABEL[d.stream as Stream] ?? d.stream}`}
              {d.registrationNumber && ` · ${d.registrationNumber}`}
            </span>
            <FilingStatusBadge status={d.workflowStatus} />
            <span className={`ml-auto text-xs ${dueTone(d.daysLeft)}`}>
              {formatDate(d.dueDate)} · {daysLeftText(d.daysLeft)}
            </span>
          </li>
        ))}
      </ul>
    );

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card>
        <CardHeader>
          <CardTitle>Overdue ({o.overdue.length})</CardTitle>
        </CardHeader>
        <CardBody>
          <DueList items={o.overdue} empty="Nothing overdue." />
        </CardBody>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Due in the next 30 days ({o.dueNext30.length})</CardTitle>
        </CardHeader>
        <CardBody>
          <DueList items={o.dueNext30} empty="Nothing due in the next 30 days." />
        </CardBody>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Waiting on client ({o.waitingOnClient.length})</CardTitle>
        </CardHeader>
        <CardBody>
          {o.waitingOnClient.length === 0 ? (
            <EmptyState>Nothing outstanding from the client.</EmptyState>
          ) : (
            <ul className="divide-y divide-line text-sm">
              {o.waitingOnClient.map((w) => (
                <li key={w.id} className="flex flex-wrap items-center gap-2 py-1.5">
                  <span className="text-ink">{w.requestedInfo}</span>
                  {w.stream && (
                    <span className="text-xs text-ink-muted">
                      {STREAM_LABEL[w.stream as Stream] ?? w.stream}
                    </span>
                  )}
                  <span
                    className={`ml-auto text-xs ${w.isOverdue ? 'font-semibold text-danger-700' : 'text-ink-muted'}`}
                  >
                    asked {formatDate(w.requestDate)}
                    {w.escalationDate && ` · escalate ${formatDate(w.escalationDate)}`}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </CardBody>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>
            Hours and fees{tabs.financialYear ? ` · FY ${tabs.financialYear}` : ''}
          </CardTitle>
        </CardHeader>
        <CardBody className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-3">
          <Stat label="This month" value={hours(o.hoursThisMonth)} />
          <Stat
            label="This year"
            value={`${hours(o.hoursThisYear)}${o.budgetHoursThisYear ? ` of ${hours(o.budgetHoursThisYear)}` : ''}`}
            warn={!!o.budgetHoursThisYear && o.hoursThisYear > o.budgetHoursThisYear}
          />
          <Stat label="Fee" value={feeLabel(o)} />
          <Stat label="Invoiced" value={formatMoney(o.invoicedAmount)} />
          <Stat
            label="Unbilled"
            value={o.unbilledAmount != null ? formatMoney(o.unbilledAmount) : '—'}
          />
        </CardBody>
      </Card>
      <Card className="lg:col-span-2">
        <CardHeader>
          <CardTitle>Pinned comments</CardTitle>
        </CardHeader>
        <CardBody>
          {(pinned.data?.items ?? []).length === 0 ? (
            <EmptyState>No pinned comments. Pin one from Activity.</EmptyState>
          ) : (
            <ul className="space-y-2 text-sm">
              {pinned.data!.items.map((c) => (
                <li key={c.id} className="rounded-md border border-line px-3 py-2">
                  <p className="whitespace-pre-wrap text-ink">{c.title}</p>
                  <p className="text-xs text-ink-muted">
                    {c.actorName ?? '—'} · {formatDate(c.occurredAt)}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </CardBody>
      </Card>
    </div>
  );
}

/** CM-4 · "₹5,000 / month (₹60,000 a year)"; a yearly fee as before. */
function feeLabel(o: EngagementOverview): string {
  if (o.feeAmount == null) return '—';
  if (!o.feePeriod || o.feePeriod === 'annual' || o.feePerPeriod == null)
    return formatMoney(o.feeAmount);
  if (o.feePeriod === 'one_time') return feeWithPeriod(o.feePerPeriod, o.feePeriod);
  return `${feeWithPeriod(o.feePerPeriod, o.feePeriod)} (${rupees(o.feeAmount)} a year)`;
}

function Stat({
  label,
  value,
  warn,
}: {
  label: string;
  value: string;
  warn?: boolean;
}): JSX.Element {
  return (
    <div>
      <div className="text-xs uppercase tracking-wide text-ink-faint">{label}</div>
      <div className={warn ? 'font-medium text-danger-700' : 'text-ink'}>{value}</div>
    </div>
  );
}

/** Team tab — who leads each stream (the stream service line's lead). An
 *  administrator or the Managing Partner can change it in place. */
export function StreamLeadsCard({
  tabs,
  engagementId,
}: {
  tabs: EngagementTabs;
  engagementId?: string;
}): JSX.Element | null {
  const { principal } = useAuth();
  const canChange = !!engagementId && hasRole(principal, ...STREAM_LEAD_ROLES);
  if (tabs.streams.length === 0) return null;
  return (
    <Card className="mb-4">
      <CardHeader>
        <CardTitle>Stream leads</CardTitle>
      </CardHeader>
      <CardBody>
        <ul className="grid gap-2 text-sm sm:grid-cols-2 lg:grid-cols-3">
          {tabs.streams.map((s) => (
            <li
              key={s.stream}
              className="flex flex-wrap items-center justify-between gap-x-2 rounded-md border border-line px-3 py-2"
            >
              <span className="font-medium">{STREAM_LABEL[s.stream as Stream] ?? s.stream}</span>
              <span className={s.leadName ? 'text-ink' : 'text-ink-muted'}>
                {s.leadName ?? 'No lead set'}
              </span>
              {canChange && engagementId && s.engagementServiceId && (
                <StreamLeadEditor
                  engagementId={engagementId}
                  lineId={s.engagementServiceId}
                  streamLabel={STREAM_LABEL[s.stream as Stream] ?? s.stream}
                  currentLeadId={s.leadEmployeeId}
                  currentLeadName={s.leadName}
                />
              )}
            </li>
          ))}
        </ul>
      </CardBody>
    </Card>
  );
}

/** Services tab — which streams are in scope for each year (read-only here). */
export function ScopeByYearCard({ tabs }: { tabs: EngagementTabs }): JSX.Element | null {
  if (tabs.financialYears.length === 0) return null;
  return (
    <Card className="mb-4">
      <CardHeader>
        <CardTitle>Scope by year</CardTitle>
      </CardHeader>
      <CardBody className="overflow-x-auto p-0">
        <TableScroll className="md:overflow-visible">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-line bg-surface-raised/70 text-left text-[11px] uppercase tracking-wide text-ink-faint">
                <th className="px-4 py-2 font-semibold">Year</th>
                {tabs.streams.map((s) => (
                  <th key={s.stream} className="px-4 py-2 font-semibold">
                    {STREAM_LABEL[s.stream as Stream] ?? s.stream}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {tabs.financialYears.map((fy) => (
                <tr key={fy} className="border-b border-line last:border-0">
                  <td className="px-4 py-2 font-medium">FY {fy}</td>
                  {tabs.streams.map((s) => (
                    <td key={s.stream} className="px-4 py-2">
                      {s.financialYears.includes(fy) ? (
                        <span className="text-success-700">✓ in scope</span>
                      ) : (
                        <span className="text-ink-faint">—</span>
                      )}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroll>
      </CardBody>
    </Card>
  );
}
