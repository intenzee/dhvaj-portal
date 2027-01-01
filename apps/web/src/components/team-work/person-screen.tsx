'use client';

import { useState, type ReactNode } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { Briefcase, Building2, Clock, MessageCircle, MoveRight } from 'lucide-react';
import {
  TEAM_WORK_PERIODS,
  type TeamWorkPeriod,
  type TeamWorkPerson,
  type TeamWorkTask,
} from '@hsdg/contracts';
import { apiFetch, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { hasRole } from '@/lib/principal';
import { formatDate, formatMoney } from '@/lib/format';
import {
  DOING_LABEL,
  LEAVE_LABEL,
  ROLE_LABEL,
  TEAM_WORK_REFUSED,
  TEAM_WORK_ROLES,
  TIMESHEET_LABEL,
  groupOpenTasks,
  hoursLabel,
  percent,
  splitOpenTasks,
} from '@/lib/team-work';
import { chatAboutHref, clientHref } from '@/components/work/task-links';
import { MoveWorkTab, useMoveWorkOptions } from '@/components/people/move-work';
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
import { TableCards, TableScroll } from '@/components/phone';

const PERIOD_LABEL: Record<TeamWorkPeriod, string> = {
  week: 'This week',
  month: 'This month',
  quarter: 'This quarter',
  fy: 'This year (FY)',
};

function Section({
  n,
  title,
  children,
}: {
  n: number;
  title: string;
  children: ReactNode;
}): JSX.Element {
  return (
    <Card className="mb-4" aria-label={title}>
      <CardHeader>
        <CardTitle>
          <span className="mr-2 text-ink-subtle">{n}.</span>
          {title}
        </CardTitle>
      </CardHeader>
      <CardBody>{children}</CardBody>
    </Card>
  );
}

function Stat({
  label,
  value,
  tone,
  hint,
}: {
  label: string;
  value: ReactNode;
  hint?: string;
  tone?: 'danger' | 'warn';
}): JSX.Element {
  return (
    <div className="min-w-[7rem]">
      <div className="text-xs text-ink-muted">{label}</div>
      <div
        className={`text-lg font-semibold tabular-nums ${tone === 'danger' ? 'text-danger-700' : tone === 'warn' ? 'text-warning-700' : 'text-ink'}`}
      >
        {value}
      </div>
      {hint && <div className="text-xs text-ink-subtle">{hint}</div>}
    </div>
  );
}

const linkClass = 'inline-flex items-center gap-1 text-xs text-primary-700 hover:underline';

/** One task on your work: its page, engagement, client and a chat with the person about it. */
function TaskRow({
  task,
  person,
  extra,
}: {
  task: TeamWorkTask;
  person: { id: string; name: string };
  extra?: ReactNode;
}): JSX.Element {
  const origin = typeof window === 'undefined' ? '' : window.location.origin;
  const what = task.filing
    ? [task.filing.formLabel, task.filing.periodLabel].filter(Boolean).join(' · ') || task.title
    : task.title;
  return (
    <li className="flex flex-wrap items-baseline justify-between gap-2 border-b border-line py-2 last:border-0">
      <div className="min-w-0">
        <Link href={task.href} className="font-medium text-primary-700 hover:underline">
          {task.filing ? what : task.title}
        </Link>
        {extra}
        <div className="mt-0.5 flex flex-wrap gap-3">
          <Link
            href={`/engagements/${task.engagementId}`}
            className={linkClass}
            aria-label={`Engagement ${task.engagementCode}`}
          >
            <Briefcase className="h-3 w-3" aria-hidden /> {task.engagementCode}
          </Link>
          <Link
            href={clientHref(task.entityId)}
            className={linkClass}
            aria-label={`Client ${task.entityName}`}
          >
            <Building2 className="h-3 w-3" aria-hidden /> {task.entityName}
          </Link>
          <Link
            href={chatAboutHref(person.id, `${what} · ${task.entityName}`, task.href, origin)}
            className={linkClass}
            aria-label={`Chat with ${person.name} about ${task.title}`}
          >
            <MessageCircle className="h-3 w-3" aria-hidden /> Chat
          </Link>
        </div>
      </div>
      <div className="text-xs text-ink-muted">
        {task.completedAt
          ? `Done ${formatDate(task.completedAt)}`
          : task.dueDate
            ? `Due ${formatDate(task.dueDate)}`
            : 'No due date'}
      </div>
    </li>
  );
}

function TaskGroup({
  title,
  tasks,
  person,
  tone,
}: {
  title: string;
  tasks: TeamWorkTask[];
  person: { id: string; name: string };
  tone?: string;
}): JSX.Element | null {
  if (tasks.length === 0) return null;
  return (
    <div className="mb-3">
      <h4 className="mb-1 text-sm font-semibold text-ink">
        {title} <Badge tone={tone ?? 'neutral'}>{tasks.length}</Badge>
      </h4>
      <ul>
        {tasks.map((t) => (
          <TaskRow key={t.id} task={t} person={person} />
        ))}
      </ul>
    </div>
  );
}

/**
 * Change list 13 — one person's work: what they are doing, have left and have
 * done. Everything on your own clients (every client, for the Managing Partner
 * and administrators) is listed and links to its engagement, client and filing;
 * work on other partners' clients comes only as counts. `embedded` is the
 * employee page's Work tab: that page has its own heading and Move work tab.
 */
export function PersonScreen({
  employeeId,
  embedded = false,
}: {
  employeeId: string;
  embedded?: boolean;
}): JSX.Element {
  const { principal } = useAuth();
  const allowed = hasRole(principal, ...TEAM_WORK_ROLES);
  const [period, setPeriod] = useState<TeamWorkPeriod>('month');
  const [moving, setMoving] = useState(false);
  const q = useQuery({
    queryKey: ['team-work', 'person', employeeId, period],
    queryFn: () => apiFetch<TeamWorkPerson>(`/team-work/people/${employeeId}?period=${period}`),
    enabled: allowed,
  });
  const moves = useMoveWorkOptions(employeeId, allowed && moving);
  const back = { href: '/team-work', label: 'Team work' };

  if (!allowed) {
    return (
      <div>
        {!embedded && <PageHeader title="Team work" back={back} />}
        <EmptyState>{TEAM_WORK_REFUSED}</EmptyState>
      </div>
    );
  }
  if (q.isLoading) return <Spinner />;
  if (q.isError || !q.data) {
    return (
      <div>
        {!embedded && <PageHeader title="Team work" back={back} />}
        <EmptyState>
          {q.error instanceof ApiError ? q.error.message : 'Could not load their work.'}
        </EmptyState>
      </div>
    );
  }

  const d = q.data;
  const p = d.person;
  const who = { id: p.employeeId, name: p.fullName };
  const all = d.scope === 'all';
  const { doing, left } = splitOpenTasks(d.openTasks);
  const groups = groupOpenTasks(left, d.today);
  // Not started, on the work listed here (the rest is in `other`, as counts).
  const listed = d.tasks.open - (d.other?.open ?? 0);
  const leftCount = Math.max(0, listed - doing.length);
  const util = percent(d.time.chargeableMinutes, d.time.expectedMinutes);
  const firstTime = percent(d.quality.passedFirstTime, d.quality.approved);
  const ts = p.timesheetStatus ? TIMESHEET_LABEL[p.timesheetStatus] : null;

  return (
    <div>
      {!embedded && (
        <PageHeader
          title={p.fullName}
          subtitle={[
            p.roles.map((r) => ROLE_LABEL[r] ?? r).join(', ') || p.gradeName,
            p.employeeCode,
            p.officeName,
            p.reportsToName ? `reports to ${p.reportsToName}` : null,
            p.teamNames.length ? p.teamNames.join(', ') : null,
          ]
            .filter(Boolean)
            .join(' · ')}
          back={back}
          actions={
            <div className="flex flex-wrap gap-2">
              <Link href={`/chat?to=${encodeURIComponent(p.employeeId)}`}>
                <Button variant="secondary" size="sm">
                  <MessageCircle className="h-4 w-4" aria-hidden /> Chat
                </Button>
              </Link>
              <Link href="/attendance/team?tab=timesheet">
                <Button variant="secondary" size="sm">
                  <Clock className="h-4 w-4" aria-hidden /> Timesheet
                </Button>
              </Link>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setMoving((m) => !m)}
                aria-expanded={moving}
              >
                <MoveRight className="h-4 w-4" aria-hidden /> Move work
              </Button>
            </div>
          }
        />
      )}

      {moving && (
        <Card className="mb-4">
          <CardBody>
            {moves.isLoading ? (
              <Spinner />
            ) : moves.data?.canMove ? (
              <MoveWorkTab options={moves.data} />
            ) : (
              <p className="text-sm text-ink-muted">
                Only someone above {p.fullName} in the reporting line (or the Managing Partner) can
                move their work.
              </p>
            )}
          </CardBody>
        </Card>
      )}

      <div className="mb-4 flex flex-wrap items-center gap-1" role="tablist" aria-label="Period">
        {TEAM_WORK_PERIODS.map((x) => (
          <Button
            key={x}
            size="sm"
            role="tab"
            aria-selected={period === x}
            variant={period === x ? 'primary' : 'secondary'}
            onClick={() => setPeriod(x)}
          >
            {PERIOD_LABEL[x]}
          </Button>
        ))}
        <span className="ml-2 text-xs text-ink-muted">
          {formatDate(d.from)} – {formatDate(d.to)}
        </span>
      </div>

      <div
        className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4"
        aria-label="At a glance"
        role="group"
      >
        {[
          { label: 'Doing now', value: doing.length },
          { label: 'Left to do', value: leftCount },
          {
            label: 'Overdue',
            value: d.tasks.overdue,
            tone: d.tasks.overdue ? ('danger' as const) : undefined,
          },
          {
            label: `Done ${PERIOD_LABEL[d.period].toLowerCase().replace('(fy)', '(FY)')}`,
            value: d.doneInPeriod,
            hint: 'Tasks and filings',
          },
        ].map((s) => (
          <Card key={s.label} className="p-4">
            <Stat {...s} />
          </Card>
        ))}
      </div>

      <Section n={1} title="Doing now">
        <div className="flex flex-wrap gap-6">
          <Stat
            label="Timer"
            value={
              d.now.running ? (
                d.now.running.engagementId ? (
                  <Link
                    href={`/engagements/${d.now.running.engagementId}`}
                    className="text-base text-primary-700 hover:underline"
                  >
                    {p.workingOn?.taskTitle ?? p.workingOn?.engagementCode ?? 'Running'}
                    {p.workingOn && (
                      <span className="block text-xs font-normal text-ink-muted">
                        {p.workingOn.entityName}
                      </span>
                    )}
                  </Link>
                ) : (
                  <span className="text-base">On other work</span>
                )
              ) : (
                <span className="text-base text-ink-muted">Not running</span>
              )
            }
          />
          <Stat label="Hours today" value={hoursLabel(d.now.todayMinutes)} />
          <Stat
            label="Today"
            value={d.now.onLeaveToday ? <Badge tone="warn">On leave</Badge> : 'Present'}
          />
          <Stat
            label="Last timesheet"
            value={ts ? <Badge tone={ts.tone}>{ts.label}</Badge> : '—'}
          />
        </div>
        {doing.length === 0 ? (
          <p className="mt-4 text-sm text-ink-muted">
            {all ? 'No task started.' : 'No task started on your clients.'}
          </p>
        ) : (
          <ul className="mt-4">
            {doing.map((t) => (
              <TaskRow
                key={t.id}
                task={t}
                person={who}
                extra={
                  <span className="ml-2 space-x-1">
                    <Badge tone={DOING_LABEL[t.status]?.tone ?? 'neutral'}>
                      {DOING_LABEL[t.status]?.label ?? t.status}
                    </Badge>
                    {t.dueDate && t.dueDate < d.today && <Badge tone="danger">Overdue</Badge>}
                  </span>
                }
              />
            ))}
          </ul>
        )}
      </Section>

      <Section n={2} title="Left to do">
        <div className="mb-4 flex flex-wrap gap-6">
          <Stat label="All open tasks" value={d.tasks.open} />
          <Stat
            label="Overdue"
            value={d.tasks.overdue}
            tone={d.tasks.overdue ? 'danger' : undefined}
          />
          <Stat label="Due this week" value={d.tasks.dueWeek} />
        </div>
        {d.other && (d.other.open > 0 || d.other.engagements > 0) && (
          <p className="mb-3 rounded-lg bg-surface-sunken px-3 py-2 text-sm text-ink-muted">
            Of these, {d.other.open} open ({d.other.overdue} overdue) are on {d.other.engagements}{' '}
            engagement{d.other.engagements === 1 ? '' : 's'} of other partners — shown as counts
            only.
          </p>
        )}
        <TaskGroup title="Overdue" tasks={groups.overdue} person={who} tone="danger" />
        <TaskGroup title="Due this week" tasks={groups.thisWeek} person={who} tone="warn" />
        <TaskGroup title="Later" tasks={groups.later} person={who} />
        {left.length === 0 && (
          <p className="text-sm text-ink-muted">
            {all ? 'Nothing left to start.' : 'Nothing left to start on your clients.'}
          </p>
        )}
        {d.openTasks.length < listed && (
          <p className="text-sm text-ink-muted">
            Showing the first {d.openTasks.length} of {listed} open tasks. The counts above cover
            all of them.
          </p>
        )}

        <h4 className="mb-1 mt-4 text-sm font-semibold text-ink">Filings not yet lodged</h4>
        {d.filings.length === 0 ? (
          <p className="text-sm text-ink-muted">None.</p>
        ) : (
          <ul>
            {d.filings.map((f) => (
              <TaskRow
                key={`${f.id}-${f.role}`}
                task={f}
                person={who}
                extra={
                  <span className="ml-2 text-xs text-ink-muted">
                    <Badge tone={f.role === 'preparer' ? 'info' : 'neutral'}>
                      {f.role === 'preparer' ? 'Preparer' : 'Reviewer'}
                    </Badge>
                    {f.filing?.statutoryDate &&
                      ` · statutory due ${formatDate(f.filing.statutoryDate)}`}
                  </span>
                }
              />
            ))}
          </ul>
        )}

        <h4 className="mb-1 mt-4 text-sm font-semibold text-ink">
          Client follow-ups they are chasing
        </h4>
        {d.followUps.length === 0 ? (
          <p className="text-sm text-ink-muted">None.</p>
        ) : (
          <ul>
            {d.followUps.map((f) => (
              <li
                key={f.id}
                className="flex flex-wrap justify-between gap-2 border-b border-line py-2 last:border-0"
              >
                <div>
                  <Link
                    href={`/engagements/${f.engagementId}`}
                    className="font-medium text-primary-700 hover:underline"
                  >
                    {f.requestedInfo || 'Information from the client'}
                  </Link>
                  <Link href={clientHref(f.entityId)} className={`${linkClass} ml-2`}>
                    <Building2 className="h-3 w-3" aria-hidden /> {f.entityName}
                  </Link>
                </div>
                <span className="text-xs text-ink-muted">
                  {f.requestDate && `Asked ${formatDate(f.requestDate)}`}
                  {f.escalationDate && ` · escalate ${formatDate(f.escalationDate)}`}
                </span>
              </li>
            ))}
          </ul>
        )}

        <h4 className="mb-1 mt-4 text-sm font-semibold text-ink">Reviews waiting on them</h4>
        {d.reviewsWaiting.length === 0 ? (
          <p className="text-sm text-ink-muted">None.</p>
        ) : (
          <ul>
            {d.reviewsWaiting.map((t) => (
              <TaskRow key={t.id} task={t} person={who} />
            ))}
          </ul>
        )}
      </Section>

      <Section n={3} title="Done">
        <div className="mb-3 flex flex-wrap gap-6">
          <Stat label="Tasks done" value={d.tasks.doneInPeriod} />
          <Stat label="Filings lodged" value={d.lodged.length} />
          <Stat
            label="Lodged late"
            value={d.lodged.filter((l) => l.late).length}
            tone={d.lodged.some((l) => l.late) ? 'warn' : undefined}
          />
        </div>
        {d.lodged.length > 0 && (
          <TableCards className="mb-4">
            <table className="w-full text-sm">
              <thead className="text-xs text-ink-muted">
                <tr>
                  <th className="py-1 text-left">Filing</th>
                  <th className="py-1 text-left">Client</th>
                  <th className="py-1 text-left">Due</th>
                  <th className="py-1 text-left">Filed</th>
                  <th className="py-1 text-left">ARN / reference</th>
                  <th className="py-1 text-left">On time</th>
                  <th className="py-1 text-right">Late fee</th>
                  <th className="py-1 text-right">Interest</th>
                </tr>
              </thead>
              <tbody>
                {d.lodged.map((l) => (
                  <tr key={l.instanceId} className="border-t border-line">
                    <td className="py-1.5">
                      <Link
                        href={`/engagements/${l.engagementId}?tab=compliance`}
                        className="text-primary-700 hover:underline"
                      >
                        {[l.formLabel, l.periodLabel].filter(Boolean).join(' · ')}
                      </Link>
                    </td>
                    <td className="py-1.5">
                      <Link href={clientHref(l.entityId)} className="hover:underline">
                        {l.entityName}
                      </Link>
                    </td>
                    <td className="py-1.5">{formatDate(l.dueDate)}</td>
                    <td className="py-1.5">{formatDate(l.filedOn)}</td>
                    <td className="py-1.5 font-mono text-xs">{l.reference ?? '—'}</td>
                    <td className="py-1.5">
                      {l.late ? (
                        <Badge tone="danger">Late</Badge>
                      ) : (
                        <Badge tone="success">On time</Badge>
                      )}
                    </td>
                    <td className="py-1.5 text-right tabular-nums">
                      {l.lateFeePaid ? formatMoney(l.lateFeePaid) : '—'}
                    </td>
                    <td className="py-1.5 text-right tabular-nums">
                      {l.interestPaid ? formatMoney(l.interestPaid) : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableCards>
        )}
        {d.doneTasks.length > 0 ? (
          <ul>
            {d.doneTasks.map((t) => (
              <TaskRow key={t.id} task={t} person={who} />
            ))}
          </ul>
        ) : (
          <p className="text-sm text-ink-muted">
            {all
              ? 'No tasks done in this period.'
              : 'No tasks done on your clients in this period.'}
          </p>
        )}
        {d.other && d.other.doneInPeriod > 0 && (
          <p className="mt-2 text-sm text-ink-muted">
            Plus {d.other.doneInPeriod} done on other partners’ clients.
          </p>
        )}
      </Section>

      <Section n={4} title="Quality">
        <div className="flex flex-wrap gap-6">
          <Stat label="Sent for review" value={d.quality.sentForReview} />
          <Stat
            label="Sent back"
            value={d.quality.returned}
            tone={d.quality.returned ? 'warn' : undefined}
          />
          <Stat label="Sent back with review points" value={d.quality.returnedWithPoints} />
          <Stat label="Approved" value={d.quality.approved} />
          <Stat label="Passed first time" value={firstTime === null ? '—' : `${firstTime}%`} />
        </div>
      </Section>

      <Section n={5} title="Engagements">
        {d.engagements.length === 0 ? (
          <p className="text-sm text-ink-muted">
            {all ? 'Not on any engagement.' : 'Not on any of your engagements.'}
          </p>
        ) : (
          <TableCards className="md:overflow-visible">
            <table className="w-full text-sm">
              <thead className="text-xs text-ink-muted">
                <tr>
                  <th className="py-1 text-left">Engagement</th>
                  <th className="py-1 text-left">Their role</th>
                  <th className="py-1 text-left">Status</th>
                  <th className="py-1 text-right">Their hours</th>
                  <th className="py-1 text-right">Hours vs budget</th>
                </tr>
              </thead>
              <tbody>
                {d.engagements.map((g) => {
                  const over = g.budgetMinutes !== null && g.totalMinutes > g.budgetMinutes;
                  return (
                    <tr key={g.engagementId} className="border-t border-line">
                      <td className="py-1.5">
                        <Link
                          href={`/engagements/${g.engagementId}`}
                          className="text-primary-700 hover:underline"
                        >
                          {g.engagementCode}
                        </Link>
                        <Link
                          href={clientHref(g.entityId)}
                          className="ml-2 text-xs text-ink-muted hover:underline"
                        >
                          {g.entityName}
                        </Link>
                      </td>
                      <td className="py-1.5">{g.role}</td>
                      <td className="py-1.5 capitalize">{g.status.replace('_', ' ')}</td>
                      <td className="py-1.5 text-right tabular-nums">
                        {hoursLabel(g.theirMinutes)}
                      </td>
                      <td
                        className={`py-1.5 text-right tabular-nums ${over ? 'text-danger-700' : ''}`}
                      >
                        {hoursLabel(g.totalMinutes)}
                        {g.budgetMinutes !== null
                          ? ` / ${hoursLabel(g.budgetMinutes)}`
                          : ' (no budget)'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </TableCards>
        )}
        {d.other && d.other.engagements > 0 && (
          <p className="mt-2 text-sm text-ink-muted">
            Also on {d.other.engagements} engagement{d.other.engagements === 1 ? '' : 's'} of other
            partners ({hoursLabel(d.other.minutes)} in this period).
          </p>
        )}
      </Section>

      <Section n={6} title="Time">
        <div className="mb-3 flex flex-wrap gap-6">
          <Stat
            label="Hours"
            value={`${hoursLabel(d.time.minutes)} / ${hoursLabel(d.time.expectedMinutes)}`}
          />
          <Stat label="Chargeable" value={hoursLabel(d.time.chargeableMinutes)} />
          <Stat
            label="Non-chargeable"
            value={hoursLabel(d.time.minutes - d.time.chargeableMinutes)}
          />
          <Stat label="Utilisation" value={util === null ? '—' : `${util}%`} />
          <Stat
            label="Timesheets missed"
            value={d.time.missedDays.length}
            tone={d.time.missedDays.length ? 'danger' : undefined}
          />
          <Stat
            label="Filed late"
            value={d.time.lateDays.length}
            tone={d.time.lateDays.length ? 'warn' : undefined}
          />
          <Stat label="Lines awaiting approval" value={d.time.awaitingApproval} />
          <Stat label="Lines returned" value={d.time.returnedLines} />
        </div>
        {d.time.missedDays.length > 0 && (
          <p className="mb-2 text-sm text-ink-muted">
            Missed: {d.time.missedDays.map((x) => formatDate(x)).join(', ')}
          </p>
        )}
        {d.time.days.length > 0 && (
          <TableScroll className="md:overflow-visible">
            <table className="w-full max-w-md text-sm">
              <thead className="text-xs text-ink-muted">
                <tr>
                  <th className="py-1 text-left">Day</th>
                  <th className="py-1 text-right">Hours</th>
                  <th className="py-1 text-right">Chargeable</th>
                </tr>
              </thead>
              <tbody>
                {d.time.days.map((x) => (
                  <tr key={x.day} className="border-t border-line">
                    <td className="py-1">{formatDate(x.day)}</td>
                    <td className="py-1 text-right tabular-nums">{hoursLabel(x.minutes)}</td>
                    <td className="py-1 text-right tabular-nums">
                      {hoursLabel(x.chargeable ?? 0)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroll>
        )}
      </Section>

      <Section n={7} title="Next 30 days">
        {d.next30.length === 0 ? (
          <p className="text-sm text-ink-muted">
            {all ? 'Nothing due.' : 'Nothing due on your clients.'}
          </p>
        ) : (
          <ul>
            {d.next30.map((x, i) => (
              <li
                key={`${x.href}-${i}`}
                className="flex justify-between gap-2 border-b border-line py-1.5 last:border-0"
              >
                <span>
                  <Link href={x.href} className="text-primary-700 hover:underline">
                    {x.label}
                  </Link>
                  <span className="ml-2 text-xs text-ink-muted">{x.entityName}</span>
                  {x.kind === 'filing' && <Badge className="ml-2">Statutory</Badge>}
                </span>
                <span className="text-sm tabular-nums">{formatDate(x.date)}</span>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section n={8} title="Leave and attendance">
        <div className="mb-3 flex flex-wrap gap-6">
          <Stat label="Days present" value={`${d.leave.daysPresent} / ${d.leave.workingDays}`} />
          <Stat label="Leave in period" value={d.leave.daysInPeriod} />
        </div>
        <TableScroll className="md:overflow-visible">
          <table className="mb-3 w-full max-w-lg text-sm">
            <thead className="text-xs text-ink-muted">
              <tr>
                <th className="py-1 text-left">Leave ({d.leave.year})</th>
                <th className="py-1 text-right">Taken</th>
                <th className="py-1 text-right">Pending</th>
                <th className="py-1 text-right">Allowed</th>
                <th className="py-1 text-right">Balance</th>
              </tr>
            </thead>
            <tbody>
              {d.leave.byType.map((l) => (
                <tr key={l.type} className="border-t border-line">
                  <td className="py-1">{LEAVE_LABEL[l.type] ?? l.type}</td>
                  <td className="py-1 text-right tabular-nums">{l.taken}</td>
                  <td className="py-1 text-right tabular-nums">{l.pending}</td>
                  <td className="py-1 text-right tabular-nums">{l.allowed ?? '—'}</td>
                  <td className="py-1 text-right tabular-nums">
                    {l.allowed === null ? '—' : l.allowed - l.taken}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroll>
        {d.leave.upcoming.length > 0 ? (
          <p className="text-sm">
            Upcoming:{' '}
            {d.leave.upcoming
              .map(
                (u) =>
                  `${LEAVE_LABEL[u.type] ?? u.type} ${formatDate(u.from)}${u.to !== u.from ? `–${formatDate(u.to)}` : ''}${u.status === 'pending' ? ' (to approve)' : ''}`,
              )
              .join('; ')}
          </p>
        ) : (
          <p className="text-sm text-ink-muted">No leave coming up.</p>
        )}
      </Section>

      {d.articleship && (
        <Section n={9} title="Articleship">
          <div className="flex flex-wrap gap-6">
            <Stat label="Started" value={formatDate(d.articleship.startDate)} />
            <Stat
              label="Ends"
              value={formatDate(d.articleship.endedOn ?? d.articleship.expectedCompletion)}
            />
            <Stat
              label="Time completed"
              value={`${percent(d.articleship.daysServed, d.articleship.daysTotal) ?? 0}%`}
            />
            <Stat
              label="Leave used"
              value={`${d.articleship.leaveUsed}${d.articleship.leaveAllowed !== null ? ` / ${d.articleship.leaveAllowed}` : ''} days`}
              tone={
                d.articleship.leaveAllowed !== null &&
                d.articleship.leaveUsed > d.articleship.leaveAllowed
                  ? 'danger'
                  : undefined
              }
            />
          </div>
        </Section>
      )}

      {d.unbilled && (
        <Section n={10} title="Unbilled time on your clients">
          <div className="flex flex-wrap gap-6">
            <Stat label="Hours" value={hoursLabel(d.unbilled.minutes)} />
            <Stat label="Value at charge-out rate" value={formatMoney(d.unbilled.value)} />
          </div>
        </Section>
      )}
    </div>
  );
}
