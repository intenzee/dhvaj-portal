import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { PoolClient } from 'pg';
import {
  periodKeyLabel,
  workItemHref,
  type TeamWorkEngagement,
  type TeamWorkFiling,
  type TeamWorkFollowUp,
  type TeamWorkList,
  type TeamWorkLodged,
  type TeamWorkPeriod,
  type TeamWorkPerson,
  type TeamWorkRow,
  type TeamWorkTask,
  type TeamWorkTimesheetStatus,
} from '@hsdg/contracts';
import { DatabaseService } from '../../database/database.service';
import type { RlsContext } from '../../database/rls-context';
import { withWorkLinks } from '../../common/work-links';
import { AuditService } from '../audit/audit.service';
import { AttendanceService } from '../attendance/attendance.service';
import { istToday } from '../engagements/time/auto-time';
import { myTaskOf, myTaskSelect, type MyTaskRow } from '../tasks/tasks.service';
import { byMostOverdue, next30, periodRange, teamWorkWorkbook } from './team-work';

/** At most this many rows per list on a person's page. */
export const TEAM_WORK_LIST_MAX = 300;

const NONE_FILED = { onLed: 0, onOther: 0 };

interface ListRow {
  employee_id: string;
  full_name: string;
  employee_code: string;
  office_id: string | null;
  office_name: string | null;
  grade_name: string | null;
  roles: string[];
  reports_to_id: string | null;
  reports_to_name: string | null;
  team_ids: string[];
  team_names: string[];
  reportee: boolean;
  open_tasks: number;
  overdue_tasks: number;
  due_week: number;
  done_month: number;
  week_minutes: number;
  expected_week_minutes: number;
  running_task_id: string | null;
  running_engagement_id: string | null;
  running_elsewhere: boolean;
  on_leave_today: boolean;
  timesheet_day: string | null;
  timesheet_status: TeamWorkTimesheetStatus | null;
  active_engagements: number;
}

/** What hsdg.team_work_person returns (counts, hours and dates only). */
interface PersonFigures {
  reportee: boolean;
  tasks: TeamWorkPerson['tasks'];
  other: TeamWorkPerson['other'];
  quality: TeamWorkPerson['quality'];
  time: TeamWorkPerson['time'] & { todayMinutes: number };
  leave: {
    daysInPeriod: number;
    onLeaveToday: boolean;
    year: number;
    byType: Array<{ type: string; taken: number; pending: number }>;
    upcoming: TeamWorkPerson['leave']['upcoming'];
  };
  attendance: { workingDays: number; daysPresent: number };
  unbilled: { minutes: number; value: number };
  articleship: TeamWorkPerson['articleship'];
  running: { taskId: string | null; engagementId: string | null; startedAt: string } | null;
}

/** The engagements whose work the caller reads in full: every one for the MP and administrators. */
const LEAD_SQL = (alias: string) =>
  `(hsdg.team_work_kind() = 'all'
     OR ${alias}.engagement_partner_id = hsdg.ctx_employee_id()
     OR ${alias}.engagement_manager_id = hsdg.ctx_employee_id())`;

const FILING_DUE_SQL = `COALESCE(ci.statutory_deadline_override, ge.revised_due_date, ci.statutory_deadline)`;

/**
 * Change list 13 — Team work. The Managing Partner and administrators see
 * everyone; a partner or a manager sees the people below them and anyone on the engagements they
 * lead. Who may be looked up is decided in the database (hsdg.team_work_*),
 * which refuses anyone else. Full detail (client and engagement names) is
 * only ever read through the caller's own RLS and only on engagements they
 * lead; everything else comes as counts and hours.
 */
