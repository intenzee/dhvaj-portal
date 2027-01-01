'use client';

import { Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import type { AttendanceRegister } from '@hsdg/contracts';
import { apiFetch } from '@/lib/api';
import { LeaveApprovalsPanel, TeamMonth } from '@/components/attendance/team-screen';
import { TeamTimesheetCalendar } from '@/components/timesheet/team-calendar';
import { ScrollTabs } from '@/components/phone';
import { Button, PageHeader, Spinner } from '@/components/ui';

const loadTeam = (month: string) => apiFetch<AttendanceRegister>(`/attendance/team/${month}`);

function Team(): JSX.Element {
  const params = useSearchParams();
  const router = useRouter();
  const asked = params.get('tab');
  const tab = asked === 'leave' || asked === 'timesheet' ? asked : 'month';
  return (
    <>
      <PageHeader
        title="Team timesheets"
        subtitle="Everyone who reports to you, at any level: their timesheets, days, hours and leave."
        back={{ href: '/attendance', label: 'My timesheet' }}
      />
      <ScrollTabs className="mb-5">
        <div className="flex gap-1" role="tablist" aria-label="Team timesheets">
          {(
            [
              ['timesheet', 'Timesheet filing'],
              ['month', 'Month'],
              ['leave', 'Leave to approve'],
            ] as const
          ).map(([id, label]) => (
            <Button
              key={id}
              size="sm"
              role="tab"
              aria-selected={tab === id}
              variant={tab === id ? 'primary' : 'secondary'}
              onClick={() => router.replace(`/attendance/team?tab=${id}`, { scroll: false })}
            >
              {label}
            </Button>
          ))}
        </div>
      </ScrollTabs>
      {tab === 'timesheet' ? (
        <TeamTimesheetCalendar />
      ) : tab === 'month' ? (
        <TeamMonth
          scope="team"
          load={loadTeam}
          empty="Nobody reports to you yet (People → reporting line)."
        />
      ) : (
        <LeaveApprovalsPanel />
      )}
    </>
  );
}

export default function TeamAttendancePage(): JSX.Element {
  return (
    <Suspense fallback={<Spinner />}>
      <Team />
    </Suspense>
  );
}
