'use client';

import { Suspense, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { BarChart3, CheckSquare, Users } from 'lucide-react';
import { ROLE, type AttendanceMonth } from '@hsdg/contracts';
import { apiFetch, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { hasRole } from '@/lib/principal';
import { loggableDays, thisMonth } from '@/lib/attendance';
import { TimesheetTab } from '@/components/timesheet/day-sheet';
import { MyTasksTab } from '@/components/timesheet/my-tasks';
import { ScorecardView } from '@/components/timesheet/scorecard';
import { LeaveTab } from '@/components/attendance/leave-tab';
import {
  MonthCalendar,
  MonthPicker,
  StatusKey,
  SummaryChips,
} from '@/components/attendance/month-view';
import { ScrollTabs } from '@/components/phone';
import { Button, Card, EmptyState, PageHeader, Spinner } from '@/components/ui';

const TABS = [
  { id: 'timesheet', label: 'Timesheet' },
  { id: 'tasks', label: 'My tasks' },
  { id: 'month', label: 'Month' },
  { id: 'leave', label: 'Leave' },
  { id: 'scorecard', label: 'My scorecard' },
] as const;
type Tab = (typeof TABS)[number]['id'];

function MonthTab({ onDay }: { onDay: (day: string) => void }): JSX.Element {
  const [month, setMonth] = useState(thisMonth());
  const q = useQuery({
    queryKey: ['attendance', 'month', month],
    queryFn: () => apiFetch<AttendanceMonth>(`/attendance/month/${month}`),
  });
  const open = loggableDays();
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <MonthPicker month={month} onChange={setMonth} />
        <StatusKey />
      </div>
      {q.isLoading && <Spinner label="Loading the month…" />}
      {q.isError && (
        <EmptyState>
          {q.error instanceof ApiError ? q.error.message : 'Could not load the month.'}
        </EmptyState>
      )}
      {q.data && (
        <>
          <SummaryChips s={q.data.person.summary} />
          <Card className="p-4">
            <MonthCalendar
              days={q.data.person.days}
              onPick={onDay}
              canPick={(d) => d <= (open[0] ?? d)}
            />
            <p className="mt-3 text-xs text-ink-muted">
              {q.data.settings.presentMinutes / 60} hours make a day present,{' '}
              {q.data.settings.halfDayMinutes / 60} a half day. Click a day to open its timesheet.
            </p>
          </Card>
        </>
      )}
    </div>
  );
}

function Attendance(): JSX.Element {
  const params = useSearchParams();
  const router = useRouter();
  const { principal } = useAuth();
  // "day" was the old My day tab: it is the timesheet now.
  const asked = params.get('tab') === 'day' ? 'timesheet' : params.get('tab');
  const tab = (TABS.find((t) => t.id === asked)?.id ?? 'timesheet') as Tab;
  const day = params.get('day') ?? undefined;
  const go = (t: Tab, d?: string) =>
    router.replace(`/attendance?tab=${t}${d ? `&day=${d}` : ''}`, { scroll: false });
  const leads = hasRole(
    principal,
    ROLE.managingPartner,
    ROLE.admin,
    ROLE.partner,
    ROLE.manager,
    ROLE.senior,
  );
  const reports = hasRole(
    principal,
    ROLE.managingPartner,
    ROLE.admin,
    ROLE.partner,
    ROLE.manager,
    ROLE.hr,
  );

  if (principal && !principal.employeeId) {
    return (
      <>
        <PageHeader title="My timesheet" />
        <EmptyState>
          Timesheets are kept for people on the firm’s staff list; this sign-in is not linked to
          one.
        </EmptyState>
      </>
    );
  }
  return (
    <>
      <PageHeader
        title="My timesheet"
        subtitle="Your timesheet: each day’s work against engagement and one-time tasks, in quarter hours, submitted for approval. The week locks after it closes."
        actions={
          <div className="flex flex-wrap gap-2">
            {(leads || reports) && (
              <Link href="/attendance/approvals">
                <Button variant="secondary" size="sm">
                  <CheckSquare className="h-4 w-4" /> Approvals
                </Button>
              </Link>
            )}
            {leads && (
              <Link href="/attendance/team">
                <Button variant="secondary" size="sm">
                  <Users className="h-4 w-4" /> Team
                </Button>
              </Link>
            )}
            {reports && (
              <Link href="/attendance/reports">
                <Button variant="secondary" size="sm">
                  <BarChart3 className="h-4 w-4" /> Reports
                </Button>
              </Link>
            )}
          </div>
        }
      />
      <ScrollTabs className="mb-5">
        <div className="flex gap-1" role="tablist" aria-label="Timesheet">
          {TABS.map((t) => (
            <Button
              key={t.id}
              size="sm"
              role="tab"
              aria-selected={tab === t.id}
              variant={tab === t.id ? 'primary' : 'secondary'}
              onClick={() => go(t.id)}
            >
              {t.label}
            </Button>
          ))}
        </div>
      </ScrollTabs>
      {tab === 'timesheet' && <TimesheetTab key={day ?? 'today'} initialDay={day} />}
      {tab === 'tasks' && <MyTasksTab onDay={(d) => go('timesheet', d)} />}
      {tab === 'month' && <MonthTab onDay={(d) => go('timesheet', d)} />}
      {tab === 'leave' && <LeaveTab />}
      {tab === 'scorecard' && <ScorecardView />}
    </>
  );
}

export default function AttendancePage(): JSX.Element {
  return (
    <Suspense fallback={<Spinner />}>
      <Attendance />
    </Suspense>
  );
}