@Injectable()
export class TeamWorkService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    private readonly attendance: AttendanceService,
  ) {}

  async list(ctx: RlsContext): Promise<TeamWorkList> {
    const today = istToday();
    return this.db.withRlsContext(ctx, async (client) => {
      const rows = await this.listRows(client, today);
      return { today, scope: scopeOf(ctx), rows: rows.sort(byMostOverdue) };
    });
  }

  async workbook(ctx: RlsContext): Promise<{ buffer: Buffer; filename: string; type: string }> {
    const list = await this.list(ctx);
    const buffer = teamWorkWorkbook(list.rows, list.today);
    await this.audit.record(ctx, {
      action: 'team_work.exported',
      objectType: 'team_work',
      after: { rows: list.rows.length },
    });
    return {
      buffer,
      filename: `team-work-${list.today}.xlsx`,
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    };
  }

  async person(
    ctx: RlsContext,
    employeeId: string,
    period: TeamWorkPeriod = 'month',
  ): Promise<TeamWorkPerson> {
    const today = istToday();
    const { from, to } = periodRange(period, today);
    return this.db.withRlsContext(ctx, async (client) => {
      const person = (await this.listRows(client, today)).find((r) => r.employeeId === employeeId);
      if (!person) throw new NotFoundException('That person is not in your team.');
      const figures = await guard(async () => {
        const { rows } = await client.query<{ f: PersonFigures }>(
          `SELECT hsdg.team_work_person($1, $2::date, $3::date, $4::date) AS f`,
          [employeeId, from, to, today],
        );
        return rows[0]!.f;
      });
      const filed = (await this.filingsDone(client, from, to)).get(employeeId) ?? NONE_FILED;

      const openTasks = await this.tasks(
        client,
        `t.assigned_to_employee_id = $1 AND t.status NOT IN ('done', 'cancelled')`,
        [employeeId],
        'started',
      );
      const reviewsWaiting = await this.tasks(
        client,
        `t.reviewer_employee_id = $1 AND t.status = 'in_review'`,
        [employeeId],
        'due',
      );
      const doneTasks = await this.tasks(
        client,
        `t.assigned_to_employee_id = $1 AND t.status = 'done'
           AND (t.completed_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN $2::date AND $3::date`,
        [employeeId, from, to],
        'completed',
      );
      const filings = await this.filings(client, employeeId);
      const followUps = await this.followUps(client, employeeId);
      const lodged = await this.lodged(client, employeeId, from, to);
      const engagements = await this.engagements(client, employeeId);
      const allowances = (await this.attendance.settingsWith(client)).allowances;

      return {
        person,
        period,
        from,
        to,
        today,
        scope: scopeOf(ctx),
        now: {
          running: figures.running,
          todayMinutes: figures.time.todayMinutes,
          onLeaveToday: figures.leave.onLeaveToday,
        },
        tasks: figures.tasks,
        doneInPeriod: figures.tasks.doneInPeriod + filed.onLed + filed.onOther,
        other: figures.other && {
          ...figures.other,
          doneInPeriod: figures.other.doneInPeriod + filed.onOther,
        },
        openTasks,
        filings,
        followUps,
        reviewsWaiting,
        doneTasks,
        lodged,
        quality: figures.quality,
        engagements,
        time: {
          days: figures.time.days,
          minutes: figures.time.minutes,
          chargeableMinutes: figures.time.chargeableMinutes,
          expectedMinutes: figures.time.expectedMinutes,
          missedDays: figures.time.missedDays,
          lateDays: figures.time.lateDays,
          awaitingApproval: figures.time.awaitingApproval,
          returnedLines: figures.time.returnedLines,
        },
        next30: next30(openTasks, filings, today),
        leave: {
          daysInPeriod: figures.leave.daysInPeriod,
          workingDays: figures.attendance.workingDays,
          daysPresent: figures.attendance.daysPresent,
          year: figures.leave.year,
          byType: leaveByType(figures.leave.byType, allowances),
          upcoming: figures.leave.upcoming,
        },
        articleship: figures.articleship
          ? {
              ...figures.articleship,
              leaveUsed: Number(figures.articleship.leaveUsed),
            }
          : null,
        unbilled: readsFees(ctx)
          ? {
              minutes: Number(figures.unbilled.minutes),
              value: Number(figures.unbilled.value),
            }
          : null,
      };
    });
  }

  // ── internals ──────────────────────────────────────────────────────────

  private async listRows(client: PoolClient, today: string): Promise<TeamWorkRow[]> {
    const rows = await guard(async () => {
      const res = await client.query<ListRow>(
        `SELECT employee_id, full_name, employee_code, office_id, office_name, grade_name, roles,
                reports_to_id, reports_to_name, team_ids, team_names, reportee, open_tasks,
                overdue_tasks, due_week, done_month, week_minutes, expected_week_minutes,
                running_task_id, running_engagement_id, running_elsewhere, on_leave_today,
                timesheet_day::text AS timesheet_day, timesheet_status, active_engagements
           FROM hsdg.team_work_list($1::date)`,
        [today],
      );
      return res.rows;
    });
    const month = periodRange('month', today);
    const filed = await this.filingsDone(client, month.from, month.to);
    // The running task's names, read through the caller's own RLS — only
    // ever on an engagement they lead (the function blanks the rest).
    const running = rows.filter((r) => r.running_engagement_id);
    const names = new Map<
      string,
      { code: string; entity: string; title: string | null; engagementId: string }
    >();
    if (running.length > 0) {
      const { rows: n } = await client.query<{
        employee_id: string;
        engagement_id: string;
        engagement_code: string;
        entity_name: string;
        title: string | null;
      }>(
        `SELECT r.employee_id, g.id AS engagement_id, g.engagement_code,
                COALESCE(en.display_name, en.legal_name) AS entity_name, t.title
           FROM unnest($1::uuid[], $2::uuid[], $3::uuid[]) AS r(employee_id, engagement_id, task_id)
           JOIN hsdg.engagements g ON g.id = r.engagement_id
           JOIN hsdg.entities en ON en.id = g.entity_id
           LEFT JOIN hsdg.tasks t ON t.id = r.task_id
          WHERE ${LEAD_SQL('g')}`,
        [
          running.map((r) => r.employee_id),
          running.map((r) => r.running_engagement_id),
          running.map((r) => r.running_task_id),
        ],
      );
      for (const x of n) {
        names.set(x.employee_id, {
          code: x.engagement_code,
          entity: x.entity_name,
          title: x.title,
          engagementId: x.engagement_id,
        });
      }
    }
    return rows.map((r) => {
      const on = names.get(r.employee_id);
      const f = filed.get(r.employee_id) ?? NONE_FILED;
      return {
        employeeId: r.employee_id,
        fullName: r.full_name,
        employeeCode: r.employee_code,
        officeId: r.office_id,
        officeName: r.office_name,
        gradeName: r.grade_name,
        roles: r.roles ?? [],
        reportsToId: r.reports_to_id,
        reportsToName: r.reports_to_name,
        teamIds: r.team_ids ?? [],
        teamNames: r.team_names ?? [],
        reportee: r.reportee,
        openTasks: r.open_tasks,
        overdueTasks: r.overdue_tasks,
        dueThisWeek: r.due_week,
        doneThisMonth: r.done_month + f.onLed + f.onOther,
        weekMinutes: r.week_minutes,
        expectedWeekMinutes: r.expected_week_minutes,
        workingOn: on
          ? {
              taskId: r.running_task_id,
              taskTitle: on.title,
              engagementId: on.engagementId,
              engagementCode: on.code,
              entityName: on.entity,
            }
          : null,
        workingElsewhere: r.running_elsewhere || (!!r.running_engagement_id && !on),
        onLeaveToday: r.on_leave_today,
        timesheetDay: r.timesheet_day,
        timesheetStatus: r.timesheet_status,
        activeEngagements: r.active_engagements,
      };
    });
  }

  /** Filings each person lodged in the period, less those already counted as a finished task. */
  private async filingsDone(
    client: PoolClient,
    from: string,
    to: string,
  ): Promise<Map<string, { onLed: number; onOther: number }>> {
    const { rows } = await guard(() =>
      client.query<{ employee_id: string; on_led: number; on_other: number }>(
        `SELECT employee_id, on_led, on_other
           FROM hsdg.team_work_filings_done($1::date, $2::date)`,
        [from, to],
      ),
    );
    return new Map(
      rows.map((r) => [r.employee_id, { onLed: r.on_led, onOther: r.on_other }] as const),
    );
  }

  /** Tasks on the caller's engagements, as linked rows. */
  private async tasks(
    client: PoolClient,
    where: string,
    params: unknown[],
    order: 'due' | 'started' | 'completed',
  ): Promise<TeamWorkTask[]> {
    const by = {
      due: 'X.due_date NULLS LAST, X.id',
      started: `(X.status = 'todo'), X.due_date NULLS LAST, X.id`,
      completed: 'X.completed_at DESC, X.id',
    }[order];
    const { rows } = await client.query<MyTaskRow>(
      withWorkLinks(
        `${myTaskSelect()}
          WHERE ${where} AND ${LEAD_SQL('eng')}
          ORDER BY ${by.replaceAll('X.', 't.')}
          LIMIT ${TEAM_WORK_LIST_MAX}`,
        'source_compliance_instance_id',
        by.replaceAll('X.', 'p.'),
      ),
      params,
    );
    return rows.map(taskOf);
  }

  /** Filings they prepare or review that are not lodged yet, on the caller's engagements. */
  private async filings(client: PoolClient, employeeId: string): Promise<TeamWorkFiling[]> {
    const { rows } = await client.query<MyTaskRow & { team_role: 'preparer' | 'reviewer' }>(
      withWorkLinks(
        `${myTaskSelect().replace(
          'FROM hsdg.tasks t',
          `, CASE WHEN t.assigned_to_employee_id = $1 THEN 'preparer' ELSE 'reviewer' END AS team_role
           FROM hsdg.tasks t`,
        )}
          WHERE (t.assigned_to_employee_id = $1 OR t.reviewer_employee_id = $1)
            AND t.source_compliance_instance_id IS NOT NULL
            AND t.status <> 'cancelled'
            AND NOT EXISTS (SELECT 1 FROM hsdg.filing_records fr
                             WHERE fr.compliance_instance_id = t.source_compliance_instance_id
                               AND fr.undone_at IS NULL)
            AND ${LEAD_SQL('eng')}
          LIMIT ${TEAM_WORK_LIST_MAX}`,
        'source_compliance_instance_id',
        'wl_statutory_date NULLS LAST, p.id',
      ),
      [employeeId],
    );
    return rows.map((r) => ({ ...taskOf(r), role: r.team_role }));
  }

  /** Client follow-ups they are chasing, still waiting, on the caller's engagements. */
  private async followUps(client: PoolClient, employeeId: string): Promise<TeamWorkFollowUp[]> {
    const { rows } = await client.query<{
      id: string;
      engagement_id: string;
      engagement_code: string;
      entity_id: string;
      entity_name: string;
      requested_info: string | null;
      status: string;
      request_date: string | null;
      escalation_date: string | null;
    }>(
      `SELECT d.id, d.engagement_id, g.engagement_code, en.id AS entity_id,
              COALESCE(en.display_name, en.legal_name) AS entity_name,
              d.requested_info, d.status, d.request_date::text, d.escalation_date::text
         FROM hsdg.client_dependencies d
         JOIN hsdg.engagements g ON g.id = d.engagement_id
         JOIN hsdg.entities en ON en.id = g.entity_id
        WHERE d.responsible_employee_id = $1
          AND d.status IN ('pending', 'partially_received')
          AND ${LEAD_SQL('g')}
        ORDER BY d.escalation_date NULLS LAST, d.request_date NULLS LAST, d.id
        LIMIT ${TEAM_WORK_LIST_MAX}`,
      [employeeId],
    );
    return rows.map((r) => ({
      id: r.id,
      engagementId: r.engagement_id,
      engagementCode: r.engagement_code,
      entityId: r.entity_id,
      entityName: r.entity_name,
      requestedInfo: r.requested_info,
      status: r.status,
      requestDate: r.request_date,
      escalationDate: r.escalation_date,
    }));
  }

  /** Filings lodged in the period that they filed or prepared, on the caller's engagements. */
  private async lodged(
    client: PoolClient,
    employeeId: string,
    from: string,
    to: string,
  ): Promise<TeamWorkLodged[]> {
    const { rows } = await client.query<{
      instance_id: string;
      engagement_id: string;
      engagement_code: string;
      entity_id: string;
      entity_name: string;
      form_label: string | null;
      period_key: string | null;
      reference_month: string | null;
      due: string | null;
      filed_on: string;
      reference_no: string | null;
      late_fee_paid: string | null;
      interest_paid: string | null;
    }>(
      `SELECT ci.id AS instance_id, ci.engagement_id, g.engagement_code, en.id AS entity_id,
              COALESCE(en.display_name, en.legal_name) AS entity_name,
              COALESCE(ci.form_label, rv.form_label, cr.name) AS form_label,
              ci.period_key, to_char(ci.reference_date, 'YYYY-MM') AS reference_month,
              ${FILING_DUE_SQL}::text AS due, fr.filed_on::text, fr.reference_no,
              fr.late_fee_paid::text, fr.interest_paid::text
         FROM hsdg.filing_records fr
         JOIN hsdg.compliance_instances ci ON ci.id = fr.compliance_instance_id
         JOIN hsdg.compliance_rules cr ON cr.id = ci.compliance_rule_id
         LEFT JOIN hsdg.compliance_rule_versions rv ON rv.id = ci.compliance_rule_version_id
         LEFT JOIN hsdg.government_extensions ge ON ge.id = ci.government_extension_id
         JOIN hsdg.engagements g ON g.id = ci.engagement_id
         JOIN hsdg.entities en ON en.id = g.entity_id
        WHERE fr.undone_at IS NULL
          AND fr.filed_on BETWEEN $2::date AND $3::date
          AND (fr.filed_by_employee_id = $1
               OR EXISTS (SELECT 1 FROM hsdg.tasks t
                           WHERE t.source_compliance_instance_id = ci.id
                             AND t.assigned_to_employee_id = $1))
          AND ${LEAD_SQL('g')}
        ORDER BY fr.filed_on DESC, ci.id
        LIMIT ${TEAM_WORK_LIST_MAX}`,
      [employeeId, from, to],
    );
    return rows.map((r) => {
      const fee = r.late_fee_paid === null ? null : Number(r.late_fee_paid);
      const interest = r.interest_paid === null ? null : Number(r.interest_paid);
      return {
        instanceId: r.instance_id,
        engagementId: r.engagement_id,
        engagementCode: r.engagement_code,
        entityId: r.entity_id,
        entityName: r.entity_name,
        formLabel: r.form_label,
        periodLabel: periodKeyLabel(r.period_key ?? r.reference_month) || null,
        dueDate: r.due,
        filedOn: r.filed_on,
        reference: r.reference_no,
        late: (!!r.due && r.filed_on > r.due) || (fee ?? 0) > 0 || (interest ?? 0) > 0,
        lateFeePaid: fee,
        interestPaid: interest,
      };
    });
  }

  /** Their engagements among the caller's: their part, status, hours against budget. */
  private async engagements(client: PoolClient, employeeId: string): Promise<TeamWorkEngagement[]> {
    const { rows } = await client.query<{
      engagement_id: string;
      engagement_code: string;
      entity_id: string;
      entity_name: string;
      status: string;
      role: string;
      their_seconds: string | null;
      total_seconds: string | null;
      budget_minutes: number | null;
    }>(
      `SELECT g.id AS engagement_id, g.engagement_code, en.id AS entity_id,
              COALESCE(en.display_name, en.legal_name) AS entity_name, g.status,
              CASE WHEN g.engagement_partner_id = $1 THEN 'Engagement Partner'
                   WHEN g.engagement_manager_id = $1 THEN 'Engagement Manager'
                   ELSE COALESCE((SELECT initcap(replace(tm.role_on_engagement, '_', ' '))
                                    FROM hsdg.engagement_team tm
                                   WHERE tm.engagement_id = g.id AND tm.employee_id = $1
                                   LIMIT 1), 'Team') END AS role,
              (SELECT sum(te.duration_seconds) FROM hsdg.engagement_time_entries te
                WHERE te.engagement_id = g.id AND te.employee_id = $1)::text AS their_seconds,
              (SELECT sum(te.duration_seconds) FROM hsdg.engagement_time_entries te
                WHERE te.engagement_id = g.id)::text AS total_seconds,
              g.budget_minutes
         FROM hsdg.engagements g
         JOIN hsdg.entities en ON en.id = g.entity_id
        WHERE g.status IN ('accepted', 'active', 'on_hold')
          AND (g.engagement_partner_id = $1 OR g.engagement_manager_id = $1
               OR EXISTS (SELECT 1 FROM hsdg.engagement_team tm
                           WHERE tm.engagement_id = g.id AND tm.employee_id = $1))
          AND ${LEAD_SQL('g')}
        ORDER BY entity_name, g.engagement_code
        LIMIT ${TEAM_WORK_LIST_MAX}`,
      [employeeId],
    );
    return rows.map((r) => ({
      engagementId: r.engagement_id,
      engagementCode: r.engagement_code,
      entityId: r.entity_id,
      entityName: r.entity_name,
      status: r.status,
      role: r.role,
      theirMinutes: Math.round(Number(r.their_seconds ?? 0) / 60),
      totalMinutes: Math.round(Number(r.total_seconds ?? 0) / 60),
      budgetMinutes: r.budget_minutes,
    }));
  }
}

