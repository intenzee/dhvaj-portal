import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { PoolClient } from 'pg';
import {
  NOTIFICATION_TYPE,
  addDays,
  budgetLevel,
  dayChecks,
  hoursText,
  lineBlocks,
  roundToQuarter,
  weekStartOf,
  type ActivityCode,
  type AddTimesheetLineInput,
  type ConvertLineInput,
  type CopyDayInput,
  type CreateOneTimeTaskInput,
  type MyTaskItem,
  type OneTimeCategory,
  type OneTimeTask,
  type PickTimesheetEngagement,
  type PickTimesheetTask,
  type RequestReopenInput,
  type ReopenRequest,
  type SaveWeekCellInput,
  type SubmitDayInput,
  type TimesheetAutoLine,
  type TimesheetCheck,
  type TimesheetDayView,
  type TimesheetSettings,
  type UpdateTimesheetLineInput,
  type WeekGrid,
  type WeekGridRow,
  type WorkLocation,
} from '@hsdg/contracts';
import { DatabaseService } from '../../database/database.service';
import type { RlsContext } from '../../database/rls-context';
import { AuditService } from '../audit/audit.service';
import { NotificationsService } from '../notifications/notifications.service';
import { translatePgError } from '../../common/errors/pg-error.util';
import { notLinkedToEmployee } from '../../common/errors/staff-link.messages';
import {
  CLOSED_ENGAGEMENT,
  HEADER_COLUMNS,
  LINE_SELECT,
  activityForEntry,
  approverFor,
  classFor,
  dayKindOf,
  editability,
  refreshDayHeader,
  engagementFacts,
  internalCategoryFor,
  istToday,
  lineOf,
  loadActivities,
  loadCalendar,
  loadPerson,
  loadSettings,
  requireActivity,
  statusOfDay,
  weekDays,
  windowFor,
  type DayKind,
  type HeaderRow,
  type LineRow,
  type PersonRowFull,
} from './timesheet.repo';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export function requireTsDay(day: string): string {
  if (!DAY.test(day) || Number.isNaN(Date.parse(`${day}T00:00:00Z`))) {
    throw new BadRequestException('Give the day as YYYY-MM-DD.');
  }
  return day;
}

export function me(ctx: RlsContext): string {
  if (!ctx.employeeId) throw new ForbiddenException(notLinkedToEmployee('keep a timesheet'));
  return ctx.employeeId;
}

export function tsError(err: unknown): Error {
  return translatePgError(err, {
    foreignKey: 'That line is billed, or its task or engagement has gone; it stays as it is.',
    check: 'That is not a valid line.',
    forbidden: 'You cannot log time there.',
    uniqueDefault: 'That is already on your timesheet.',
  });
}

interface Loaded {
  settings: TimesheetSettings;
  activities: Map<string, ActivityCode>;
  person: PersonRowFull;
}

/**
 * The timesheet, employee side (see packages/contracts/src/timesheet.ts):
 * the day, its lines, submitting, copying, the week grid, My Tasks, one-time
 * tasks and reopen requests. Every line writes through to the time the rest
 * of the portal reads; the billing flag on it follows the line's review.
 */
