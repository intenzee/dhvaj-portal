import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { PoolClient } from 'pg';
import {
  NOTIFICATION_TYPE,
  budgetLevel,
  hoursText,
  type ApprovalInbox,
  type ApprovalLine,
  type DecideReopenInput,
  type EngagementBudget,
  type ReopenRequest,
  type ReviewLinesInput,
  type ReviewLinesResult,
  type SetBudgetInput,
} from '@hsdg/contracts';
import { DatabaseService } from '../../database/database.service';
import type { RlsContext } from '../../database/rls-context';
import { AuditService } from '../audit/audit.service';
import { NotificationsService } from '../notifications/notifications.service';
import { translatePgError } from '../../common/errors/pg-error.util';
import {
  LINE_SELECT,
  lineOf,
  loadSettings,
  refreshDayHeader,
  type LineRow,
} from './timesheet.repo';
import { budgetUse, me, reopenRows, tsError } from './timesheet.service';

const MAX_DECISIONS = 500;

export async function readsTimesheets(client: PoolClient): Promise<boolean> {
  const { rows } = await client.query<{ ok: boolean }>(`SELECT hsdg.ctx_reads_timesheets() AS ok`);
  return !!rows[0]?.ok;
}

/** Partners and the Managing Partner: override an approver, decide reopen requests. HR only reads. */
export async function decidesTimesheets(client: PoolClient): Promise<boolean> {
  const { rows } = await client.query<{ ok: boolean }>(
    `SELECT hsdg.ctx_decides_timesheets() AS ok`,
  );
  return !!rows[0]?.ok;
}

function approvalLineOf(r: LineRow, now: Date, canReview = false): ApprovalLine {
  return {
    ...lineOf(r, false),
    canReview,
    employeeId: r.employee_id,
    employeeName: r.employee_name,
    day: r.work_day,
    submittedAt: r.submitted_at?.toISOString() ?? null,
    ageDays: r.submitted_at
      ? Math.max(0, Math.floor((now.getTime() - r.submitted_at.getTime()) / 86_400_000))
      : 0,
  };
}

/**
 * The approver's side: the inbox of submitted lines, approving / returning /
 * writing off, the partners' reopen decisions, and engagement budgets.
 * Nobody reviews their own time (hsdg.timesheet_lines_guard says so too).
 */