/** A My Work row as a Team work row, with the link it opens. */
function taskOf(r: MyTaskRow): TeamWorkTask {
  const t = myTaskOf(r);
  return {
    id: t.id,
    title: t.title,
    status: t.status,
    priority: t.priority,
    dueDate: t.dueDate,
    completedAt: t.completedAt,
    engagementId: t.engagementId,
    engagementCode: t.engagementCode,
    entityId: t.entityId,
    entityName: t.entityName,
    href: t.link ? workItemHref(t.link) : `/engagements/${t.engagementId}`,
    filing: t.filing
      ? {
          instanceId: t.filing.instanceId,
          formLabel: t.filing.formLabel || null,
          periodLabel: t.filing.periodLabel || null,
          statutoryDate: t.filing.statutoryDate,
        }
      : null,
  };
}

/** Leave taken and pending this year, with the firm's allowance per type. */
function leaveByType(
  rows: Array<{ type: string; taken: number; pending: number }>,
  allowances: Record<string, number | null>,
): TeamWorkPerson['leave']['byType'] {
  const types = new Set([...Object.keys(allowances), ...rows.map((r) => r.type)]);
  return [...types].sort().map((type) => {
    const r = rows.find((x) => x.type === type);
    return {
      type,
      taken: Number(r?.taken ?? 0),
      pending: Number(r?.pending ?? 0),
      allowed: allowances[type] ?? null,
    };
  });
}

const holds = (ctx: RlsContext, ...roles: string[]): boolean =>
  roles.some((r) => ctx.role === r || !!ctx.roles?.includes(r));

const scopeOf = (ctx: RlsContext): 'all' | 'lead' =>
  holds(ctx, 'managing_partner', 'admin') ? 'all' : 'lead';

/** The unbilled value is a fee figure: not for someone who is only an administrator. */
const readsFees = (ctx: RlsContext): boolean =>
  holds(ctx, 'managing_partner', 'partner', 'manager');

/** The functions refuse with 42501 (not allowed), P0002 (not theirs) or 22023 (bad range). */
async function guard<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    const { code, message } = err as { code?: string; message?: string };
    if (code === '42501') {
      throw new ForbiddenException(
        'Team work is for the Managing Partner, administrators, partners and managers.',
      );
    }
    if (code === 'P0002') throw new NotFoundException(message);
    if (code === '22023') throw new BadRequestException(message);
    throw err;
  }
}
