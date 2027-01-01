'use client';

import { Suspense, useMemo, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, CornerUpLeft } from 'lucide-react';
import {
  BILLING_CLASS_LABEL,
  TS_LINE_STATUS_LABEL,
  WORK_LOCATION_LABEL,
  hoursText,
  type ApprovalInbox,
  type ApprovalLine,
  type LineDecision,
  type ReopenRequest,
  type ReviewLinesResult,
} from '@hsdg/contracts';
import { apiFetch, ApiError } from '@/lib/api';
import { cn } from '@/lib/cn';
import { useToast } from '@/lib/toast';
import { dayLabel } from '@/lib/attendance';
import { LINE_TONE, lineTitle } from '@/lib/timesheet';
import { ExpandToggle } from '@/components/inline-panel';
import { Field, Input } from '@/components/form';
import { ScrollTabs } from '@/components/phone';
import { Badge, Button, Card, EmptyState, PageHeader, Spinner } from '@/components/ui';

const INBOX = ['timesheet', 'approvals'] as const;

function useReview(onDone?: () => void) {
  const qc = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: (decisions: LineDecision[]) =>
      apiFetch<ReviewLinesResult>('/timesheet/approvals/review', {
        method: 'POST',
        body: { decisions },
      }),
    onSuccess: (r) => {
      const parts = [
        r.approved ? `${r.approved} approved` : '',
        r.returned ? `${r.returned} returned` : '',
        r.skipped.length ? `${r.skipped.length} skipped — ${r.skipped[0]!.reason}` : '',
      ].filter(Boolean);
      toast(parts.join(' · ') || 'Nothing changed.', r.skipped.length ? 'error' : 'success');
      void qc.invalidateQueries({ queryKey: INBOX });
      onDone?.();
    },
    onError: (err) =>
      toast(err instanceof ApiError ? err.message : 'Could not save the review.', 'error'),
  });
}

