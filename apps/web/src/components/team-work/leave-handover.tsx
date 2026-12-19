'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { LEAVE_TYPE_LABEL, leaveDays, type LeaveHandover, type LeaveType } from '@hsdg/contracts';
import { apiFetch } from '@/lib/api';
import { formatDate } from '@/lib/format';
import { Badge, Card } from '@/components/ui';
import { MoveWorkForm, useMoveWorkOptions } from '@/components/people/move-work';

export const LEAVE_HANDOVERS_KEY = ['automations', 'leave-handovers'] as const;

function HandoverMove({ h }: { h: LeaveHandover }): JSX.Element | null {
  const qc = useQueryClient();
  const options = useMoveWorkOptions(h.employeeId, h.items.length > 0);
  if (!options.data?.canMove) return null;
  return (
    <div className="max-w-md pt-2">
      <MoveWorkForm
        fromId={h.employeeId}
        openTasks={h.items.length}
        takers={options.data.takers}
        taskIds={h.items.map((i) => i.taskId)}
        onMoved={() => {
          void qc.invalidateQueries({ queryKey: LEAVE_HANDOVERS_KEY });
          void qc.invalidateQueries({ queryKey: ['people'] });
        }}
      />
    </div>
  );
}

/**
 * AU-08 — Leave handover: approved leave (a day or more) of the people whose
 * work you look after, starting within 30 days, with the tasks and filings
 * that fall due while they are away and a way to move just those. Hidden when
 * there is nothing to hand over.
 */
export function LeaveHandovers(): JSX.Element | null {
  const q = useQuery({
    queryKey: LEAVE_HANDOVERS_KEY,
    queryFn: () => apiFetch<LeaveHandover[]>('/automations/leave-handovers'),
    staleTime: 60_000,
  });
  const open = Array.isArray(q.data) ? q.data.filter((h) => h.items.length > 0) : [];
  if (open.length === 0) return null;
  return (
    <Card className="mb-4">
      <h2 className="border-b border-line px-4 py-3 text-[15px] font-semibold text-ink">
        Leave handover
      </h2>
      <ul className="divide-y divide-line">
        {open.map((h) => (
          <li
            key={h.leaveId}
            className="space-y-2 px-4 py-3"
            aria-label={`Leave of ${h.employeeName}`}
          >
            <p className="text-sm">
              <span className="font-medium text-ink">{h.employeeName}</span>{' '}
              <span className="text-ink-muted">
                · {LEAVE_TYPE_LABEL[h.leaveType as LeaveType] ?? h.leaveType} ·{' '}
                {leaveDays(h.fromDay, h.toDay)} · {h.items.length} item
                {h.items.length === 1 ? '' : 's'} due while away
              </span>
            </p>
            <ul className="space-y-1 text-sm">
              {h.items.map((i) => (
                <li key={i.taskId} className="flex flex-wrap items-center gap-2">
                  <Badge tone={i.kind === 'filing' ? 'info' : 'neutral'}>
                    {i.kind === 'filing' ? 'Filing' : 'Task'}
                  </Badge>
                  <Link
                    href={`/engagements/${i.engagementId}`}
                    className="text-primary-600 hover:underline"
                  >
                    {i.title}
                  </Link>
                  <span className="text-ink-muted">
                    {i.client} · due {formatDate(i.dueOn)}
                    {i.role === 'reviewer' ? ' · they review it' : ''}
                  </span>
                </li>
              ))}
            </ul>
            <HandoverMove h={h} />
          </li>
        ))}
      </ul>
    </Card>
  );
}
