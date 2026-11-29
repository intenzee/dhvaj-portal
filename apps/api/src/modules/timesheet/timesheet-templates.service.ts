import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { PoolClient } from 'pg';
import {
  planTemplateTasks,
  type ApplyTaskTemplateInput,
  type ApplyTaskTemplateResult,
  type TaskTemplate,
  type TaskTemplateItem,
  type TaskTemplatesView,
  type UpsertTaskTemplateInput,
} from '@hsdg/contracts';
import { DatabaseService } from '../../database/database.service';
import type { RlsContext } from '../../database/rls-context';
import { AuditService } from '../audit/audit.service';
import { translatePgError } from '../../common/errors/pg-error.util';
import { CLOSED_ENGAGEMENT, istToday } from './timesheet.repo';
import { me } from './timesheet.service';
import { TimesheetReviewService } from './timesheet-review.service';

const MAX_ITEMS = 100;

interface TemplateRow {
  id: string;
  service_id: string | null;
  service_name: string | null;
  name: string;
  active: boolean;
  items: TaskTemplateItem[];
  updated_at: Date;
  updated_by_name: string | null;
}

function templateOf(r: TemplateRow): TaskTemplate {
  const items = Array.isArray(r.items) ? r.items : [];
  return {
    id: r.id,
    serviceId: r.service_id,
    serviceName: r.service_name,
    name: r.name,
    active: r.active,
    items,
    totalMinutes: items.reduce((s, i) => s + (i.budgetMinutes ?? 0), 0),
    updatedAt: r.updated_at.toISOString(),
    updatedByName: r.updated_by_name,
  };
}

const TEMPLATE_SELECT = `
  SELECT t.id, t.service_id, s.name AS service_name, t.name, t.active, t.items, t.updated_at,
         hsdg.ts_name(t.updated_by_employee_id) AS updated_by_name
    FROM hsdg.timesheet_task_templates t
    LEFT JOIN hsdg.services s ON s.id = t.service_id`;

/**
 * Task templates by engagement type (the design's "engagement setup with task
 * templates and budgets"): HR, the Managing Partner or an admin keeps the
 * lists; an engagement's lead (or a partner) adds one to an engagement, its
 * tasks coming with their activity, budget and due date.
 */
