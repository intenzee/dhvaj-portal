'use client';

import { Suspense, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import type { ColumnDef } from '@tanstack/react-table';
import { WORK_SECTION_LABEL, type Paginated } from '@hsdg/contracts';
import { apiFetch } from '@/lib/api';
import { useWorkHref } from '@/lib/work-href';
import { formatDate } from '@/lib/format';
import type { MyTask } from '@/lib/types';
import { PageHeader, Spinner } from '@/components/ui';
import { PriorityBadge } from '@/components/status-badge';
import { DataTable } from '@/components/data-table';
import { TaskStatusControl } from '@/components/actions/task-status-control';
import { SectionChips, useUrlSections, withSections } from '@/components/section-filter';
import { cn } from '@/lib/cn';
import { FoldedRoute } from '@/components/work/folded-route';

const columns: ColumnDef<MyTask, unknown>[] = [
  { header: 'Task', accessorKey: 'title' },
  {
    header: 'Engagement',
    cell: ({ row }) => (
      <span className="text-ink-muted">
        {row.original.engagementCode} · {row.original.entityName}
        {row.original.stream && (
          <span className="ml-2 rounded bg-surface-sunken px-1.5 py-0.5 text-[11px] font-medium text-ink-faint">
            {(WORK_SECTION_LABEL as Record<string, string>)[row.original.stream] ??
              row.original.stream}
          </span>
        )}
      </span>
    ),
  },
  { header: 'Priority', cell: ({ row }) => <PriorityBadge priority={row.original.priority} /> },
  {
    header: 'Due',
    cell: ({ row }) =>
      row.original.dueDate ? (
        <span className={row.original.isOverdue ? 'font-medium text-danger-600' : 'text-ink-muted'}>
          {formatDate(row.original.dueDate)}
        </span>
      ) : (
        <span className="text-ink-faint">—</span>
      ),
  },
  { header: 'Status', cell: ({ row }) => <TaskStatusControl task={row.original} /> },
];

export default function TasksPage(): JSX.Element {
  return (
    <FoldedRoute from="/tasks">
      <Suspense fallback={<Spinner />}>
        <TasksInner />
      </Suspense>
    </FoldedRoute>
  );
}

type TaskView = 'open' | 'overdue' | 'all';

function TasksInner(): JSX.Element {
  const workHref = useWorkHref();
  const params = useSearchParams();
  // Home's "My overdue tasks" tile opens ?filter=overdue (change list item 7).
  const [view, setView] = useState<TaskView>(
    params.get('filter') === 'overdue' ? 'overdue' : 'open',
  );
  const [sections, setSections] = useUrlSections();
  const overdueOnly = view === 'overdue';

  const q = useQuery({
    queryKey: ['tasks', 'mine', sections, overdueOnly],
    queryFn: () =>
      apiFetch<Paginated<MyTask>>(
        withSections(`/work/tasks?limit=100${overdueOnly ? '&overdueOnly=true' : ''}`, sections),
      ),
  });

  const rows = (q.data?.items ?? []).filter((t) =>
    view === 'all' ? true : t.status !== 'done' && t.status !== 'cancelled',
  );

  return (
    <div>
      <PageHeader title="Tasks" subtitle="Tasks assigned to you across every engagement." />

      <div className="mb-4 flex flex-wrap items-center gap-x-6 gap-y-3">
        <div className="flex gap-2">
          {(
            [
              ['open', 'Open'],
              ['overdue', 'Overdue'],
              ['all', 'All'],
            ] as const
          ).map(([val, label]) => (
            <button
              key={label}
              onClick={() => setView(val)}
              className={cn(
                'rounded-full border px-3 py-1 text-xs font-medium transition',
                view === val
                  ? 'border-primary-600 bg-primary-600 text-white'
                  : 'border-line-strong bg-surface text-ink-muted hover:bg-surface-raised',
              )}
            >
              {label}
            </button>
          ))}
        </div>
        <SectionChips value={sections} onChange={setSections} />
      </div>

      {q.isLoading && <Spinner />}
      {q.data && (
        <DataTable
          columns={columns}
          data={rows}
          empty="No tasks match this view."
          rowHref={workHref}
        />
      )}
    </div>
  );
}