/** A line to review; + opens return / write-off under it. */
function ReviewRow({
  line,
  picked,
  onPick,
}: {
  line: ApprovalLine;
  picked: boolean;
  onPick: (on: boolean) => void;
}): JSX.Element {
  const [open, setOpen] = useState(false);
  const [comment, setComment] = useState('');
  const [writeOff, setWriteOff] = useState('');
  const review = useReview(() => setOpen(false));
  return (
    <li className={cn('px-4 py-3', line.convertOrWriteOff && 'bg-warning-50/40')}>
      <div className="flex items-start gap-3">
        <input
          type="checkbox"
          className="mt-1 h-4 w-4"
          aria-label={`Pick ${lineTitle(line)}`}
          checked={picked}
          disabled={line.convertOrWriteOff || !line.canReview}
          onChange={(e) => onPick(e.target.checked)}
        />
        {line.canReview ? (
          <button
            type="button"
            className="tap group mt-0.5"
            aria-label={open ? 'Collapse' : 'Return or write off'}
            aria-expanded={open}
            onClick={() => setOpen((o) => !o)}
          >
            <ExpandToggle open={open} />
          </button>
        ) : (
          <span className="mt-0.5 w-5" aria-hidden />
        )}
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium text-ink max-md:whitespace-normal">
            {lineTitle(line)}
          </p>
          <p className="truncate text-xs text-ink-muted max-md:whitespace-normal">
            {line.activityName} · {WORK_LOCATION_LABEL[line.location]} ·{' '}
            {BILLING_CLASS_LABEL[line.billingClass]}
            {line.unplanned && ' · not on the team'}
            {line.ageDays > 0 && ` · waiting ${line.ageDays} day${line.ageDays === 1 ? '' : 's'}`}
          </p>
          {line.note && <p className="mt-0.5 text-xs text-ink">{line.note}</p>}
          {line.convertOrWriteOff && (
            <p className="mt-1 text-xs text-warning-700">
              Client ad hoc, billable: put it on an engagement (ask them to convert it) or write it
              off.
            </p>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {!line.canReview && <Badge tone="neutral">View only</Badge>}
          <span className="text-sm font-semibold text-ink">{hoursText(line.minutes)}</span>
        </div>
      </div>
      {open && line.canReview && (
        <div className="ml-14 mt-3 grid gap-3 max-md:ml-0 rounded-lg border border-line bg-surface-sunken/40 p-3 md:grid-cols-2">
          <div className="space-y-2">
            <Field label="Return it — what to fix" hint="They see this on the line.">
              <Input
                value={comment}
                onChange={(e) => setComment(e.target.value)}
                maxLength={1000}
              />
            </Field>
            <Button
              size="sm"
              variant="secondary"
              disabled={comment.trim().length < 3 || review.isPending}
              onClick={() =>
                review.mutate([{ lineId: line.id, action: 'return', comment: comment.trim() }])
              }
            >
              <CornerUpLeft className="h-3.5 w-3.5" /> Return
            </Button>
          </div>
          <div className="space-y-2">
            <Field
              label="Approve, written off — why"
              hint="The hours count; the client is not charged."
            >
              <Input
                value={writeOff}
                onChange={(e) => setWriteOff(e.target.value)}
                maxLength={500}
              />
            </Field>
            <Button
              size="sm"
              variant="secondary"
              disabled={writeOff.trim().length < 5 || review.isPending}
              onClick={() =>
                review.mutate([
                  { lineId: line.id, action: 'approve', writeOffReason: writeOff.trim() },
                ])
              }
            >
              Approve, written off
            </Button>
          </div>
        </div>
      )}
    </li>
  );
}

function ReopenRow({ r, canDecide }: { r: ReopenRequest; canDecide: boolean }): JSX.Element {
  const qc = useQueryClient();
  const toast = useToast();
  const [note, setNote] = useState('');
  const decide = useMutation({
    mutationFn: (approve: boolean) =>
      apiFetch<ReopenRequest>(`/timesheet/reopen-requests/${r.id}/decide`, {
        method: 'POST',
        body: { approve, ...(note.trim() ? { note: note.trim() } : {}) },
      }),
    onSuccess: (x) => {
      toast(x.status === 'approved' ? 'Reopened.' : 'Turned down.', 'success');
      void qc.invalidateQueries({ queryKey: INBOX });
    },
    onError: (err) => toast(err instanceof ApiError ? err.message : 'Could not decide.', 'error'),
  });
  return (
    <li className="space-y-2 px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-ink">
          <span className="font-medium">{r.employeeName}</span> · {dayLabel(r.day, true)}
        </p>
        {r.status !== 'pending' && (
          <Badge tone={r.status === 'approved' ? 'success' : 'neutral'}>
            {r.status === 'approved'
              ? 'Reopened'
              : r.status === 'rejected'
                ? 'Turned down'
                : 'Withdrawn'}
            {r.decidedByName ? ` · ${r.decidedByName}` : ''}
          </Badge>
        )}
      </div>
      <p className="text-xs text-ink-muted">“{r.reason}”</p>
      {r.status === 'pending' && !canDecide && (
        <p className="text-xs text-ink-muted">Waiting for a partner to decide.</p>
      )}
      {r.status === 'pending' && canDecide && (
        <div className="flex flex-wrap items-end gap-2">
          <Field label="Note" hint="Needed to turn it down." className="min-w-[14rem] flex-1">
            <Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
          </Field>
          <Button size="sm" disabled={decide.isPending} onClick={() => decide.mutate(true)}>
            Reopen the day
          </Button>
          <Button
            size="sm"
            variant="secondary"
            disabled={decide.isPending || note.trim().length < 3}
            onClick={() => decide.mutate(false)}
          >
            Turn down
          </Button>
        </div>
      )}
    </li>
  );
}

function Approvals(): JSX.Element {
  const params = useSearchParams();
  const router = useRouter();
  const tab =
    params.get('tab') === 'reopen' ? 'reopen' : params.get('tab') === 'recent' ? 'recent' : 'lines';
  const [scope, setScope] = useState<'mine' | 'all'>('mine');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const q = useQuery({
    queryKey: [...INBOX, scope],
    queryFn: () => apiFetch<ApprovalInbox>(`/timesheet/approvals?scope=${scope}`),
  });
  const review = useReview(() => setPicked(new Set()));
  const groups = useMemo(() => {
    const m = new Map<string, ApprovalLine[]>();
    for (const l of q.data?.lines ?? []) {
      const k = `${l.employeeId}:${l.day}`;
      m.set(k, [...(m.get(k) ?? []), l]);
    }
    return [...m.values()];
  }, [q.data]);
  const pending = q.data?.reopenRequests.filter((r) => r.status === 'pending').length ?? 0;
  const go = (t: string) => router.replace(`/attendance/approvals?tab=${t}`, { scroll: false });
  const toggle = (ids: string[], on: boolean) =>
    setPicked((p) => {
      const n = new Set(p);
      for (const id of ids) on ? n.add(id) : n.delete(id);
      return n;
    });

  return (
    <>
      <PageHeader
        title="Timesheet approvals"
        subtitle={
          q.data?.canSeeAll && !q.data.canDecideReopens
            ? 'Everyone’s submitted lines, read-only: approvers and partners decide them. Lines you approve yourself can be decided here.'
            : 'Lines your team submitted for the tasks you approve. Approve in bulk; return a line with what to fix.'
        }
        back={{ href: '/attendance', label: 'My timesheet' }}
        actions={
          q.data?.canSeeAll ? (
            <div className="flex gap-1" role="radiogroup" aria-label="Whose lines">
              {(['mine', 'all'] as const).map((s) => (
                <Button
                  key={s}
                  size="sm"
                  role="radio"
                  aria-checked={scope === s}
                  variant={scope === s ? 'primary' : 'secondary'}
                  onClick={() => setScope(s)}
                >
                  {s === 'mine' ? 'Mine to approve' : 'Everyone’s'}
                </Button>
              ))}
            </div>
          ) : undefined
        }
      />
      <ScrollTabs className="mb-5">
        <div className="flex gap-1" role="tablist" aria-label="Approvals">
          {(
            [
              ['lines', `To review${q.data ? ` (${q.data.lines.length})` : ''}`],
              ...(q.data?.canSeeAll
                ? [['reopen', `Reopen requests${pending ? ` (${pending})` : ''}`]]
                : []),
              ['recent', 'Recently reviewed'],
            ] as [string, string][]
          ).map(([id, label]) => (
            <Button
              key={id}
              size="sm"
              role="tab"
              aria-selected={tab === id}
              variant={tab === id ? 'primary' : 'secondary'}
              onClick={() => go(id)}
            >
              {label}
            </Button>
          ))}
        </div>
      </ScrollTabs>
      {q.isLoading && <Spinner label="Loading the inbox…" />}
      {q.isError && (
        <EmptyState>
          {q.error instanceof ApiError ? q.error.message : 'Could not load the inbox.'}
        </EmptyState>
      )}
      {q.data && tab === 'lines' && (
        <div className="space-y-4">
          {groups.length === 0 ? (
            <EmptyState>Nothing waiting for you. Submitted lines show here.</EmptyState>
          ) : (
            <>
              <div className="sticky top-0 z-10 flex flex-wrap max-md:top-14 items-center gap-2 rounded-lg border border-line bg-surface px-3 py-2">
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() =>
                    toggle(
                      q.data.lines
                        .filter((l) => l.canReview && !l.convertOrWriteOff)
                        .map((l) => l.id),
                      picked.size === 0,
                    )
                  }
                >
                  {picked.size === 0 ? 'Pick all' : 'Clear'}
                </Button>
                <Button
                  size="sm"
                  disabled={picked.size === 0 || review.isPending}
                  onClick={() =>
                    review.mutate([...picked].map((lineId) => ({ lineId, action: 'approve' })))
                  }
                >
                  <Check className="h-3.5 w-3.5" /> Approve {picked.size || ''}
                </Button>
                <span className="text-xs text-ink-muted max-md:hidden">
                  Approved engagement time becomes billable. Nobody reviews their own time.
                </span>
              </div>
              {groups.map((g) => {
                const first = g[0]!;
                const total = g.reduce((s, l) => s + l.minutes, 0);
                const ids = g.filter((l) => l.canReview && !l.convertOrWriteOff).map((l) => l.id);
                return (
                  <Card key={`${first.employeeId}:${first.day}`}>
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-2.5">
                      <label className="flex items-center gap-2 text-sm">
                        <input
                          type="checkbox"
                          className="h-4 w-4"
                          checked={ids.length > 0 && ids.every((id) => picked.has(id))}
                          disabled={ids.length === 0}
                          onChange={(e) => toggle(ids, e.target.checked)}
                          aria-label={`Pick all of ${first.employeeName}, ${first.day}`}
                        />
                        <span className="font-semibold text-ink">{first.employeeName}</span>
                        <span className="text-ink-muted">· {dayLabel(first.day, true)}</span>
                      </label>
                      <span className="text-sm text-ink-muted">{hoursText(total)} to review</span>
                    </div>
                    <ul className="divide-y divide-line">
                      {g.map((l) => (
                        <ReviewRow
                          key={l.id}
                          line={l}
                          picked={picked.has(l.id)}
                          onPick={(on) => toggle([l.id], on)}
                        />
                      ))}
                    </ul>
                  </Card>
                );
              })}
            </>
          )}
        </div>
      )}
      {q.data && tab === 'reopen' && (
        <Card>
          {q.data.reopenRequests.length === 0 ? (
            <div className="px-4 py-6 text-center text-sm text-ink-muted">No reopen requests.</div>
          ) : (
            <ul className="divide-y divide-line">
              {q.data.reopenRequests.map((r) => (
                <ReopenRow key={r.id} r={r} canDecide={q.data.canDecideReopens} />
              ))}
            </ul>
          )}
        </Card>
      )}
      {q.data && tab === 'recent' && (
        <Card>
          {q.data.recent.length === 0 ? (
            <div className="px-4 py-6 text-center text-sm text-ink-muted">
              Nothing reviewed in the last 14 days.
            </div>
          ) : (
            <ul className="divide-y divide-line">
              {q.data.recent.map((l) => (
                <li key={l.id} className="flex items-start justify-between gap-3 px-4 py-2.5">
                  <div className="min-w-0">
                    <p className="truncate text-sm text-ink max-md:whitespace-normal">
                      <span className="font-medium">{l.employeeName}</span> · {dayLabel(l.day)} ·{' '}
                      {lineTitle(l)}
                    </p>
                    {l.reviewerComment && (
                      <p className="text-xs text-ink-muted">“{l.reviewerComment}”</p>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-2 max-md:flex-col max-md:items-end max-md:gap-1">
                    <span className="text-sm">{hoursText(l.minutes)}</span>
                    <Badge tone={LINE_TONE[l.status]}>{TS_LINE_STATUS_LABEL[l.status]}</Badge>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}
    </>
  );
}

export default function TimesheetApprovalsPage(): JSX.Element {
  return (
    <Suspense fallback={<Spinner />}>
      <Approvals />
    </Suspense>
  );
}