@Injectable()
export class TimesheetTemplatesService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    private readonly review: TimesheetReviewService,
  ) {}

  async view(ctx: RlsContext): Promise<TaskTemplatesView> {
    return this.db.withRlsContext(ctx, (client) => this.viewWith(client));
  }

  private async viewWith(client: PoolClient): Promise<TaskTemplatesView> {
    // One client: one query at a time.
    const t = await client.query<TemplateRow>(
      `${TEMPLATE_SELECT} ORDER BY t.active DESC, s.name NULLS LAST, t.name`,
    );
    const s = await client.query<{ id: string; name: string; line_name: string | null }>(
      `SELECT s.id, s.name, sl.name AS line_name
         FROM hsdg.services s LEFT JOIN hsdg.service_lines sl ON sl.id = s.service_line_id
        WHERE s.is_active AND s.folded_into_service_id IS NULL
        ORDER BY sl.name NULLS LAST, s.name`,
    );
    const can = await client.query<{ ok: boolean }>(`SELECT hsdg.ctx_reads_people() AS ok`);
    return {
      templates: t.rows.map(templateOf),
      services: s.rows.map((r) => ({ id: r.id, name: r.name, lineName: r.line_name })),
      canEdit: !!can.rows[0]?.ok,
    };
  }

  async upsert(ctx: RlsContext, input: UpsertTaskTemplateInput): Promise<TaskTemplatesView> {
    const name = input.name.trim().replace(/\s+/g, ' ');
    if (name.length < 3 || name.length > 120)
      throw new BadRequestException('Give the template a name of 3–120 letters.');
    if (!input.items.length) throw new BadRequestException('Add at least one task.');
    if (input.items.length > MAX_ITEMS)
      throw new BadRequestException(`A template holds at most ${MAX_ITEMS} tasks.`);
    return this.db.withRlsContext(ctx, async (client) => {
      const { rows: can } = await client.query<{ ok: boolean }>(
        `SELECT hsdg.ctx_reads_people() AS ok`,
      );
      if (!can[0]?.ok)
        throw new ForbiddenException('HR, the Managing Partner or an admin keeps the templates.');
      const { rows: acts } = await client.query<{ code: string }>(
        `SELECT code FROM hsdg.timesheet_activity_codes WHERE active AND applies_to <> 'one_time'`,
      );
      const allowed = new Set(acts.map((a) => a.code));
      const items: TaskTemplateItem[] = input.items.map((i, n) => {
        const title = i.title.trim().replace(/\s+/g, ' ');
        const at = `Task ${n + 1}`;
        if (title.length < 2 || title.length > 200)
          throw new BadRequestException(`${at}: give it a title of 2–200 letters.`);
        const code = i.activityCode?.trim() || null;
        if (code && !allowed.has(code))
          throw new BadRequestException(`${at}: choose an engagement activity from the list.`);
        const h = i.budgetHours ?? null;
        if (h !== null && (!Number.isFinite(h) || h < 0 || h > 10_000))
          throw new BadRequestException(`${at}: the budget is 0–10,000 hours.`);
        const due = i.dueAfterDays ?? null;
        if (due !== null && (!Number.isInteger(due) || due < 0 || due > 730))
          throw new BadRequestException(`${at}: due 0–730 days after the start.`);
        return {
          title,
          activityCode: code,
          budgetMinutes: h === null ? null : Math.round(h * 4) * 15,
          dueAfterDays: due,
        };
      });
      let id = input.id ?? null;
      try {
        if (id) {
          const r = await client.query(
            `UPDATE hsdg.timesheet_task_templates
                SET service_id = $2, name = $3, items = $4::jsonb, active = COALESCE($5, active),
                    updated_by_employee_id = hsdg.ctx_employee_id()
              WHERE id = $1`,
            [id, input.serviceId, name, JSON.stringify(items), input.active ?? null],
          );
          if (!r.rowCount) throw new NotFoundException('That template was not found.');
        } else {
          const r = await client.query<{ id: string }>(
            `INSERT INTO hsdg.timesheet_task_templates (service_id, name, items, active, updated_by_employee_id)
             VALUES ($1, $2, $3::jsonb, COALESCE($4, true), hsdg.ctx_employee_id()) RETURNING id`,
            [input.serviceId, name, JSON.stringify(items), input.active ?? null],
          );
          id = r.rows[0]!.id;
        }
      } catch (err) {
        if (err instanceof NotFoundException) throw err;
        throw translatePgError(err, {
          unique: [
            {
              match: 'timesheet_task_templates_name',
              message: 'A template has that name already.',
            },
          ],
          foreignKey: 'That service was not found.',
          check: 'That is not a valid template.',
        });
      }
      await this.audit.recordWith(client, ctx, {
        action: 'timesheet.task_template_saved',
        objectType: 'timesheet_task_template',
        objectId: id,
        after: { serviceId: input.serviceId, name, active: input.active ?? true, items },
      });
      return this.viewWith(client);
    });
  }

  /** Adds a template's tasks to an engagement (its lead, or a partner). */
  async apply(
    ctx: RlsContext,
    engagementId: string,
    input: ApplyTaskTemplateInput,
  ): Promise<ApplyTaskTemplateResult> {
    const emp = me(ctx);
    return this.db.withRlsContext(ctx, async (client) => {
      const { rows: e } = await client.query<{
        start: string | null;
        status: string;
        budget_minutes: number | null;
        may: boolean;
      }>(
        `SELECT planned_start_date::text AS start, status, budget_minutes,
                (hsdg.is_engagement_lead(id) OR hsdg.ctx_decides_timesheets()) AS may
           FROM hsdg.engagements WHERE id = $1`,
        [engagementId],
      );
      const eng = e[0];
      if (!eng) throw new NotFoundException('That engagement was not found.');
      if (!eng.may)
        throw new ForbiddenException('Only the engagement’s partner or manager adds its tasks.');
      if (CLOSED_ENGAGEMENT.includes(eng.status))
        throw new BadRequestException('This engagement is closed; reopen it to add tasks.');
      const { rows: t } = await client.query<TemplateRow>(`${TEMPLATE_SELECT} WHERE t.id = $1`, [
        input.templateId,
      ]);
      const tpl = t[0];
      if (!tpl || !tpl.active) throw new NotFoundException('That template was not found.');
      const { rows: open } = await client.query<{ title: string }>(
        `SELECT title FROM hsdg.tasks
          WHERE engagement_id = $1 AND status <> ALL (ARRAY['done', 'cancelled'])`,
        [engagementId],
      );
      const today = istToday(new Date());
      const start = eng.start && eng.start > today ? eng.start : today;
      const plan = planTemplateTasks(
        templateOf(tpl).items,
        start,
        open.map((o) => o.title),
      );
      const assignee = input.assigneeEmployeeId ?? null;
      try {
        for (const i of plan.add) {
          await client.query(
            `INSERT INTO hsdg.tasks (engagement_id, title, created_by_employee_id, assigned_to_employee_id,
                                     assigned_by_employee_id, assigned_at, due_date, budget_minutes, activity_code)
             VALUES ($1, $2, $3, $4, CASE WHEN $4::uuid IS NULL THEN NULL ELSE $3::uuid END,
                     CASE WHEN $4::uuid IS NULL THEN NULL ELSE now() END, $5::date, $6, $7)`,
            [engagementId, i.title, emp, assignee, i.dueDate, i.budgetMinutes, i.activityCode],
          );
        }
        // No hours budget on the engagement yet: the template's total becomes it.
        const total = plan.add.reduce((s, i) => s + (i.budgetMinutes ?? 0), 0);
        if (eng.budget_minutes === null && total > 0) {
          await client.query(`SELECT hsdg.timesheet_set_budget($1, NULL, $2, NULL, false)`, [
            engagementId,
            total,
          ]);
        }
      } catch (err) {
        const code = (err as { code?: string }).code;
        if (code === '42501')
          throw new ForbiddenException('Only the engagement’s partner or manager adds its tasks.');
        throw translatePgError(err, {
          foreignKey: 'That person or activity was not found.',
          check: 'A task in the template is not valid.',
        });
      }
      await this.audit.recordWith(client, ctx, {
        action: 'timesheet.task_template_applied',
        objectType: 'engagement',
        objectId: engagementId,
        after: {
          templateId: tpl.id,
          name: tpl.name,
          created: plan.add.length,
          skipped: plan.skipped,
        },
      });
      return {
        created: plan.add.length,
        skipped: plan.skipped,
        budget: await this.review.budgetWith(client, engagementId),
      };
    });
  }
}