@Injectable()
export class TimesheetReviewService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
  ) {}

  async inbox(ctx: RlsContext, scope: 'mine' | 'all'): Promise<ApprovalInbox> {
    const emp = me(ctx);
    return this.db.withRlsContext(ctx, async (client) => {
      const reads = await readsTimesheets(client);
      const decides = await decidesTimesheets(client);
      const all = scope === 'all' && reads;
      const now = new Date();
      const { rows } = await client.query<LineRow>(
        `${LINE_SELECT}
          WHERE l.status = 'submitted' AND l.employee_id <> $1
            AND ($2::boolean OR l.approver_employee_id = $1)
          ORDER BY l.submitted_at, l.employee_id, l.work_day, l.created_at
          LIMIT 1000`,
        [emp, all],
      );
      const { rows: recent } = await client.query<LineRow>(
        `${LINE_SELECT}
          WHERE l.reviewed_by_employee_id = $1 AND l.reviewed_at > now() - interval '14 days'
          ORDER BY l.reviewed_at DESC
          LIMIT 60`,
        [emp],
      );
      const reopenRequests: ReopenRequest[] = reads
        ? await reopenRows(
            client,
            `r.employee_id <> $1 AND (r.status = 'pending' OR r.decided_at > now() - interval '30 days')`,
            [emp],
          )
        : [];
      return {
        lines: rows.map((r) => approvalLineOf(r, now, decides || r.approver_employee_id === emp)),
        recent: recent.map((r) => approvalLineOf(r, now)),
        reopenRequests,
        canSeeAll: reads,
        canDecideReopens: decides,
      };
    });
  }

  async review(ctx: RlsContext, input: ReviewLinesInput): Promise<ReviewLinesResult> {
    const emp = me(ctx);
    if (!input.decisions.length) throw new BadRequestException('Choose the lines to decide.');
    if (input.decisions.length > MAX_DECISIONS) {
      throw new BadRequestException(`Decide at most ${MAX_DECISIONS} lines at a time.`);
    }
    return this.db.withRlsContext(ctx, async (client) => {
      const decides = await decidesTimesheets(client);
      const result: ReviewLinesResult = { approved: 0, returned: 0, skipped: [] };
      const days = new Set<string>();
      // employee → day → { returned lines, comments }
      const returnedTo = new Map<
        string,
        Map<string, { dayId: string; n: number; comment: string }>
      >();
      const seen = new Set<string>();
      for (const d of input.decisions) {
        if (seen.has(d.lineId)) continue;
        seen.add(d.lineId);
        const skip = (reason: string): void => {
          result.skipped.push({ lineId: d.lineId, reason });
        };
        const { rows } = await client.query<LineRow>(`${LINE_SELECT} WHERE l.id = $1`, [d.lineId]);
        const r = rows[0];
        if (!r) {
          skip('Not found.');
          continue;
        }
        await client.query(`SELECT 1 FROM hsdg.timesheet_lines WHERE id = $1 FOR UPDATE`, [r.id]);
        if (r.employee_id === emp) {
          skip('Your own time is reviewed by someone else.');
          continue;
        }
        if (r.status !== 'submitted') {
          skip('Not waiting for review any more.');
          continue;
        }
        if (r.approver_employee_id !== emp && !decides) {
          skip('Someone else approves this line.');
          continue;
        }
        const comment = d.comment?.trim() || null;
        if (d.action === 'return') {
          if (!comment || comment.length < 3) {
            skip('Say what to fix (3 characters or more).');
            continue;
          }
          try {
            await client.query(
              `UPDATE hsdg.timesheet_lines
                  SET status = 'returned', reviewed_by_employee_id = $2, reviewed_at = now(),
                      reviewer_comment = $3, return_count = return_count + 1, version = version + 1
                WHERE id = $1`,
              [r.id, emp, comment.slice(0, 1000)],
            );
          } catch (err) {
            throw tsError(err);
          }
          result.returned += 1;
          const m = returnedTo.get(r.employee_id) ?? new Map();
          const x = m.get(r.work_day) ?? { dayId: r.day_id, n: 0, comment };
          x.n += 1;
          m.set(r.work_day, x);
          returnedTo.set(r.employee_id, m);
        } else {
          const writeOff = d.writeOffReason?.trim() || null;
          const convertOrWriteOff =
            r.line_kind === 'one_time' &&
            r.one_time_category === 'client_ad_hoc' &&
            r.billing_class === 'billable';
          if (writeOff) {
            if (writeOff.length < 5) {
              skip('Give the write-off a reason (5 characters or more).');
              continue;
            }
            if (r.billing_class === 'non_chargeable') {
              skip('It is non-chargeable already — approve it as it is.');
              continue;
            }
          } else if (convertOrWriteOff) {
            skip('Client ad hoc work: return it to go on an engagement, or write it off.');
            continue;
          }
          try {
            await client.query(
              `UPDATE hsdg.timesheet_lines
                  SET status = 'approved', reviewed_by_employee_id = $2, reviewed_at = now(),
                      reviewer_comment = $3,
                      written_off = $4::text IS NOT NULL,
                      write_off_reason = $4,
                      billing_class = CASE WHEN $4::text IS NOT NULL THEN 'non_chargeable' ELSE billing_class END,
                      version = version + 1
                WHERE id = $1`,
              [r.id, emp, comment?.slice(0, 1000) ?? null, writeOff?.slice(0, 500) ?? null],
            );
          } catch (err) {
            throw tsError(err);
          }
          result.approved += 1;
        }
        days.add(r.day_id);
        await this.audit.recordWith(client, ctx, {
          action: d.action === 'return' ? 'timesheet.line_returned' : 'timesheet.line_approved',
          objectType: 'timesheet_line',
          objectId: r.id,
          before: { status: r.status, billingClass: r.billing_class },
          after: {
            status: d.action === 'return' ? 'returned' : 'approved',
            comment,
            ...(d.writeOffReason
              ? { writeOffReason: d.writeOffReason.trim(), billingClass: 'non_chargeable' }
              : {}),
          },
        });
      }
      for (const dayId of days) await refreshDayHeader(client, dayId);
      for (const [employeeId, byDay] of returnedTo) {
        for (const [day, x] of byDay) {
          await this.notifications.emitWith(client, ctx, {
            type: NOTIFICATION_TYPE.timesheetReturned,
            recipientEmployeeIds: [employeeId],
            title: `${x.n} timesheet line${x.n === 1 ? '' : 's'} returned for ${day}`,
            body: x.comment,
            objectType: 'timesheet_day',
            objectId: x.dayId,
            dedupKey: `ts_returned:${x.dayId}:${Date.now()}`,
            link: null,
          });
        }
      }
      return result;
    });
  }

  async decideReopen(
    ctx: RlsContext,
    id: string,
    input: DecideReopenInput,
  ): Promise<ReopenRequest> {
    const emp = me(ctx);
    const note = input.note?.trim() || null;
    if (!input.approve && (!note || note.length < 3)) {
      throw new BadRequestException('Say why not (3 characters or more).');
    }
    return this.db.withRlsContext(ctx, async (client) => {
      if (!(await decidesTimesheets(client))) {
        throw new ForbiddenException('A partner decides reopen requests.');
      }
      const { rows } = await client.query<{
        employee_id: string;
        work_day: string;
        status: string;
      }>(
        `SELECT employee_id, work_day::text, status FROM hsdg.timesheet_reopen_requests
          WHERE id = $1 FOR UPDATE`,
        [id],
      );
      const req = rows[0];
      if (!req) throw new NotFoundException('That request was not found.');
      if (req.status !== 'pending')
        throw new BadRequestException('That request is decided already.');
      if (req.employee_id === emp)
        throw new ForbiddenException('Another partner decides your own request.');
      if (input.approve) {
        await client.query(
          `INSERT INTO hsdg.timesheet_days (employee_id, work_day) VALUES ($1, $2::date)
           ON CONFLICT (employee_id, work_day) DO NOTHING`,
          [req.employee_id, req.work_day],
        );
        const { rows: hs } = await client.query<{ id: string }>(
          `UPDATE hsdg.timesheet_days
              SET locked_at = NULL, not_filed = false, reopened_at = now(),
                  reopen_count = reopen_count + 1, version = version + 1
            WHERE employee_id = $1 AND work_day = $2::date
            RETURNING id`,
          [req.employee_id, req.work_day],
        );
        const dayId = hs[0]!.id;
        // Back to draft, except time already on an invoice.
        await client.query(
          `UPDATE hsdg.timesheet_lines l
              SET status = 'draft', version = version + 1
            WHERE l.day_id = $1 AND l.status IN ('submitted', 'approved')
              AND NOT EXISTS (SELECT 1 FROM hsdg.time_billings tb
                               WHERE tb.time_entry_id = l.time_entry_id AND tb.released_at IS NULL)`,
          [dayId],
        );
        await refreshDayHeader(client, dayId);
      }
      try {
        await client.query(
          `UPDATE hsdg.timesheet_reopen_requests
              SET status = $2, decided_by_employee_id = $3, decided_at = now(), decision_note = $4
            WHERE id = $1`,
          [id, input.approve ? 'approved' : 'rejected', emp, note],
        );
      } catch (err) {
        throw translatePgError(err, { check: 'That is not a valid decision.' });
      }
      await this.audit.recordWith(client, ctx, {
        action: input.approve ? 'timesheet.reopen_approved' : 'timesheet.reopen_rejected',
        objectType: 'timesheet_reopen_request',
        objectId: id,
        after: { day: req.work_day, employeeId: req.employee_id, note },
      });
      await this.notifications.emitWith(client, ctx, {
        type: NOTIFICATION_TYPE.timesheetReopenDecided,
        recipientEmployeeIds: [req.employee_id],
        title: input.approve
          ? `${req.work_day} is open again — change it and submit`
          : `Your request to reopen ${req.work_day} was declined`,
        body: note,
        objectType: 'timesheet_day',
        dedupKey: `ts_reopen_decided:${id}`,
        link: null,
      });
      const out = await reopenRows(client, 'r.id = $1', [id]);
      return out[0]!;
    });
  }

  // ── Budgets ─────────────────────────────────────────────────────────────

  async budget(ctx: RlsContext, engagementId: string): Promise<EngagementBudget> {
    return this.db.withRlsContext(ctx, (client) => this.budgetWith(client, engagementId));
  }

  /** The budget view, on the caller's transaction (also after a template is applied). */
  async budgetWith(client: PoolClient, engagementId: string): Promise<EngagementBudget> {
    const { rows: e } = await client.query<{
      budget_minutes: number | null;
      can_edit: boolean;
      service_id: string | null;
      start_date: string | null;
    }>(
      `SELECT budget_minutes, service_id, planned_start_date::text AS start_date,
              (hsdg.is_engagement_lead(id) OR hsdg.ctx_decides_timesheets()) AS can_edit
         FROM hsdg.engagements WHERE id = $1`,
      [engagementId],
    );
    const eng = e[0];
    if (!eng) throw new NotFoundException('That engagement was not found.');
    const settings = await loadSettings(client);
    const { rows: tasks } = await client.query<{
      id: string;
      title: string;
      assignee_name: string | null;
      status: string;
      due_date: string | null;
      activity_code: string | null;
      budget_minutes: number | null;
    }>(
      `SELECT t.id, t.title, hsdg.ts_name(t.assigned_to_employee_id) AS assignee_name, t.status,
              t.due_date::text, t.activity_code, t.budget_minutes
         FROM hsdg.tasks t
        WHERE t.engagement_id = $1 AND t.status <> 'cancelled'
        ORDER BY t.due_date NULLS LAST, t.title
        LIMIT 300`,
      [engagementId],
    );
    const use = await budgetUse(
      client,
      tasks.map((t) => t.id),
      [engagementId],
    );
    const eu = use.get(`engagement:${engagementId}`) ?? { approved: 0, pending: 0 };
    return {
      engagementId,
      serviceId: eng.service_id,
      startDate: eng.start_date,
      budgetMinutes: eng.budget_minutes,
      approvedMinutes: eu.approved,
      pendingMinutes: eu.pending,
      level: budgetLevel(eu.approved + eu.pending, eng.budget_minutes, settings.budgetWarnPct),
      canEdit: eng.can_edit,
      tasks: tasks.map((t) => {
        const u = use.get(`task:${t.id}`) ?? { approved: 0, pending: 0 };
        return {
          taskId: t.id,
          title: t.title,
          assigneeName: t.assignee_name,
          status: t.status,
          dueDate: t.due_date,
          activityCode: t.activity_code,
          budgetMinutes: t.budget_minutes,
          approvedMinutes: u.approved,
          pendingMinutes: u.pending,
          level: budgetLevel(u.approved + u.pending, t.budget_minutes, settings.budgetWarnPct),
        };
      }),
    };
  }

  async setBudget(
    ctx: RlsContext,
    engagementId: string,
    taskId: string | null,
    input: SetBudgetInput,
  ): Promise<EngagementBudget> {
    const hours = input.budgetHours;
    if (
      hours !== null &&
      (!Number.isFinite(hours) || hours < 0 || hours > (taskId ? 10_000 : 100_000))
    ) {
      throw new BadRequestException(
        `Give the budget in hours, up to ${taskId ? '10,000' : '1,00,000'}.`,
      );
    }
    const minutes = hours === null ? null : Math.round(hours * 4) * 15;
    return this.db.withRlsContext(ctx, async (client) => {
      if (input.activityCode) {
        const a = await client.query(
          `SELECT 1 FROM hsdg.timesheet_activity_codes WHERE code = $1 AND active AND applies_to <> 'one_time'`,
          [input.activityCode],
        );
        if (!a.rows.length) throw new BadRequestException('Choose an activity from the list.');
      }
      try {
        await client.query(`SELECT hsdg.timesheet_set_budget($1, $2, $3, $4, $5)`, [
          engagementId,
          taskId,
          minutes,
          input.activityCode ?? null,
          input.activityCode !== undefined,
        ]);
      } catch (err) {
        const e = err as { code?: string; message?: string };
        if (e.code === '42501') throw new ForbiddenException(e.message);
        if (e.code === '22023') throw new BadRequestException(e.message);
        throw translatePgError(err, { check: 'That budget is out of range.' });
      }
      await this.audit.recordWith(client, ctx, {
        action: 'timesheet.budget_set',
        objectType: taskId ? 'task' : 'engagement',
        objectId: taskId ?? engagementId,
        after: {
          minutes,
          activityCode: input.activityCode,
          hours: minutes === null ? null : hoursText(minutes),
        },
      });
      return this.budgetWith(client, engagementId);
    });
  }
}
