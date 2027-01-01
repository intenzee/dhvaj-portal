'use client';

import { Suspense, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import type { ColumnDef } from '@tanstack/react-table';
import {
  FEATURE_FLAG,
  PERMISSION,
  escalationAction,
  isStreamSection,
  parseWorkSections,
  type EscalationLevel,
  type Paginated,
} from '@hsdg/contracts';
import { Settings2 } from 'lucide-react';
import { apiFetch } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { can } from '@/lib/principal';
import { formatDate, deadlineLabel, withFirmPrefix } from '@/lib/format';
import type { ComplianceRow, ComplianceEventRow } from '@/lib/types';
import { PageHeader, Spinner, Card, Badge, Button } from '@/components/ui';
import { StatusBadge } from '@/components/status-badge';
import { DataTable } from '@/components/data-table';
import { drawerItemsFrom, FilingDrawer, useDrawerOpener } from '@/components/filing/filing-drawer';
import { RollHorizonButton } from '@/components/compliance/roll-horizon-button';
import { EscalationLegend } from '@/components/compliance/escalation-legend';
import { cn } from '@/lib/cn';
import { useFeatureFlags } from '@/lib/feature-flags';
import { useWorkHref } from '@/lib/work-href';
import { FirmCalendar } from '@/components/compliance/firm-calendar';

type Filter = 'all' | 'overdue' | 'due-soon';
/** Which slice of the calendar is shown: the obligation rows, or the §16 event fan-out. */
type View = 'obligations' | 'events';
/** §22 event-model view — by clock (statutory / internal-SLA) or milestone layers. */
type EventKind = 'all' | 'statutory' | 'internal_sla' | 'layer';

/** Humanise a frozen due-date category code (§2), e.g. STATUTORY_FIXED → "Statutory fixed". */
function humanise(code: string | null): string {
  if (!code) return '';
  const spaced = withFirmPrefix(code).replace(/_/g, ' ').toLowerCase();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/** An escalation band → badge, sourced from the shared §24 descriptor (tone + label). */
function EscalationBadge({ level }: { level: string }): JSX.Element | null {
  const d = escalationAction(level as EscalationLevel);
  if (d.level === 'none') return null;
  return <Badge tone={d.tone}>{d.label}</Badge>;
}

const KIND_LABEL: Record<Exclude<EventKind, 'all'>, string> = {
  statutory: 'Statutory',
  internal_sla: 'Internal SLA',
  layer: 'Milestone',
};

const columns: ColumnDef<ComplianceRow, unknown>[] = [
  {
    header: 'Engagement',
    cell: ({ row }) => (
      <span>
        <span className="font-medium text-primary-700">{row.original.engagementCode}</span>
        <span className="ml-1 text-ink-faint">· {row.original.entityName}</span>
      </span>
    ),
  },
  { header: 'Obligation', accessorKey: 'complianceRuleName', meta: { phone: 'title' } },
  {
    header: 'Category',
    cell: ({ row }) =>
      row.original.dueDateCategory ? (
        <Badge tone="neutral">{humanise(row.original.dueDateCategory)}</Badge>
      ) : null,
  },
  {
    header: 'Statutory deadline',
    cell: ({ row }) => (
      <span className={row.original.isStatutoryOverdue ? 'font-medium text-rose-600' : ''}>
        {formatDate(row.original.effectiveStatutoryDeadline)}
        <span className="ml-1 text-xs text-ink-faint">
          ({deadlineLabel(row.original.effectiveStatutoryDeadline)})
        </span>
        {row.original.isExtended && (
          <span
            className="ml-1 text-xs font-medium text-sky-700"
            title={
              row.original.revisedStatutoryDeadline
                ? `Government extension applied — revised from ${formatDate(row.original.statutoryDeadline)}`
                : 'Government extension applied'
            }
          >
            · Extended
          </span>
        )}
      </span>
    ),
  },
  {
    header: 'Internal SLA',
    cell: ({ row }) => (
      <span className={row.original.isInternallyOverdue ? 'font-medium text-amber-700' : ''}>
        {formatDate(row.original.effectiveInternalSlaDate)}
      </span>
    ),
  },
  {
    header: 'Escalation',
    cell: ({ row }) => <EscalationBadge level={row.original.escalation} />,
  },
  {
    header: 'Flags',
    cell: ({ row }) => (
      <div className="flex gap-1">
        {row.original.isInternallyOverdue && <Badge tone="warn">SLA overdue</Badge>}
      </div>
    ),
  },
  { header: 'Status', cell: ({ row }) => <StatusBadge status={row.original.status} /> },
];

/** The §16 event fan-out columns — each obligation's statutory/SLA/milestone rows. */
const eventColumns: ColumnDef<ComplianceEventRow, unknown>[] = [
  {
    header: 'Due',
    cell: ({ row }) => (
      <span className={row.original.isOverdue ? 'font-medium text-rose-600' : ''}>
        {formatDate(row.original.dueDate)}
        <span className="ml-1 text-xs text-ink-faint">({deadlineLabel(row.original.dueDate)})</span>
      </span>
    ),
  },
  {
    header: 'Kind',
    cell: ({ row }) => (
      <Badge tone={row.original.kind === 'statutory' ? 'info' : 'neutral'}>
        {KIND_LABEL[row.original.kind]}
        {row.original.isExtended && <span className="ml-1 text-sky-700">· Ext</span>}
      </Badge>
    ),
  },
  {
    header: 'Engagement',
    cell: ({ row }) => (
      <span>
        <span className="font-medium text-primary-700">{row.original.engagementCode}</span>
        <span className="ml-1 text-ink-faint">· {row.original.entityName}</span>
      </span>
    ),
  },
  {
    header: 'Event',
    cell: ({ row }) => (
      <span>
        {row.original.label}
        <span className="ml-1 text-xs text-ink-faint">· {row.original.serviceCode}</span>
      </span>
    ),
  },
  {
    header: 'Owner',
    cell: ({ row }) => row.original.ownerName ?? <span className="text-ink-faint">—</span>,
  },
  {
    header: 'Escalation',
    cell: ({ row }) => <EscalationBadge level={row.original.escalation} />,
  },
  { header: 'Status', cell: ({ row }) => <StatusBadge status={row.original.status} /> },
];

/** Local calendar date, yyyy-mm-dd, `days` from today. */
function isoDay(days = 0): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${mm}-${dd}`;
}

/**
 * The obligations query, filtered on the server the way Home counts them
 * (overdue: open and past the statutory date; due soon: open, due today to
 * seven days out), so the list is not cut short by the first page.
 */
function obligationsUrl(filter: Filter, mine: boolean): string {
  const q = new URLSearchParams({ status: 'open', limit: '100' });
  if (filter === 'overdue') q.set('overdueOnly', 'true');
  if (filter === 'due-soon') {
    q.set('dueFrom', isoDay());
    q.set('dueTo', isoDay(7));
  }
  if (mine) q.set('mine', 'true');
  return `/compliance?${q.toString()}`;
}

function inNextDays(iso: string, days: number): boolean {
  const d = new Date(iso).getTime();
  const now = Date.now();
  return d >= now - 86_400_000 && d <= now + days * 86_400_000;
}

function Segmented<T extends string>({
  options,
  value,
  onChange,
}: {
  options: readonly (readonly [T, string])[];
  value: T;
  onChange: (v: T) => void;
}): JSX.Element {
  return (
    <div className="flex flex-wrap gap-2">
      {options.map(([key, label]) => (
        <button
          key={key}
          onClick={() => onChange(key)}
          className={cn(
            'rounded-full border px-3 py-1 text-xs font-medium transition',
            value === key
              ? 'border-primary-600 bg-primary-600 text-white'
              : 'border-line-strong bg-surface text-ink-muted hover:bg-surface-raised',
          )}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

function ComplianceInner(): JSX.Element {
  const params = useSearchParams();
  const workHref = useWorkHref();
  // WF-202: a filing opens in the drawer over the calendar (ff_today_view).
  const openInDrawer = useDrawerOpener();
  const { principal } = useAuth();
  const initial: Filter =
    params.get('filter') === 'overdue'
      ? 'overdue'
      : params.get('filter') === 'due-soon'
        ? 'due-soon'
        : 'all';
  const [view, setView] = useState<View>('obligations');
  const [filter, setFilter] = useState<Filter>(initial);
  const [kind, setKind] = useState<EventKind>('all');
  // Change list item 7: a Home tile carries ?scope=mine (the caller's own
  // engagements) or ?scope=firm, so the list holds exactly the tile's number.
  const [mine, setMine] = useState(params.get('scope') === 'mine');

  const obligations = useQuery({
    queryKey: ['compliance', 'calendar', filter, mine],
    queryFn: () => apiFetch<Paginated<ComplianceRow>>(obligationsUrl(filter, mine)),
    enabled: view === 'obligations',
  });

  const events = useQuery({
    queryKey: ['compliance', 'events', kind],
    queryFn: () =>
      apiFetch<Paginated<ComplianceEventRow>>(
        `/compliance/events?openOnly=true&limit=100${kind === 'all' ? '' : `&kind=${kind}`}`,
      ),
    enabled: view === 'events',
  });

  const rows = (obligations.data?.items ?? []).filter((r) => {
    if (filter === 'overdue') return r.isStatutoryOverdue;
    if (filter === 'due-soon')
      return !r.isStatutoryOverdue && inNextDays(r.effectiveStatutoryDeadline, 7);
    return true;
  });
  const total = obligations.data?.total ?? 0;
  const drawerItems =
    view === 'obligations'
      ? drawerItemsFrom(rows, (r) => `${r.complianceRuleName} · ${r.entityName}`, workHref)
      : drawerItemsFrom(
          events.data?.items ?? [],
          (r) => `${r.complianceRuleName} · ${r.entityName}`,
          workHref,
        );

  return (
    <div>
      <PageHeader
        title="Compliance Calendar"
        subtitle="Returns and filings due for your clients. Each has two dates: the statutory due date (the law’s deadline) and our internal target date."
        actions={
          <div className="flex flex-wrap gap-2">
            {can(principal, PERMISSION.engagementManage) && <RollHorizonButton />}
            {can(principal, PERMISSION.complianceManage) && (
              <Link href="/compliance/rules">
                <Button variant="secondary">
                  <Settings2 className="h-4 w-4" /> Configure rules
                </Button>
              </Link>
            )}
          </div>
        }
      />

      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <Segmented
          options={
            [
              ['obligations', 'Obligations'],
              ['events', 'Deadline events'],
            ] as const
          }
          value={view}
          onChange={setView}
        />
        {view === 'obligations' ? (
          <div className="flex flex-wrap items-center gap-3">
            <Segmented
              options={
                [
                  ['all', 'All I can see'],
                  ['mine', 'My engagements'],
                ] as const
              }
              value={mine ? 'mine' : 'all'}
              onChange={(v) => setMine(v === 'mine')}
            />
            <Segmented
              options={
                [
                  ['all', 'All open'],
                  ['overdue', 'Statutory overdue'],
                  ['due-soon', 'Due soon (7d)'],
                ] as const
              }
              value={filter}
              onChange={setFilter}
            />
          </div>
        ) : (
          <Segmented
            options={
              [
                ['all', 'All clocks'],
                ['statutory', 'Statutory'],
                ['internal_sla', 'Internal SLA'],
                ['layer', 'Milestones'],
              ] as const
            }
            value={kind}
            onChange={setKind}
          />
        )}
      </div>

      <div className="mb-4">
        <EscalationLegend />
      </div>

      <Card className="p-0">
        {view === 'obligations' ? (
          <>
            {obligations.isLoading && (
              <div className="p-4">
                <Spinner />
              </div>
            )}
            {obligations.data && total > rows.length && (
              <p className="border-b border-line px-4 py-2 text-xs text-ink-muted">
                Showing the first {rows.length} of {total}, earliest due first.
              </p>
            )}
            {obligations.data && (
              <DataTable
                columns={columns}
                data={rows}
                empty="No obligations match this filter."
                rowHref={workHref}
                onRowOpen={openInDrawer}
              />
            )}
          </>
        ) : (
          <>
            {events.isLoading && (
              <div className="p-4">
                <Spinner />
              </div>
            )}
            {events.data && (
              <DataTable
                columns={eventColumns}
                data={events.data.items}
                empty="No deadline events match this view."
                rowHref={workHref}
                onRowOpen={openInDrawer}
              />
            )}
          </>
        )}
      </Card>
      <FilingDrawer items={drawerItems} listKey={['compliance']} />
    </div>
  );
}

/** True when the URL is a Home tile's list (?filter=overdue / due-soon). */
function useTileList(): boolean {
  const params = useSearchParams();
  const f = params.get('filter');
  return f === 'overdue' || f === 'due-soon';
}

/** `?stream=gst&month=2026-10` (the home calendar's link) seeds the firm calendar. */
function FirmCalendarFromUrl(): JSX.Element {
  const params = useSearchParams();
  const month = params.get('month');
  return (
    <FirmCalendar
      initialStreams={parseWorkSections(params.get('stream')).filter(isStreamSection)}
      initialMonth={month && /^\d{4}-(0[1-9]|1[0-2])$/.test(month) ? month : null}
    />
  );
}

export default function CompliancePage(): JSX.Element {
  return (
    <Suspense fallback={<Spinner />}>
      <CompliancePicker />
    </Suspense>
  );
}

function CompliancePicker(): JSX.Element {
  const { isOn, isLoading } = useFeatureFlags();
  const tileList = useTileList();
  if (isLoading) return <Spinner />;
  // Calendar v2 (spec Change 4) replaces the obligation list with the firm calendar —
  // except when a Home tile asks for its overdue / due-soon list (change list item 7).
  if (isOn(FEATURE_FLAG.calendarV2) && !tileList) {
    return (
      <Suspense fallback={<Spinner />}>
        <FirmCalendarFromUrl />
      </Suspense>
    );
  }
  return (
    <Suspense fallback={<Spinner />}>
      <ComplianceInner />
    </Suspense>
  );
}