@Injectable()
export class TimesheetService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
  ) {}

  private async load(client: PoolClient, employeeId: string): Promise<Loaded> {
    // One client: one query at a time.
    const settings = await loadSettings(client);
    const activities = await loadActivities(client);
    const person = await loadPerson(client, employeeId);
    if (!person) throw new NotFoundException('That person is not one whose timesheet you see.');
    return { settings, activities, person };
  }

  private async header(
    client: PoolClient,
    employeeId: string,
    day: string,
    lock = false,
  ): Promise<HeaderRow | null> {
    const { rows } = await client.query<HeaderRow>(
      `SELECT ${HEADER_COLUMNS} FROM hsdg.timesheet_days
        WHERE employee_id = $1 AND work_day = $2::date ${lock ? 'FOR UPDATE' : ''}`,
      [employeeId, day],
    );
    return rows[0] ?? null;
  }

  private async ensureHeader(
    client: PoolClient,
    employeeId: string,
    day: string,
  ): Promise<HeaderRow> {
    await client.query(
      `INSERT INTO hsdg.timesheet_days (employee_id, work_day) VALUES ($1, $2::date)
       ON CONFLICT (employee_id, work_day) DO NOTHING`,
      [employeeId, day],
    );
    const h = await this.header(client, employeeId, day, true);
    if (!h) throw new NotFoundException('The day could not be opened.');
    return h;
  }

  private async lines(client: PoolClient, where: string, params: unknown[]): Promise<LineRow[]> {
    const { rows } = await client.query<LineRow>(
      `${LINE_SELECT} WHERE ${where} ORDER BY l.created_at, l.id`,
      params,
    );
    return rows;
  }

  private async dayKind(client: PoolClient, l: Loaded, day: string): Promise<DayKind> {
    const cal = await loadCalendar(client, day, day, [l.person.id]);
    return dayKindOf(day, l.person, cal, l.settings);
  }

  /** The time a person logged on a day before (or beside) the sheet, taken in as lines. */
  private async adopt(client: PoolClient, l: Loaded, day: string): Promise<void> {
    const emp = l.person.id;
    const { rows: entries } = await client.query<{
      id: string;
      engagement_id: string;
      task_id: string | null;
      entry_kind: string;
      category: string | null;
      source: 'auto' | 'manual';
      seconds: number;
      work_location: WorkLocation | null;
      note: string | null;
      task_activity: string | null;
      billed: boolean;
    }>(
      `SELECT te.id, te.engagement_id, te.task_id, te.entry_kind, te.category, te.source,
              COALESCE((SELECT a.duration_seconds FROM hsdg.engagement_time_entries a
                         WHERE a.adjusts_entry_id = te.id AND a.adjustment_status = 'approved'
                         ORDER BY a.created_at DESC LIMIT 1), te.duration_seconds) AS seconds,
              te.work_location, te.note, t.activity_code AS task_activity,
              EXISTS (SELECT 1 FROM hsdg.time_billings tb
                       WHERE tb.time_entry_id = te.id AND tb.released_at IS NULL) AS billed
         FROM hsdg.engagement_time_entries te
         LEFT JOIN hsdg.tasks t ON t.id = te.task_id
        WHERE te.employee_id = $1 AND te.adjusts_entry_id IS NULL AND te.ended_at IS NOT NULL
          AND (te.started_at AT TIME ZONE 'Asia/Kolkata')::date = $2::date
          AND NOT EXISTS (SELECT 1 FROM hsdg.timesheet_lines x WHERE x.time_entry_id = te.id)`,
      [emp, day],
    );
    const { rows: internal } = await client.query<{
      id: string;
      category: string;
      minutes: number;
      work_location: WorkLocation;
      note: string | null;
    }>(
      `SELECT i.id, i.category, i.minutes, i.work_location, i.note
         FROM hsdg.internal_time_entries i
        WHERE i.employee_id = $1 AND i.work_day = $2::date
          AND NOT EXISTS (SELECT 1 FROM hsdg.timesheet_lines x WHERE x.internal_entry_id = i.id)`,
      [emp, day],
    );
    if (entries.length === 0 && internal.length === 0) return;
    const h = await this.ensureHeader(client, emp, day);
    for (const e of entries) {
      const eng = await engagementFacts(client, e.engagement_id);
      if (!eng) continue;
      let code = activityForEntry(e);
      const act = l.activities.get(code);
      if (!act || act.appliesTo === 'one_time') code = 'fieldwork';
      const activity = l.activities.get(code)!;
      const cls = classFor({ kind: 'engagement', billingModel: eng.billing_model, activity });
      await client.query(
        `INSERT INTO hsdg.timesheet_lines
           (day_id, employee_id, work_day, line_kind, engagement_id, task_id, activity_code,
            minutes, location, note, derived_class, billing_class, status, approver_employee_id,
            source, time_entry_id, reviewed_at, reviewer_comment)
         VALUES ($1, $2, $3::date, 'engagement', $4, $5, $6, $7, $8, $9, $10, $10, $11, $12, $13,
                 $14, $15, $16)
         ON CONFLICT (time_entry_id) DO NOTHING`,
        [
          h.id,
          emp,
          day,
          e.engagement_id,
          e.task_id,
          code,
          Math.min(720, roundToQuarter(Number(e.seconds) / 60)),
          e.work_location ?? 'office',
          e.note,
          cls,
          // Billed already: it stays approved as it is.
          e.billed ? 'approved' : 'draft',
          approverFor({ employeeId: emp, reportsTo: l.person.reports_to_id, engagement: eng }),
          e.source === 'auto' ? 'clock' : 'adopted',
          e.id,
          e.billed ? new Date() : null,
          e.billed ? 'Billed before the timesheet.' : null,
        ],
      );
    }
    for (const i of internal) {
      await client.query(
        `INSERT INTO hsdg.timesheet_lines
           (day_id, employee_id, work_day, line_kind, firm_category, activity_code, minutes,
            location, note, derived_class, billing_class, status, approver_employee_id, source,
            internal_entry_id)
         VALUES ($1, $2, $3::date, 'one_time', $4, $5, $6, $7, $8, 'non_chargeable',
                 'non_chargeable', 'draft', $9, 'adopted', $10)
         ON CONFLICT (internal_entry_id) DO NOTHING`,
        [
          h.id,
          emp,
          day,
          i.category,
          i.category === 'training'
            ? 'training'
            : i.category === 'admin'
              ? 'admin'
              : i.category === 'travel'
                ? 'travel'
                : 'internal',
          Math.min(720, roundToQuarter(i.minutes)),
          i.work_location,
          i.note,
          approverFor({ employeeId: emp, reportsTo: l.person.reports_to_id }),
          i.id,
        ],
      );
    }
    await refreshDayHeader(client, h.id);
  }

  private async clockRunning(client: PoolClient, emp: string, day: string): Promise<boolean> {
    const { rows } = await client.query(
      `SELECT 1 FROM hsdg.engagement_time_entries
        WHERE employee_id = $1 AND ended_at IS NULL
          AND (started_at AT TIME ZONE 'Asia/Kolkata')::date = $2::date LIMIT 1`,
      [emp, day],
    );
    return rows.length > 0;
  }

  // ── The day ─────────────────────────────────────────────────────────────

  async day(ctx: RlsContext, day: string, employeeId?: string): Promise<TimesheetDayView> {
    const own = me(ctx);
    requireTsDay(day);
    const emp = employeeId ?? own;
    return this.db.withRlsContext(ctx, async (client) => {
      const l = await this.load(client, emp);
      return this.viewWith(client, l, day, emp === own);
    });
  }

  private async viewWith(
    client: PoolClient,
    l: Loaded,
    day: string,
    own: boolean,
    now: Date = new Date(),
  ): Promise<TimesheetDayView> {
    const today = istToday(now);
    const kind = await this.dayKind(client, l, day);
    let header = await this.header(client, l.person.id, day);
    let e = editability({ day, today, now, settings: l.settings, kind, header });
    if (own && e.editable) {
      await this.adopt(client, l, day);
      header = await this.header(client, l.person.id, day);
      e = editability({ day, today, now, settings: l.settings, kind, header });
    }
    const rows = await this.lines(client, 'l.employee_id = $1 AND l.work_day = $2::date', [
      l.person.id,
      day,
    ]);
    const editable = own && e.editable;
    const lines = rows.map((r) => lineOf(r, editable));
    const autoLines = autoLinesFor(kind, l.settings.standardMinutes);
    const autoMinutes = autoLines.reduce((s, a) => s + a.minutes, 0);
    const clockRunning = own ? await this.clockRunning(client, l.person.id, day) : false;
    let blocks: TimesheetCheck[] = [];
    let warnings: TimesheetCheck[] = [];
    if (editable) {
      const checks = dayChecks({
        day,
        today,
        lines: rows
          .filter(
            (r) =>
              r.status === 'draft' ||
              r.status === 'returned' ||
              r.status === 'submitted' ||
              r.status === 'approved',
          )
          .map((r) => ({
            id: r.id,
            minutes: r.minutes,
            note: r.note,
            taskKey: `${r.line_kind}:${r.task_id ?? r.one_time_task_id ?? r.engagement_id ?? r.firm_category}:${r.activity_code}`,
            closed: lineClosed(r),
            billableOnInternal:
              r.line_kind === 'one_time' &&
              r.billing_class === 'billable' &&
              r.one_time_category !== 'client_ad_hoc',
          })),
        autoMinutes,
        standardMinutes: l.settings.standardMinutes,
        maxDayMinutes: l.settings.maxDayMinutes,
        longDayMinutes: l.settings.longDayMinutes,
        minNoteChars: l.settings.minNoteChars,
        nonWorkingDay: !!kind.holiday || kind.weeklyOff || kind.leave === 'full',
        shortfallReason: header?.shortfall_reason,
        longDayNote: header?.long_day_note,
        clockRunning,
      });
      blocks = checks.blocks;
      warnings = [...checks.warnings, ...(await this.budgetWarnings(client, rows, l.settings))];
    }
    const pending = own
      ? await client.query(
          `SELECT 1 FROM hsdg.timesheet_reopen_requests
            WHERE employee_id = $1 AND work_day = $2::date AND status = 'pending'`,
          [l.person.id, day],
        )
      : { rows: [] };
    return {
      employeeId: l.person.id,
      employeeName: l.person.full_name,
      day,
      status: statusOfDay({
        day,
        today,
        now,
        settings: l.settings,
        kind,
        header,
        lineCount: rows.length,
      }),
      dayType: kind.holiday
        ? 'holiday'
        : kind.leave === 'full'
          ? 'leave'
          : kind.leave === 'half'
            ? 'half_leave'
            : kind.weeklyOff
              ? 'weekly_off'
              : 'working',
      holidayName: kind.holiday,
      standardMinutes: l.settings.standardMinutes,
      totalMinutes: lines.reduce((s, x) => s + x.minutes, 0) + autoMinutes,
      lines,
      autoLines,
      shortfallReason: header?.shortfall_reason ?? null,
      longDayNote: header?.long_day_note ?? null,
      submittedAt: header?.submitted_at?.toISOString() ?? null,
      approvedAt: header?.approved_at?.toISOString() ?? null,
      lockedAt: header?.locked_at?.toISOString() ?? null,
      reopenedAt: header?.reopened_at?.toISOString() ?? null,
      editable,
      lockedReason: own ? e.reason : 'Another person’s timesheet — read only.',
      canRequestReopen: own && e.canRequestReopen && pending.rows.length === 0,
      pendingReopen: pending.rows.length > 0,
      blocks,
      warnings,
      clockRunning,
    };
  }

  /** "Task X is at 85% of its 10h budget." for the tasks and engagements on the day. */
  private async budgetWarnings(
    client: PoolClient,
    rows: LineRow[],
    settings: TimesheetSettings,
  ): Promise<TimesheetCheck[]> {
    const taskIds = [...new Set(rows.map((r) => r.task_id).filter((x): x is string => !!x))];
    const engIds = [...new Set(rows.map((r) => r.engagement_id).filter((x): x is string => !!x))];
    if (!taskIds.length && !engIds.length) return [];
    const use = await budgetUse(client, taskIds, engIds);
    const { rows: budgets } = await client.query<{
      kind: string;
      id: string;
      label: string;
      budget: number | null;
    }>(
      `SELECT 'task' AS kind, id, title AS label, budget_minutes AS budget FROM hsdg.tasks
        WHERE id = ANY ($1::uuid[]) AND budget_minutes IS NOT NULL
       UNION ALL
       SELECT 'engagement', id, engagement_code, budget_minutes FROM hsdg.engagements
        WHERE id = ANY ($2::uuid[]) AND budget_minutes IS NOT NULL`,
      [taskIds, engIds],
    );
    const out: TimesheetCheck[] = [];
    for (const b of budgets) {
      const u = use.get(`${b.kind}:${b.id}`);
      const used = (u?.approved ?? 0) + (u?.pending ?? 0);
      const level = budgetLevel(used, b.budget, settings.budgetWarnPct);
      if (level === 'warn' || level === 'over') {
        const pct = Math.round((used / (b.budget || 1)) * 100);
        out.push({
          code: `budget_${b.kind}_${level}`,
          message: `${b.kind === 'task' ? 'Task' : 'Engagement'} “${b.label}” is at ${pct}% of its ${hoursText(b.budget ?? 0)} budget.`,
        });
      }
    }
    return out;
  }

  // ── Lines ───────────────────────────────────────────────────────────────

  private async requireOpenDay(
    client: PoolClient,
    l: Loaded,
    day: string,
  ): Promise<{ header: HeaderRow; kind: DayKind }> {
    const now = new Date();
    const kind = await this.dayKind(client, l, day);
    const existing = await this.header(client, l.person.id, day, true);
    const e = editability({
      day,
      today: istToday(now),
      now,
      settings: l.settings,
      kind,
      header: existing,
    });
    if (!e.editable) throw new BadRequestException(e.reason ?? 'This day cannot be changed.');
    const header = existing ?? (await this.ensureHeader(client, l.person.id, day));
    return { header, kind };
  }

  async addLine(
    ctx: RlsContext,
    day: string,
    input: AddTimesheetLineInput,
  ): Promise<TimesheetDayView> {
    const emp = me(ctx);
    requireTsDay(day);
    return this.db.withRlsContext(ctx, async (client) => {
      const l = await this.load(client, emp);
      await this.addLineWith(client, ctx, l, day, input);
      return this.viewWith(client, l, day, true);
    });
  }

  private async addLineWith(
    client: PoolClient,
    ctx: RlsContext,
    l: Loaded,
    day: string,
    input: AddTimesheetLineInput,
  ): Promise<string> {
    const emp = l.person.id;
    const problems = lineBlocks({
      minutes: input.minutes,
      note: input.note,
      minNoteChars: l.settings.minNoteChars,
    });
    if (problems.length) throw new BadRequestException(problems.map((p) => p.message).join(' '));
    const { header, kind } = await this.requireOpenDay(client, l, day);
    const activity = requireActivity(l.activities, input.activityCode, input.kind);
    const note = input.note.trim();
    const compOff = !!kind.holiday || kind.weeklyOff || kind.leave === 'full';

    // Merge into the same task's line (the "same task twice" prompt said yes).
    if (input.merge) {
      const same = await client.query<{
        id: string;
        minutes: number;
        version: number;
        source: string;
      }>(
        `SELECT id, minutes, version, source FROM hsdg.timesheet_lines
          WHERE day_id = $1 AND status IN ('draft', 'returned') AND activity_code = $2
            AND line_kind = $3 AND engagement_id IS NOT DISTINCT FROM $4
            AND task_id IS NOT DISTINCT FROM $5 AND one_time_task_id IS NOT DISTINCT FROM $6
            AND source <> 'clock'
          LIMIT 1`,
        [
          header.id,
          activity.code,
          input.kind,
          input.kind === 'engagement' ? (input.engagementId ?? null) : null,
          input.kind === 'engagement' ? (input.taskId ?? null) : null,
          input.kind === 'one_time' ? (input.oneTimeTaskId ?? null) : null,
        ],
      );
      const hit = same.rows[0];
      if (hit) {
        await this.updateLineWith(client, ctx, l, hit.id, {
          minutes: hit.minutes + input.minutes,
          note,
          version: hit.version,
        });
        return hit.id;
      }
    }

    await this.requireRoom(client, l, header.id, input.minutes);
    let lineId: string;
    if (input.kind === 'engagement') {
      if (!input.engagementId) throw new BadRequestException('Choose the engagement.');
      const eng = await engagementFacts(client, input.engagementId);
      if (!eng) throw new NotFoundException('That engagement was not found.');
      if (CLOSED_ENGAGEMENT.includes(eng.status)) {
        throw new BadRequestException('That engagement is closed; time cannot be logged on it.');
      }
      let serviceId: string | null = null;
      if (input.taskId) {
        const t = await client.query<{
          engagement_id: string;
          status: string;
          engagement_service_id: string | null;
        }>(`SELECT engagement_id, status, engagement_service_id FROM hsdg.tasks WHERE id = $1`, [
          input.taskId,
        ]);
        const task = t.rows[0];
        if (!task || task.engagement_id !== input.engagementId) {
          throw new BadRequestException('That task is not on this engagement.');
        }
        if (task.status === 'done' || task.status === 'cancelled') {
          throw new BadRequestException('That task is finished; time cannot be logged on it.');
        }
        serviceId = task.engagement_service_id;
      }
      const onTeam = await client.query<{ ok: boolean }>(
        `SELECT (e.engagement_partner_id = $2 OR e.engagement_manager_id = $2
                 OR EXISTS (SELECT 1 FROM hsdg.engagement_team tm
                             WHERE tm.engagement_id = e.id AND tm.employee_id = $2)
                 OR EXISTS (SELECT 1 FROM hsdg.tasks t
                             WHERE t.engagement_id = e.id AND t.assigned_to_employee_id = $2)) AS ok
           FROM hsdg.engagements e WHERE e.id = $1`,
        [input.engagementId, emp],
      );
      const unplanned = !onTeam.rows[0]?.ok;
      const cls = classFor({ kind: 'engagement', billingModel: eng.billing_model, activity });
      const { startedAt, endedAt } = windowFor(day, input.minutes);
      try {
        const te = await client.query<{ id: string }>(
          `INSERT INTO hsdg.engagement_time_entries
             (engagement_id, employee_id, engagement_service_id, task_id, entry_kind, source,
              is_billable, started_at, ended_at, duration_seconds, note, stopped_reason, work_location)
           VALUES ($1, $2, $3, $4, 'work', 'manual', false, $5, $6, $7, $8, 'manual', $9)
           RETURNING id`,
          [
            input.engagementId,
            emp,
            serviceId,
            input.taskId ?? null,
            startedAt.toISOString(),
            endedAt.toISOString(),
            input.minutes * 60,
            note.slice(0, 2000),
            input.location,
          ],
        );
        const ins = await client.query<{ id: string }>(
          `INSERT INTO hsdg.timesheet_lines
             (day_id, employee_id, work_day, line_kind, engagement_id, task_id, activity_code,
              minutes, location, note, derived_class, billing_class, approver_employee_id,
              source, time_entry_id, unplanned, comp_off)
           VALUES ($1, $2, $3::date, 'engagement', $4, $5, $6, $7, $8, $9, $10, $10, $11,
                   'manual', $12, $13, $14)
           RETURNING id`,
          [
            header.id,
            emp,
            day,
            input.engagementId,
            input.taskId ?? null,
            activity.code,
            input.minutes,
            input.location,
            note,
            cls,
            approverFor({ employeeId: emp, reportsTo: l.person.reports_to_id, engagement: eng }),
            te.rows[0]!.id,
            unplanned,
            compOff,
          ],
        );
        lineId = ins.rows[0]!.id;
      } catch (err) {
        throw tsError(err);
      }
      if (unplanned) await this.tellUnplanned(client, ctx, l, input.engagementId, eng);
    } else {
      if (!input.oneTimeTaskId) throw new BadRequestException('Choose the one-time task.');
      const ot = await client.query<{
        title: string;
        category: OneTimeCategory;
        entity_id: string | null;
        approver_employee_id: string | null;
        status: string;
        employee_id: string;
      }>(
        `SELECT title, category, entity_id, approver_employee_id, status, employee_id
           FROM hsdg.one_time_tasks WHERE id = $1`,
        [input.oneTimeTaskId],
      );
      const task = ot.rows[0];
      if (!task || task.employee_id !== emp)
        throw new NotFoundException('That one-time task was not found.');
      if (task.status !== 'open') throw new BadRequestException('That one-time task is closed.');
      const cls = classFor({
        kind: 'one_time',
        activity,
        oneTimeCategory: task.category,
        hasClient: !!task.entity_id,
      });
      try {
        const ie = await client.query<{ id: string }>(
          `INSERT INTO hsdg.internal_time_entries
             (employee_id, work_day, minutes, category, work_location, note, title)
           VALUES ($1, $2::date, $3, $4, $5, $6, $7) RETURNING id`,
          [
            emp,
            day,
            input.minutes,
            internalCategoryFor(task.category, activity.code),
            input.location,
            note.slice(0, 500),
            task.title.slice(0, 200),
          ],
        );
        const ins = await client.query<{ id: string }>(
          `INSERT INTO hsdg.timesheet_lines
             (day_id, employee_id, work_day, line_kind, one_time_task_id, activity_code, minutes,
              location, note, derived_class, billing_class, approver_employee_id, source,
              internal_entry_id, comp_off)
           VALUES ($1, $2, $3::date, 'one_time', $4, $5, $6, $7, $8, $9, $9, $10, 'manual', $11, $12)
           RETURNING id`,
          [
            header.id,
            emp,
            day,
            input.oneTimeTaskId,
            activity.code,
            input.minutes,
            input.location,
            note,
            cls,
            approverFor({
              employeeId: emp,
              reportsTo: l.person.reports_to_id,
              oneTimeApprover: task.approver_employee_id,
            }),
            ie.rows[0]!.id,
            compOff,
          ],
        );
        lineId = ins.rows[0]!.id;
      } catch (err) {
        throw tsError(err);
      }
    }
    await refreshDayHeader(client, header.id);
    await this.audit.recordWith(client, ctx, {
      action: 'timesheet.line_added',
      objectType: 'timesheet_line',
      objectId: lineId,
      after: { day, ...input, note },
    });
    await this.budgetAlerts(client, ctx, l, lineId);
    return lineId;
  }

  /** The day's total after adding `adding` minutes stays within the day's most. */
  private async requireRoom(
    client: PoolClient,
    l: Loaded,
    dayId: string,
    adding: number,
  ): Promise<void> {
    const { rows } = await client.query<{ total: number }>(
      `SELECT COALESCE(sum(minutes), 0)::int AS total FROM hsdg.timesheet_lines WHERE day_id = $1`,
      [dayId],
    );
    const total = rows[0]?.total ?? 0;
    if (total + adding > l.settings.maxDayMinutes) {
      throw new BadRequestException(
        `A day holds at most ${hoursText(l.settings.maxDayMinutes)}; ${hoursText(total)} is on it already.`,
      );
    }
  }

  async updateLine(
    ctx: RlsContext,
    id: string,
    input: UpdateTimesheetLineInput,
  ): Promise<TimesheetDayView> {
    const emp = me(ctx);
    return this.db.withRlsContext(ctx, async (client) => {
      const l = await this.load(client, emp);
      const day = await this.updateLineWith(client, ctx, l, id, input);
      return this.viewWith(client, l, day, true);
    });
  }

  private async updateLineWith(
    client: PoolClient,
    ctx: RlsContext,
    l: Loaded,
    id: string,
    input: UpdateTimesheetLineInput,
  ): Promise<string> {
    const rows = await this.lines(client, 'l.id = $1 AND l.employee_id = $2', [id, l.person.id]);
    const row = rows[0];
    if (!row) throw new NotFoundException('That line was not found.');
    await client.query(`SELECT 1 FROM hsdg.timesheet_lines WHERE id = $1 FOR UPDATE`, [id]);
    if (row.version !== input.version) {
      throw new ConflictException('This line changed since you opened it — reload and try again.');
    }
    if (row.status !== 'draft' && row.status !== 'returned') {
      throw new BadRequestException('Only a draft or returned line can be changed.');
    }
    if (row.billed)
      throw new BadRequestException('This time is billed already; it stays as it is.');
    const { header } = await this.requireOpenDay(client, l, row.work_day);
    const minutes = input.minutes ?? row.minutes;
    const note = input.note !== undefined ? input.note.trim() : (row.note ?? '');
    if (input.minutes !== undefined && row.source === 'clock' && input.minutes !== row.minutes) {
      throw new BadRequestException(
        'A task clock’s hours are corrected from the task’s Activity → Time. Here you can change the activity, place and note.',
      );
    }
    const problems = lineBlocks({ minutes, note, minNoteChars: l.settings.minNoteChars });
    if (problems.length) throw new BadRequestException(problems.map((p) => p.message).join(' '));
    if (input.minutes !== undefined)
      await this.requireRoom(client, l, header.id, minutes - row.minutes);
    const activity = input.activityCode
      ? requireActivity(l.activities, input.activityCode, row.line_kind)
      : l.activities.get(row.activity_code)!;
    let derived = row.derived_class;
    if (input.activityCode && input.activityCode !== row.activity_code) {
      if (row.line_kind === 'engagement') {
        const eng = await engagementFacts(client, row.engagement_id!);
        derived = classFor({
          kind: 'engagement',
          billingModel: eng?.billing_model ?? null,
          activity,
        });
      } else {
        derived = classFor({
          kind: 'one_time',
          activity,
          oneTimeCategory: row.one_time_category,
          hasClient: !!row.client_name,
        });
      }
    }
    const location = input.location ?? row.location;
    try {
      await client.query(
        `UPDATE hsdg.timesheet_lines
            SET minutes = $2, note = $3, location = $4, activity_code = $5, derived_class = $6,
                billing_class = CASE WHEN written_off THEN billing_class ELSE $6 END,
                version = version + 1
          WHERE id = $1`,
        [id, minutes, note, location, activity.code, derived],
      );
      if (row.time_entry_id) {
        if (row.source === 'clock') {
          await client.query(
            `UPDATE hsdg.engagement_time_entries SET work_location = $2 WHERE id = $1`,
            [row.time_entry_id, location],
          );
        } else {
          await client.query(
            `UPDATE hsdg.engagement_time_entries
                SET duration_seconds = $2, ended_at = started_at + make_interval(secs => $2::integer),
                    note = $3, work_location = $4, version = version + 1
              WHERE id = $1`,
            [row.time_entry_id, minutes * 60, note.slice(0, 2000), location],
          );
        }
      }
      if (row.internal_entry_id) {
        await client.query(
          `UPDATE hsdg.internal_time_entries
              SET minutes = $2, note = $3, work_location = $4, category = $5
            WHERE id = $1`,
          [
            row.internal_entry_id,
            minutes,
            note.slice(0, 500),
            location,
            row.firm_category ?? internalCategoryFor(row.one_time_category, activity.code),
          ],
        );
      }
    } catch (err) {
      throw tsError(err);
    }
    await refreshDayHeader(client, header.id);
    await this.audit.recordWith(client, ctx, {
      action: 'timesheet.line_changed',
      objectType: 'timesheet_line',
      objectId: id,
      before: {
        minutes: row.minutes,
        note: row.note,
        location: row.location,
        activityCode: row.activity_code,
      },
      after: { minutes, note, location, activityCode: activity.code },
    });
    await this.budgetAlerts(client, ctx, l, id);
    return row.work_day;
  }

  async deleteLine(ctx: RlsContext, id: string): Promise<TimesheetDayView> {
    const emp = me(ctx);
    return this.db.withRlsContext(ctx, async (client) => {
      const l = await this.load(client, emp);
      const day = await this.deleteLineWith(client, ctx, l, id);
      return this.viewWith(client, l, day, true);
    });
  }

  private async deleteLineWith(
    client: PoolClient,
    ctx: RlsContext,
    l: Loaded,
    id: string,
  ): Promise<string> {
    const rows = await this.lines(client, 'l.id = $1 AND l.employee_id = $2', [id, l.person.id]);
    const row = rows[0];
    if (!row) throw new NotFoundException('That line was not found.');
    if (row.status !== 'draft' && row.status !== 'returned') {
      throw new BadRequestException('Only a draft or returned line can be taken out.');
    }
    if (row.source === 'clock') {
      throw new BadRequestException(
        'A task clock’s time is corrected from the task’s Activity → Time; the line follows it.',
      );
    }
    if (row.billed)
      throw new BadRequestException('This time is billed already; it stays as it is.');
    const { header } = await this.requireOpenDay(client, l, row.work_day);
    try {
      // The line goes with its time row (ON DELETE CASCADE).
      if (row.time_entry_id) {
        const r = await client.query(`DELETE FROM hsdg.engagement_time_entries WHERE id = $1`, [
          row.time_entry_id,
        ]);
        if (!r.rowCount) throw new BadRequestException('This line cannot be taken out.');
      } else if (row.internal_entry_id) {
        await client.query(`DELETE FROM hsdg.internal_time_entries WHERE id = $1`, [
          row.internal_entry_id,
        ]);
      }
      await client.query(`DELETE FROM hsdg.timesheet_lines WHERE id = $1`, [id]);
    } catch (err) {
      throw tsError(err);
    }
    await refreshDayHeader(client, header.id);
    await this.audit.recordWith(client, ctx, {
      action: 'timesheet.line_removed',
      objectType: 'timesheet_line',
      objectId: id,
      before: {
        day: row.work_day,
        engagementId: row.engagement_id,
        taskId: row.task_id,
        oneTimeTaskId: row.one_time_task_id,
        minutes: row.minutes,
        note: row.note,
      },
    });
    return row.work_day;
  }

  // ── Submitting ──────────────────────────────────────────────────────────

  async submit(ctx: RlsContext, day: string, input: SubmitDayInput): Promise<TimesheetDayView> {
    const emp = me(ctx);
    requireTsDay(day);
    return this.db.withRlsContext(ctx, async (client) => {
      const l = await this.load(client, emp);
      // Take in any clock time first, so nothing logged is left out.
      await this.adopt(client, l, day);
      const { header, kind } = await this.requireOpenDay(client, l, day);
      const shortfall = input.shortfallReason?.trim() || null;
      const longNote = input.longDayNote?.trim() || null;
      await client.query(
        `UPDATE hsdg.timesheet_days SET shortfall_reason = $2, long_day_note = $3 WHERE id = $1`,
        [header.id, shortfall, longNote],
      );
      const rows = await this.lines(client, 'l.day_id = $1', [header.id]);
      const autoMinutes = autoLinesFor(kind, l.settings.standardMinutes).reduce(
        (s, a) => s + a.minutes,
        0,
      );
      const checks = dayChecks({
        day,
        today: istToday(),
        lines: rows.map((r) => ({
          id: r.id,
          minutes: r.minutes,
          note: r.note,
          taskKey: `${r.line_kind}:${r.task_id ?? r.one_time_task_id ?? r.engagement_id ?? r.firm_category}:${r.activity_code}`,
          // Already approved lines are not looked at again.
          closed: r.status !== 'approved' && lineClosed(r),
          billableOnInternal: false,
        })),
        autoMinutes,
        standardMinutes: l.settings.standardMinutes,
        maxDayMinutes: l.settings.maxDayMinutes,
        longDayMinutes: l.settings.longDayMinutes,
        minNoteChars: l.settings.minNoteChars,
        nonWorkingDay: !!kind.holiday || kind.weeklyOff || kind.leave === 'full',
        shortfallReason: shortfall,
        longDayNote: longNote,
        clockRunning: await this.clockRunning(client, emp, day),
      });
      if (checks.blocks.length) {
        throw new BadRequestException(checks.blocks.map((b) => b.message).join(' '));
      }
      // Lines with no one to approve them (or one-time work the firm does not
      // review) are approved as they are submitted.
      await client.query(
        `UPDATE hsdg.timesheet_lines
            SET status = CASE WHEN approver_employee_id IS NULL
                                OR (line_kind = 'one_time' AND NOT $2::boolean)
                              THEN 'approved' ELSE 'submitted' END,
                submitted_at = now(),
                reviewed_at = CASE WHEN approver_employee_id IS NULL
                                     OR (line_kind = 'one_time' AND NOT $2::boolean)
                                   THEN now() ELSE reviewed_at END,
                version = version + 1
          WHERE day_id = $1 AND status IN ('draft', 'returned')`,
        [header.id, l.settings.oneTimeNeedsApproval],
      );
      await client.query(
        `UPDATE hsdg.timesheet_days
            SET status = 'submitted', submitted_at = now(),
                first_submitted_at = COALESCE(first_submitted_at, now()), not_filed = false
          WHERE id = $1`,
        [header.id],
      );
      await refreshDayHeader(client, header.id);
      await this.audit.recordWith(client, ctx, {
        action: 'timesheet.day_submitted',
        objectType: 'timesheet_day',
        objectId: header.id,
        after: { day, minutes: rows.reduce((s, r) => s + r.minutes, 0), shortfall, longNote },
      });
      // Tell each approver once for this submission.
      const { rows: approvers } = await client.query<{
        approver: string;
        n: number;
        minutes: number;
      }>(
        `SELECT approver_employee_id AS approver, count(*)::int AS n, sum(minutes)::int AS minutes
           FROM hsdg.timesheet_lines WHERE day_id = $1 AND status = 'submitted'
          GROUP BY 1`,
        [header.id],
      );
      for (const a of approvers) {
        await this.notifications.emitWith(client, ctx, {
          type: NOTIFICATION_TYPE.timesheetToApprove,
          recipientEmployeeIds: [a.approver],
          title: `${l.person.full_name}: ${a.n} timesheet line${a.n === 1 ? '' : 's'} to approve`,
          body: `${day} · ${hoursText(a.minutes)}`,
          objectType: 'timesheet_approval',
          objectId: header.id,
          dedupKey: `ts_submit:${header.id}:${a.approver}:${Date.now()}`,
          link: null,
        });
      }
      return this.viewWith(client, l, day, true);
    });
  }

  /** Copy a day's lines (by default the last working day with lines) onto this one. */
  async copy(ctx: RlsContext, day: string, input: CopyDayInput): Promise<TimesheetDayView> {
    const emp = me(ctx);
    requireTsDay(day);
    if (input.fromDay) requireTsDay(input.fromDay);
    return this.db.withRlsContext(ctx, async (client) => {
      const l = await this.load(client, emp);
      await this.requireOpenDay(client, l, day);
      let from = input.fromDay ?? null;
      if (!from) {
        const { rows } = await client.query<{ d: string }>(
          `SELECT max(work_day)::text AS d FROM hsdg.timesheet_lines
            WHERE employee_id = $1 AND work_day < $2::date AND work_day >= $2::date - 14`,
          [emp, day],
        );
        from = rows[0]?.d ?? null;
      }
      if (!from) throw new BadRequestException('Nothing to copy from the last two weeks.');
      const src = await this.lines(client, 'l.employee_id = $1 AND l.work_day = $2::date', [
        emp,
        from,
      ]);
      const have = await this.lines(client, 'l.employee_id = $1 AND l.work_day = $2::date', [
        emp,
        day,
      ]);
      const key = (r: LineRow): string =>
        `${r.line_kind}:${r.engagement_id}:${r.task_id}:${r.one_time_task_id}:${r.activity_code}`;
      const taken = new Set(have.map(key));
      let copied = 0;
      for (const r of src) {
        if (
          taken.has(key(r)) ||
          lineClosed(r) ||
          (r.line_kind === 'one_time' && !r.one_time_task_id)
        )
          continue;
        if (r.one_time_status && r.one_time_status !== 'open') continue;
        await this.addLineWith(client, ctx, l, day, {
          kind: r.line_kind,
          ...(r.engagement_id ? { engagementId: r.engagement_id } : {}),
          taskId: r.task_id,
          ...(r.one_time_task_id ? { oneTimeTaskId: r.one_time_task_id } : {}),
          activityCode: r.activity_code,
          minutes: r.minutes,
          location: r.location,
          note:
            (r.note ?? '').trim().length >= l.settings.minNoteChars
              ? r.note!
              : `${r.note ?? ''} (copied)`.trim().padEnd(l.settings.minNoteChars, '.'),
        });
        copied += 1;
      }
      if (!copied) throw new BadRequestException(`Nothing new to copy from ${from}.`);
      return this.viewWith(client, l, day, true);
    });
  }

  // ── The week grid ───────────────────────────────────────────────────────

  async week(ctx: RlsContext, anyDay: string): Promise<WeekGrid> {
    const emp = me(ctx);
    requireTsDay(anyDay);
    return this.db.withRlsContext(ctx, async (client) => {
      const l = await this.load(client, emp);
      return this.weekWith(client, l, weekStartOf(anyDay));
    });
  }

  private async weekWith(client: PoolClient, l: Loaded, weekStart: string): Promise<WeekGrid> {
    const now = new Date();
    const today = istToday(now);
    const days = weekDays(weekStart);
    const cal = await loadCalendar(client, days[0]!, days[6]!, [l.person.id]);
    // Take in clock time on the open days first.
    for (const d of days) {
      const kind = dayKindOf(d, l.person, cal, l.settings);
      const h = await this.header(client, l.person.id, d);
      if (editability({ day: d, today, now, settings: l.settings, kind, header: h }).editable) {
        await this.adopt(client, l, d);
      }
    }
    const rows = await this.lines(
      client,
      'l.employee_id = $1 AND l.work_day BETWEEN $2::date AND $3::date',
      [l.person.id, days[0], days[6]],
    );
    const { rows: headers } = await client.query<HeaderRow>(
      `SELECT ${HEADER_COLUMNS} FROM hsdg.timesheet_days
        WHERE employee_id = $1 AND work_day BETWEEN $2::date AND $3::date`,
      [l.person.id, days[0], days[6]],
    );
    const byDay = new Map(headers.map((h) => [h.work_day, h]));
    const grid = new Map<string, WeekGridRow>();
    for (const r of rows) {
      const k = `${r.line_kind}:${r.engagement_id ?? ''}:${r.task_id ?? ''}:${r.one_time_task_id ?? r.firm_category ?? ''}:${r.activity_code}`;
      const row =
        grid.get(k) ??
        ({
          key: k,
          kind: r.line_kind,
          engagementId: r.engagement_id,
          taskId: r.task_id,
          oneTimeTaskId: r.one_time_task_id,
          label:
            r.line_kind === 'engagement'
              ? (r.task_title ?? r.engagement_code ?? 'Engagement work')
              : (r.one_time_title ?? 'Firm work'),
          sublabel:
            r.line_kind === 'engagement'
              ? [r.client_name, r.engagement_code].filter(Boolean).join(' · ')
              : r.client_name,
          activityCode: r.activity_code,
          cells: {},
          lineIds: {},
          note: r.note,
          location: r.location,
        } satisfies WeekGridRow);
      row.cells[r.work_day] = (row.cells[r.work_day] ?? 0) + r.minutes;
      row.lineIds[r.work_day] = r.id;
      if (r.note) row.note = r.note;
      grid.set(k, row);
    }
    return {
      weekStart,
      standardMinutes: l.settings.standardMinutes,
      rows: [...grid.values()],
      days: days.map((d) => {
        const kind = dayKindOf(d, l.person, cal, l.settings);
        const h = byDay.get(d) ?? null;
        const dayLines = rows.filter((r) => r.work_day === d);
        return {
          day: d,
          status: statusOfDay({
            day: d,
            today,
            now,
            settings: l.settings,
            kind,
            header: h,
            lineCount: dayLines.length,
          }),
          totalMinutes:
            dayLines.reduce((s, r) => s + r.minutes, 0) +
            autoLinesFor(kind, l.settings.standardMinutes).reduce((s, a) => s + a.minutes, 0),
          editable: editability({ day: d, today, now, settings: l.settings, kind, header: h })
            .editable,
        };
      }),
    };
  }

  /** One cell of the grid: sets that task's hours on that day (0 takes the line out). */
  async saveWeekCell(ctx: RlsContext, input: SaveWeekCellInput): Promise<WeekGrid> {
    const emp = me(ctx);
    requireTsDay(input.day);
    return this.db.withRlsContext(ctx, async (client) => {
      const l = await this.load(client, emp);
      const { rows } = await client.query<{
        id: string;
        version: number;
        minutes: number;
        status: string;
      }>(
        `SELECT id, version, minutes, status FROM hsdg.timesheet_lines
          WHERE employee_id = $1 AND work_day = $2::date AND line_kind = $3
            AND engagement_id IS NOT DISTINCT FROM $4 AND task_id IS NOT DISTINCT FROM $5
            AND one_time_task_id IS NOT DISTINCT FROM $6 AND activity_code = $7
            AND status IN ('draft', 'returned') AND source <> 'clock'
          ORDER BY created_at LIMIT 1`,
        [
          emp,
          input.day,
          input.kind,
          input.kind === 'engagement' ? (input.engagementId ?? null) : null,
          input.kind === 'engagement' ? (input.taskId ?? null) : null,
          input.kind === 'one_time' ? (input.oneTimeTaskId ?? null) : null,
          input.activityCode,
        ],
      );
      const hit = rows[0];
      if (hit && input.minutes === 0) {
        await this.deleteLineWith(client, ctx, l, hit.id);
      } else if (hit) {
        await this.updateLineWith(client, ctx, l, hit.id, {
          minutes: input.minutes,
          note: input.note,
          location: input.location,
          version: hit.version,
        });
      } else if (input.minutes > 0) {
        await this.addLineWith(client, ctx, l, input.day, {
          kind: input.kind,
          ...(input.engagementId ? { engagementId: input.engagementId } : {}),
          taskId: input.taskId ?? null,
          ...(input.oneTimeTaskId ? { oneTimeTaskId: input.oneTimeTaskId } : {}),
          activityCode: input.activityCode,
          minutes: input.minutes,
          location: input.location,
          note: input.note,
        });
      }
      return this.weekWith(client, l, weekStartOf(input.day));
    });
  }

  // ── My tasks, pickers, one-time tasks ───────────────────────────────────

  async myTasks(ctx: RlsContext): Promise<MyTaskItem[]> {
    const emp = me(ctx);
    const today = istToday();
    return this.db.withRlsContext(ctx, async (client) => {
      const { rows } = await client.query<{
        task_id: string;
        title: string;
        due_date: string | null;
        engagement_id: string;
        engagement_code: string;
        client_name: string;
        activity_code: string | null;
        budget_minutes: number | null;
        logged: number;
      }>(
        `SELECT t.id AS task_id, t.title, t.due_date::text, e.id AS engagement_id, e.engagement_code,
                ent.legal_name AS client_name, t.activity_code, t.budget_minutes,
                COALESCE((SELECT sum(x.minutes) FROM hsdg.timesheet_lines x
                           WHERE x.task_id = t.id AND x.employee_id = $1
                             AND x.status <> 'returned'), 0)::int AS logged
           FROM hsdg.tasks t
           JOIN hsdg.engagements e ON e.id = t.engagement_id
           JOIN hsdg.entities ent ON ent.id = e.entity_id
          WHERE t.assigned_to_employee_id = $1 AND t.status NOT IN ('done', 'cancelled')
            AND e.status <> ALL ($2::text[])
          ORDER BY t.due_date NULLS LAST, t.title
          LIMIT 200`,
        [emp, CLOSED_ENGAGEMENT],
      );
      const ot = await this.oneTimeWith(client, emp, true);
      return [
        ...rows.map((r): MyTaskItem => ({
          kind: 'engagement',
          engagementId: r.engagement_id,
          engagementCode: r.engagement_code,
          clientName: r.client_name,
          taskId: r.task_id,
          oneTimeTaskId: null,
          title: r.title,
          dueDate: r.due_date,
          overdue: !!r.due_date && r.due_date < today,
          activityCode: r.activity_code,
          budgetMinutes: r.budget_minutes,
          loggedMinutes: r.logged,
          category: null,
        })),
        ...ot.map((o): MyTaskItem => ({
          kind: 'one_time',
          engagementId: null,
          engagementCode: null,
          clientName: o.clientName,
          taskId: null,
          oneTimeTaskId: o.id,
          title: o.title,
          dueDate: o.dueDate,
          overdue: !!o.dueDate && o.dueDate < today,
          activityCode: null,
          budgetMinutes: null,
          loggedMinutes: o.loggedMinutes,
          category: o.category,
        })),
      ];
    });
  }

  async pickEngagements(ctx: RlsContext, q?: string): Promise<PickTimesheetEngagement[]> {
    const emp = me(ctx);
    const search = q?.trim() ?? '';
    return this.db.withRlsContext(ctx, async (client) => {
      const { rows } = await client.query<{
        id: string;
        engagement_code: string;
        client_name: string;
        service_name: string | null;
        period: string | null;
        office_code: string | null;
        on_team: boolean;
      }>(
        `SELECT eng.id, eng.engagement_code, ent.legal_name AS client_name, s.name AS service_name,
                COALESCE(eng.period_label, eng.financial_year) AS period, o.code AS office_code,
                (eng.engagement_partner_id = $1 OR eng.engagement_manager_id = $1
                 OR EXISTS (SELECT 1 FROM hsdg.engagement_team tm
                             WHERE tm.engagement_id = eng.id AND tm.employee_id = $1)
                 OR EXISTS (SELECT 1 FROM hsdg.tasks t
                             WHERE t.engagement_id = eng.id AND t.assigned_to_employee_id = $1)) AS on_team
           FROM hsdg.engagements eng
           JOIN hsdg.entities ent ON ent.id = eng.entity_id
           LEFT JOIN hsdg.services s ON s.id = eng.service_id
           LEFT JOIN hsdg.offices o ON o.id = eng.office_id
          WHERE eng.status <> ALL ($3::text[]) AND hsdg.is_engagement_member(eng.id)
            AND ($2 = '' OR ent.legal_name ILIKE '%' || $2 || '%'
                 OR eng.engagement_code ILIKE '%' || $2 || '%'
                 OR ent.trade_name ILIKE '%' || $2 || '%')
          ORDER BY 7 DESC,
                   (SELECT max(x.work_day) FROM hsdg.timesheet_lines x
                     WHERE x.engagement_id = eng.id AND x.employee_id = $1) DESC NULLS LAST,
                   ent.legal_name, eng.engagement_code
          LIMIT 40`,
        [emp, search, CLOSED_ENGAGEMENT],
      );
      return rows.map((r) => ({
        engagementId: r.id,
        engagementCode: r.engagement_code,
        clientName: r.client_name,
        title: [r.service_name, r.period].filter(Boolean).join(' · ') || r.engagement_code,
        officeCode: r.office_code,
        onTeam: r.on_team,
      }));
    });
  }

  async pickTasks(ctx: RlsContext, engagementId: string): Promise<PickTimesheetTask[]> {
    const emp = me(ctx);
    return this.db.withRlsContext(ctx, async (client) => {
      const { rows } = await client.query<{
        id: string;
        title: string;
        due_date: string | null;
        mine: boolean;
        activity_code: string | null;
        budget_minutes: number | null;
      }>(
        `SELECT t.id, t.title, t.due_date::text, (t.assigned_to_employee_id = $2) AS mine,
                t.activity_code, t.budget_minutes
           FROM hsdg.tasks t
          WHERE t.engagement_id = $1 AND t.status NOT IN ('done', 'cancelled')
          ORDER BY (t.assigned_to_employee_id = $2) DESC, t.due_date NULLS LAST, t.title
          LIMIT 150`,
        [engagementId, emp],
      );
      const use = await budgetUse(
        client,
        rows.map((r) => r.id),
        [],
      );
      return rows.map((r) => {
        const u = use.get(`task:${r.id}`);
        return {
          id: r.id,
          title: r.title,
          dueDate: r.due_date,
          mine: r.mine,
          activityCode: r.activity_code,
          budgetMinutes: r.budget_minutes,
          loggedMinutes: (u?.approved ?? 0) + (u?.pending ?? 0),
        };
      });
    });
  }

  async oneTimeTasks(ctx: RlsContext, openOnly: boolean): Promise<OneTimeTask[]> {
    const emp = me(ctx);
    return this.db.withRlsContext(ctx, (client) => this.oneTimeWith(client, emp, openOnly));
  }

  private async oneTimeWith(
    client: PoolClient,
    emp: string,
    openOnly: boolean,
  ): Promise<OneTimeTask[]> {
    const { rows } = await client.query<{
      id: string;
      employee_id: string;
      title: string;
      category: OneTimeCategory;
      entity_id: string | null;
      client_name: string | null;
      approver_employee_id: string | null;
      approver_name: string | null;
      due_date: string | null;
      status: 'open' | 'closed';
      logged: number;
      created_at: Date;
    }>(
      `SELECT o.id, o.employee_id, o.title, o.category, o.entity_id, ent.legal_name AS client_name,
              o.approver_employee_id, hsdg.ts_name(o.approver_employee_id) AS approver_name,
              o.due_date::text, o.status,
              COALESCE((SELECT sum(x.minutes) FROM hsdg.timesheet_lines x
                         WHERE x.one_time_task_id = o.id AND x.status <> 'returned'), 0)::int AS logged,
              o.created_at
         FROM hsdg.one_time_tasks o
         LEFT JOIN hsdg.entities ent ON ent.id = o.entity_id
        WHERE o.employee_id = $1 AND ($2::boolean IS FALSE OR o.status = 'open')
        ORDER BY o.status, o.due_date NULLS LAST, o.created_at DESC
        LIMIT 200`,
      [emp, openOnly],
    );
    return rows.map((r) => ({
      id: r.id,
      employeeId: r.employee_id,
      title: r.title,
      category: r.category,
      entityId: r.entity_id,
      clientName: r.client_name,
      approverEmployeeId: r.approver_employee_id,
      approverName: r.approver_name,
      dueDate: r.due_date,
      status: r.status,
      loggedMinutes: r.logged,
      createdAt: r.created_at.toISOString(),
    }));
  }

  async createOneTimeTask(ctx: RlsContext, input: CreateOneTimeTaskInput): Promise<OneTimeTask> {
    const emp = me(ctx);
    const title = input.title.trim();
    if (title.length < 3)
      throw new BadRequestException('Give the task a name of 3 characters or more.');
    if (input.approverEmployeeId === emp) {
      throw new BadRequestException(
        'Someone else approves your one-time task — leave it to your manager.',
      );
    }
    if (input.entityId && input.category !== 'client_ad_hoc') {
      throw new BadRequestException('Only a client ad hoc task is tagged to a client.');
    }
    return this.db.withRlsContext(ctx, async (client) => {
      let id: string;
      try {
        const { rows } = await client.query<{ id: string }>(
          `INSERT INTO hsdg.one_time_tasks (employee_id, title, category, entity_id, approver_employee_id, due_date)
           VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
          [
            emp,
            title,
            input.category,
            input.entityId ?? null,
            input.approverEmployeeId ?? null,
            input.dueDate ?? null,
          ],
        );
        id = rows[0]!.id;
      } catch (err) {
        throw tsError(err);
      }
      await this.audit.recordWith(client, ctx, {
        action: 'timesheet.one_time_task_created',
        objectType: 'one_time_task',
        objectId: id,
        after: { ...input, title },
      });
      const all = await this.oneTimeWith(client, emp, false);
      return all.find((o) => o.id === id)!;
    });
  }

  async setOneTimeStatus(ctx: RlsContext, id: string, open: boolean): Promise<OneTimeTask> {
    const emp = me(ctx);
    return this.db.withRlsContext(ctx, async (client) => {
      const { rowCount } = await client.query(
        `UPDATE hsdg.one_time_tasks
            SET status = $3, closed_at = CASE WHEN $3 = 'closed' THEN now() ELSE NULL END
          WHERE id = $1 AND employee_id = $2`,
        [id, emp, open ? 'open' : 'closed'],
      );
      if (!rowCount) throw new NotFoundException('That one-time task was not found.');
      await this.audit.recordWith(client, ctx, {
        action: open ? 'timesheet.one_time_task_reopened' : 'timesheet.one_time_task_closed',
        objectType: 'one_time_task',
        objectId: id,
      });
      const all = await this.oneTimeWith(client, emp, false);
      return all.find((o) => o.id === id)!;
    });
  }

  // ── Reopen requests, converting a line ──────────────────────────────────

  async requestReopen(
    ctx: RlsContext,
    day: string,
    input: RequestReopenInput,
  ): Promise<ReopenRequest> {
    const emp = me(ctx);
    requireTsDay(day);
    const reason = input.reason.trim();
    if (reason.length < 10) throw new BadRequestException('Say why, in 10 characters or more.');
    return this.db.withRlsContext(ctx, async (client) => {
      const l = await this.load(client, emp);
      const now = new Date();
      const kind = await this.dayKind(client, l, day);
      const header = await this.header(client, emp, day);
      const e = editability({ day, today: istToday(now), now, settings: l.settings, kind, header });
      if (e.editable) throw new BadRequestException('This day is open — change it directly.');
      if (!e.canRequestReopen)
        throw new BadRequestException(e.reason ?? 'This day cannot be reopened.');
      let id: string;
      try {
        const { rows } = await client.query<{ id: string }>(
          `INSERT INTO hsdg.timesheet_reopen_requests (employee_id, work_day, reason)
           VALUES ($1, $2::date, $3) RETURNING id`,
          [emp, day, reason],
        );
        id = rows[0]!.id;
      } catch (err) {
        throw translatePgError(err, {
          uniqueDefault: 'A reopen request for this day is already waiting.',
        });
      }
      await this.audit.recordWith(client, ctx, {
        action: 'timesheet.reopen_requested',
        objectType: 'timesheet_reopen_request',
        objectId: id,
        after: { day, reason },
      });
      const partners = await partnersFor(client, l.person);
      await this.notifications.emitWith(client, ctx, {
        type: NOTIFICATION_TYPE.timesheetReopenRequested,
        recipientEmployeeIds: partners,
        title: `${l.person.full_name} asks to reopen ${day}`,
        body: reason,
        objectType: 'timesheet_reopen_approval',
        objectId: id,
        dedupKey: `ts_reopen:${id}`,
        link: null,
      });
      return {
        id,
        employeeId: emp,
        employeeName: l.person.full_name,
        day,
        reason,
        status: 'pending',
        decidedByName: null,
        decidedAt: null,
        decisionNote: null,
        createdAt: new Date().toISOString(),
      };
    });
  }

  async cancelReopen(ctx: RlsContext, id: string): Promise<void> {
    const emp = me(ctx);
    await this.db.withRlsContext(ctx, async (client) => {
      const { rowCount } = await client.query(
        `UPDATE hsdg.timesheet_reopen_requests SET status = 'cancelled'
          WHERE id = $1 AND employee_id = $2 AND status = 'pending'`,
        [id, emp],
      );
      if (!rowCount) throw new NotFoundException('That request is not waiting.');
    });
  }

  async myReopens(ctx: RlsContext): Promise<ReopenRequest[]> {
    const emp = me(ctx);
    return this.db.withRlsContext(ctx, async (client) =>
      reopenRows(client, 'r.employee_id = $1', [emp]),
    );
  }

  /** A client ad hoc line onto an engagement (it becomes engagement work). */
  async convertLine(
    ctx: RlsContext,
    id: string,
    input: ConvertLineInput,
  ): Promise<TimesheetDayView> {
    const emp = me(ctx);
    return this.db.withRlsContext(ctx, async (client) => {
      const l = await this.load(client, emp);
      const rows = await this.lines(client, 'l.id = $1 AND l.employee_id = $2', [id, emp]);
      const row = rows[0];
      if (!row) throw new NotFoundException('That line was not found.');
      if (row.line_kind !== 'one_time')
        throw new BadRequestException('It is engagement work already.');
      if (row.status === 'approved')
        throw new BadRequestException('An approved line stays as it is.');
      const activity = l.activities.get(row.activity_code);
      const code = activity && activity.appliesTo !== 'one_time' ? row.activity_code : 'fieldwork';
      // Out and in again, so the time sits on the engagement.
      await this.deleteLineWith(client, ctx, l, id);
      await this.addLineWith(client, ctx, l, row.work_day, {
        kind: 'engagement',
        engagementId: input.engagementId,
        taskId: input.taskId ?? null,
        activityCode: code,
        minutes: row.minutes,
        location: row.location,
        note: row.note ?? '',
      });
      await this.audit.recordWith(client, ctx, {
        action: 'timesheet.line_converted',
        objectType: 'timesheet_line',
        objectId: id,
        after: { engagementId: input.engagementId, taskId: input.taskId ?? null },
      });
      return this.viewWith(client, l, row.work_day, true);
    });
  }

  // ── Alerts ──────────────────────────────────────────────────────────────

  /** Once per person and engagement: the manager hears of time from someone not on the team. */
  private async tellUnplanned(
    client: PoolClient,
    ctx: RlsContext,
    l: Loaded,
    engagementId: string,
    eng: {
      engagement_manager_id: string | null;
      engagement_partner_id: string | null;
      engagement_code: string;
    },
  ): Promise<void> {
    const to = eng.engagement_manager_id ?? eng.engagement_partner_id;
    if (!to || to === l.person.id) return;
    const first = await logOnce(
      client,
      to,
      'unplanned',
      `${engagementId}:${l.person.id}`,
      'in_app',
    );
    if (!first) return;
    await this.notifications.emitWith(client, ctx, {
      type: NOTIFICATION_TYPE.timesheetUnplannedMember,
      recipientEmployeeIds: [to],
      title: `${l.person.full_name} logged time on ${eng.engagement_code}`,
      body: 'Not on the team — add them, or speak to them.',
      engagementId,
      dedupKey: `ts_unplanned:${engagementId}:${l.person.id}`,
    });
  }

  /** Crossing the warning share or the budget: the employee sees it; the manager is told once. */
  private async budgetAlerts(
    client: PoolClient,
    ctx: RlsContext,
    l: Loaded,
    lineId: string,
  ): Promise<void> {
    const { rows } = await client.query<{
      task_id: string | null;
      engagement_id: string | null;
      task_title: string | null;
      task_budget: number | null;
      eng_budget: number | null;
      engagement_code: string | null;
      manager: string | null;
      partner: string | null;
    }>(
      `SELECT l.task_id, l.engagement_id, t.title AS task_title, t.budget_minutes AS task_budget,
              e.budget_minutes AS eng_budget, e.engagement_code,
              e.engagement_manager_id AS manager, e.engagement_partner_id AS partner
         FROM hsdg.timesheet_lines l
         LEFT JOIN hsdg.tasks t ON t.id = l.task_id
         LEFT JOIN hsdg.engagements e ON e.id = l.engagement_id
        WHERE l.id = $1`,
      [lineId],
    );
    const r = rows[0];
    if (!r?.engagement_id || (!r.task_budget && !r.eng_budget)) return;
    const use = await budgetUse(client, r.task_id ? [r.task_id] : [], [r.engagement_id]);
    const to = r.manager ?? r.partner;
    const checks: {
      kind: 'task' | 'engagement';
      id: string;
      budget: number | null;
      label: string;
    }[] = [
      ...(r.task_id
        ? [
            {
              kind: 'task' as const,
              id: r.task_id,
              budget: r.task_budget,
              label: r.task_title ?? 'A task',
            },
          ]
        : []),
      {
        kind: 'engagement',
        id: r.engagement_id,
        budget: r.eng_budget,
        label: r.engagement_code ?? 'The engagement',
      },
    ];
    for (const c of checks) {
      const u = use.get(`${c.kind}:${c.id}`);
      const used = (u?.approved ?? 0) + (u?.pending ?? 0);
      const level = budgetLevel(used, c.budget, l.settings.budgetWarnPct);
      if (!to || (level !== 'warn' && level !== 'over')) continue;
      const first = await logOnce(
        client,
        to,
        'budget',
        `${c.kind}:${c.id}:${level}`,
        'in_app+email',
      );
      if (!first) continue;
      await this.notifications.emitWith(
        client,
        { ...ctx },
        {
          type: NOTIFICATION_TYPE.timesheetBudgetAlert,
          recipientEmployeeIds: [to],
          title:
            level === 'over'
              ? `${c.label} is over its ${hoursText(c.budget ?? 0)} budget`
              : `${c.label} has used ${l.settings.budgetWarnPct}% of its ${hoursText(c.budget ?? 0)} budget`,
          body: `${hoursText(used)} logged so far (approved and pending).`,
          engagementId: r.engagement_id,
          ...(c.kind === 'task' ? { objectType: 'task', objectId: c.id } : {}),
          dedupKey: `ts_budget:${c.kind}:${c.id}:${level}`,
          sweep: true,
        },
      );
    }
  }
}

// ── Shared helpers ─────────────────────────────────────────────────────────

/** Leave and holidays on the day, as lines. */
export function autoLinesFor(kind: DayKind, standardMinutes: number): TimesheetAutoLine[] {
  if (!kind.employed) return [];
  if (kind.holiday) return [{ kind: 'holiday', label: kind.holiday, minutes: standardMinutes }];
  if (kind.leave === 'full') return [{ kind: 'leave', label: 'Leave', minutes: standardMinutes }];
  if (kind.leave === 'half')
    return [{ kind: 'leave', label: 'Half-day leave', minutes: Math.round(standardMinutes / 2) }];
  return [];
}

/** On a closed engagement, a cancelled task, or a task finished before the day. */
export function lineClosed(
  r: Pick<
    LineRow,
    'engagement_status' | 'task_status' | 'task_completed_day' | 'work_day' | 'one_time_status'
  >,
): boolean {
  if (r.engagement_status && CLOSED_ENGAGEMENT.includes(r.engagement_status)) return true;
  if (r.task_status === 'cancelled') return true;
  if (r.task_status === 'done' && r.task_completed_day && r.task_completed_day < r.work_day)
    return true;
  return false;
}

export async function budgetUse(
  client: PoolClient,
  taskIds: string[],
  engagementIds: string[],
): Promise<Map<string, { approved: number; pending: number }>> {
  if (!taskIds.length && !engagementIds.length) return new Map();
  const { rows } = await client.query<{
    kind: string;
    id: string;
    approved_minutes: string;
    pending_minutes: string;
  }>(
    `SELECT kind, id, approved_minutes, pending_minutes FROM hsdg.timesheet_budget_use($1::uuid[], $2::uuid[])`,
    [taskIds, engagementIds],
  );
  return new Map(
    rows.map((r) => [
      `${r.kind}:${r.id}`,
      { approved: Number(r.approved_minutes), pending: Number(r.pending_minutes) },
    ]),
  );
}

/** Log a reminder once; true when this call wrote it (so it should be sent). */
export async function logOnce(
  client: PoolClient,
  employeeId: string,
  kind: string,
  periodKey: string,
  channel: string,
  detail: unknown = null,
): Promise<boolean> {
  // A plain insert in a savepoint, not ON CONFLICT: under RLS, ON CONFLICT also
  // checks the row against the SELECT policy, and the person whose action sends
  // the alert (Y, telling their manager X) cannot see X's log rows.
  await client.query('SAVEPOINT ts_log_once');
  try {
    await client.query(
      `INSERT INTO hsdg.timesheet_reminders (employee_id, kind, period_key, channel, detail)
       VALUES ($1, $2, $3, $4, $5::jsonb)`,
      [
        employeeId,
        kind,
        periodKey.slice(0, 200),
        channel,
        detail === null ? null : JSON.stringify(detail),
      ],
    );
    await client.query('RELEASE SAVEPOINT ts_log_once');
    return true;
  } catch (err) {
    await client.query('ROLLBACK TO SAVEPOINT ts_log_once');
    if ((err as { code?: string }).code === '23505') return false;
    throw err;
  }
}

/** Who decides a reopen: the partners of the person's office, else every partner. */
export async function partnersFor(
  client: PoolClient,
  person: { id: string; office_id: string | null },
): Promise<string[]> {
  const { rows } = await client.query<{ id: string; same: boolean }>(
    `SELECT p.id, (p.office_id IS NOT DISTINCT FROM $2::uuid) AS same
       FROM hsdg.timesheet_partners() p WHERE p.id <> $1`,
    [person.id, person.office_id],
  );
  const same = rows.filter((r) => r.same).map((r) => r.id);
  return same.length ? same : rows.map((r) => r.id);
}

export async function reopenRows(
  client: PoolClient,
  where: string,
  params: unknown[],
): Promise<ReopenRequest[]> {
  const { rows } = await client.query<{
    id: string;
    employee_id: string;
    employee_name: string;
    work_day: string;
    reason: string;
    status: ReopenRequest['status'];
    decided_by_name: string | null;
    decided_at: Date | null;
    decision_note: string | null;
    created_at: Date;
  }>(
    `SELECT r.id, r.employee_id, hsdg.ts_name(r.employee_id) AS employee_name, r.work_day::text,
            r.reason, r.status, hsdg.ts_name(r.decided_by_employee_id) AS decided_by_name,
            r.decided_at, r.decision_note, r.created_at
       FROM hsdg.timesheet_reopen_requests r
      WHERE ${where}
      ORDER BY (r.status = 'pending') DESC, r.created_at DESC
      LIMIT 100`,
    params,
  );
  return rows.map((r) => ({
    id: r.id,
    employeeId: r.employee_id,
    employeeName: r.employee_name,
    day: r.work_day,
    reason: r.reason,
    status: r.status,
    decidedByName: r.decided_by_name,
    decidedAt: r.decided_at?.toISOString() ?? null,
    decisionNote: r.decision_note,
    createdAt: r.created_at.toISOString(),
  }));
}

export { addDays };
