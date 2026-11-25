import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { PoolClient } from 'pg';
import {
  TS_REPORT_CODES,
  addDays,
  istDayOf,
  type RateEmployeeInput,
  type Scorecard,
  type TeamCalendar,
  type TsReport,
  type TsReportCode,
  type TsReportFilters,
} from '@hsdg/contracts';
import { DatabaseService } from '../../database/database.service';
import type { RlsContext } from '../../database/rls-context';
import { AuditService } from '../audit/audit.service';
import { translatePgError } from '../../common/errors/pg-error.util';
import { moneyFacts, rateBook } from '../reports/profitability.service';
import { CLOSED_ENGAGEMENT, loadCalendar, loadPeople, loadSettings } from './timesheet.repo';
import {
  buildReport,
  reportCsv,
  reportPdf,
  reportXlsx,
  scorecard,
  teamCalendar,
  type TsEngagementFact,
  type TsHeaderFact,
  type TsLineFact,
  type TsPerson,
  type TsRating,
  type TsReportData,
  type TsTaskFact,
} from './timesheet-reports';
import { budgetUse, me, requireTsDay } from './timesheet.service';

const MAX_RANGE_DAYS = 366;
const MAX_GRID_DAYS = 62;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

interface Need {
  tasks?: boolean;
  engagements?: boolean;
  money?: boolean;
}

const NEEDS: Record<TsReportCode, Need> = {
  R1: {},
  R2: {},
  R3: {},
  R4: {},
  R5: {},
  R6: {},
  R7: {},
  R8: { tasks: true },
  R9: { engagements: true },
  R10: {},
  R11: { engagements: true, money: true },
  R12: {},
  R13: { tasks: true },
  R14: { tasks: true, engagements: true },
};

export type ExportFormat = 'csv' | 'xlsx' | 'pdf';

function monthBounds(month: string): { from: string; to: string } {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const next = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;
  return { from: `${month}-01`, to: addDays(next, -1) };
}

function monthsBack(month: string, n: number): string {
  let [y, m] = month.split('-').map(Number) as [number, number];
  for (let i = 0; i < n; i++) {
    m -= 1;
    if (m === 0) {
      m = 12;
      y -= 1;
    }
  }
  return `${y}-${String(m).padStart(2, '0')}`;
}

/**
 * Reads the facts the reports run on, as the caller sees them: the people
 * whose timesheets they read (hsdg.timesheet_people), those people's lines
 * and days, and (as a report needs) tasks, engagements, billing and rates.
 */
@Injectable()
export class TimesheetReportsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
  ) {}

  private checkRange(from: string, to: string, maxDays: number): void {
    requireTsDay(from);
    requireTsDay(to);
    if (to < from) throw new BadRequestException('The end is before the start.');
    const days = Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1;
    if (days > maxDays) throw new BadRequestException(`Choose at most ${maxDays} days.`);
  }

  async report(ctx: RlsContext, code: string, f: TsReportFilters): Promise<TsReport> {
    if (!TS_REPORT_CODES.includes(code as TsReportCode))
      throw new NotFoundException('No such report.');
    const c = code as TsReportCode;
    this.checkRange(f.from, f.to, c === 'R1' ? MAX_GRID_DAYS : MAX_RANGE_DAYS);
    return this.db.withRlsContext(ctx, async (client) => {
      const data = await this.load(client, f, NEEDS[c]);
      return buildReport(c, data);
    });
  }

  async export(
    ctx: RlsContext,
    code: string,
    f: TsReportFilters,
    format: ExportFormat,
  ): Promise<{ body: Buffer; filename: string; contentType: string }> {
    const r = await this.report(ctx, code, f);
    const base = `timesheet-${r.code}-${r.from}-to-${r.to}`;
    if (format === 'csv') {
      return {
        body: Buffer.from(reportCsv(r), 'utf8'),
        filename: `${base}.csv`,
        contentType: 'text/csv; charset=utf-8',
      };
    }
    if (format === 'xlsx') {
      return {
        body: reportXlsx(r),
        filename: `${base}.xlsx`,
        contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      };
    }
    const firm = await this.db.withRlsContext(ctx, async (client) => {
      const { rows } = await client.query<{ firm_name: string | null }>(
        `SELECT firm_name FROM hsdg.firm_settings LIMIT 1`,
      );
      return rows[0]?.firm_name ?? 'DHVAJ & Associates';
    });
    return { body: reportPdf(r, firm), filename: `${base}.pdf`, contentType: 'application/pdf' };
  }

  async team(ctx: RlsContext, f: TsReportFilters): Promise<TeamCalendar> {
    this.checkRange(f.from, f.to, MAX_GRID_DAYS);
    return this.db.withRlsContext(ctx, async (client) =>
      teamCalendar(await this.load(client, f, {})),
    );
  }

  async scorecard(ctx: RlsContext, month: string, employeeId?: string): Promise<Scorecard> {
    const own = me(ctx);
    if (!MONTH.test(month)) throw new BadRequestException('Give the month as YYYY-MM.');
    const emp = employeeId ?? own;
    const { to } = monthBounds(month);
    const from = monthBounds(monthsBack(month, 5)).from;
    return this.db.withRlsContext(ctx, async (client) => {
      const data = await this.load(client, { from, to, employeeId: emp }, { tasks: true });
      const p = data.people.find((x) => x.id === emp);
      if (!p) throw new NotFoundException('That person is not one whose timesheet you see.');
      const { rows } = await client.query<{ ok: boolean }>(
        `SELECT ($1::uuid = ANY (hsdg.ctx_subtree()) OR hsdg.ctx_reads_timesheets()) AS ok`,
        [emp],
      );
      return scorecard(data, p, month, emp !== own && !!rows[0]?.ok);
    });
  }

  async rate(ctx: RlsContext, employeeId: string, input: RateEmployeeInput): Promise<Scorecard> {
    const own = me(ctx);
    if (employeeId === own) throw new ForbiddenException('Someone else rates you.');
    if (!MONTH.test(input.month)) throw new BadRequestException('Give the month as YYYY-MM.');
    if (!Number.isInteger(input.rating) || input.rating < 1 || input.rating > 5) {
      throw new BadRequestException('A rating is 1 to 5.');
    }
    await this.db.withRlsContext(ctx, async (client) => {
      const note = input.note?.trim() || null;
      try {
        await client.query(
          `INSERT INTO hsdg.timesheet_ratings (employee_id, month, rating, note, rated_by_employee_id)
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (employee_id, month) DO UPDATE
             SET rating = EXCLUDED.rating, note = EXCLUDED.note,
                 rated_by_employee_id = EXCLUDED.rated_by_employee_id, updated_at = now()`,
          [employeeId, input.month, input.rating, note, own],
        );
      } catch (err) {
        throw translatePgError(err, {
          check: 'That is not a valid rating.',
          forbidden: 'You rate only the people who report to you.',
        });
      }
      await this.audit.recordWith(client, ctx, {
        action: 'timesheet.rated',
        objectType: 'employee',
        objectId: employeeId,
        after: { month: input.month, rating: input.rating, note },
      });
    });
    return this.scorecard(ctx, input.month, employeeId);
  }

  // ── Loading ─────────────────────────────────────────────────────────────

  async load(client: PoolClient, f: TsReportFilters, need: Need): Promise<TsReportData> {
    const now = new Date();
    const today = istDayOf(now);
    const settings = await loadSettings(client);
    const all = await loadPeople(client, f.employeeId ? [f.employeeId] : null);
    const people: TsPerson[] = all
      .filter(
        (p) =>
          (!f.officeId || p.office_id === f.officeId) &&
          (!f.gradeId || p.grade_id === f.gradeId) &&
          p.date_of_joining <= f.to &&
          (!p.date_of_exit || p.date_of_exit >= f.from),
      )
      .map((p) => ({
        id: p.id,
        name: p.full_name,
        code: p.employee_code,
        officeId: p.office_id,
        officeCode: p.office_code,
        gradeId: p.grade_id,
        gradeSlug: p.grade_slug,
        gradeName: p.grade_name,
        joinedOn: p.date_of_joining,
        exitedOn: p.date_of_exit,
        reportsToName: p.reports_to_name,
      }));
    const ids = people.map((p) => p.id);
    const calendar = await loadCalendar(client, f.from, f.to, ids);

    const { rows: hs } = await client.query<{
      employee_id: string;
      day: string;
      status: TsHeaderFact['status'];
      locked: boolean;
      not_filed: boolean;
      reopened: boolean;
      first_submitted_at: Date | null;
    }>(
      `SELECT employee_id, work_day::text AS day, status, locked_at IS NOT NULL AS locked, not_filed,
              reopened_at IS NOT NULL AS reopened, first_submitted_at
         FROM hsdg.timesheet_days
        WHERE employee_id = ANY ($1::uuid[]) AND work_day BETWEEN $2::date AND $3::date`,
      [ids, f.from, f.to],
    );
    const headers: TsHeaderFact[] = hs.map((r) => ({
      employeeId: r.employee_id,
      day: r.day,
      status: r.status,
      locked: r.locked,
      notFiled: r.not_filed,
      reopened: r.reopened,
      firstSubmittedAt: r.first_submitted_at,
    }));

    const args: unknown[] = [ids, f.from, f.to];
    const where: string[] = [];
    const arg = (v: unknown): string => {
      args.push(v);
      return `$${args.length}`;
    };
    if (f.partnerId) where.push(`e.engagement_partner_id = ${arg(f.partnerId)}`);
    if (f.entityId) where.push(`COALESCE(e.entity_id, ot.entity_id) = ${arg(f.entityId)}`);
    if (f.engagementType) where.push(`e.engagement_type = ${arg(f.engagementType)}`);
    const { rows: ls } = await client.query<{
      id: string;
      employee_id: string;
      day: string;
      line_kind: TsLineFact['kind'];
      engagement_id: string | null;
      engagement_code: string | null;
      client_id: string | null;
      client_name: string | null;
      partner_id: string | null;
      task_id: string | null;
      activity_code: string;
      activity_name: string;
      minutes: number;
      status: TsLineFact['status'];
      derived_class: TsLineFact['derivedClass'];
      billing_class: TsLineFact['billingClass'];
      written_off: boolean;
      approver_id: string | null;
      approver_name: string | null;
      submitted_at: Date | null;
      return_count: number;
    }>(
      `SELECT l.id, l.employee_id, l.work_day::text AS day, l.line_kind, l.engagement_id,
              e.engagement_code, COALESCE(e.entity_id, ot.entity_id) AS client_id,
              COALESCE(ent.legal_name, oent.legal_name) AS client_name,
              e.engagement_partner_id AS partner_id, l.task_id, l.activity_code, ac.name AS activity_name,
              l.minutes, l.status, l.derived_class, l.billing_class, l.written_off,
              l.approver_employee_id AS approver_id, hsdg.ts_name(l.approver_employee_id) AS approver_name,
              l.submitted_at, l.return_count
         FROM hsdg.timesheet_lines l
         JOIN hsdg.timesheet_activity_codes ac ON ac.code = l.activity_code
         LEFT JOIN hsdg.engagements e ON e.id = l.engagement_id
         LEFT JOIN hsdg.entities ent ON ent.id = e.entity_id
         LEFT JOIN hsdg.one_time_tasks ot ON ot.id = l.one_time_task_id
         LEFT JOIN hsdg.entities oent ON oent.id = ot.entity_id
        WHERE l.employee_id = ANY ($1::uuid[]) AND l.work_day BETWEEN $2::date AND $3::date
          ${where.length ? `AND ${where.join(' AND ')}` : ''}`,
      args,
    );
    const lines: TsLineFact[] = ls.map((r) => ({
      id: r.id,
      employeeId: r.employee_id,
      day: r.day,
      kind: r.line_kind,
      engagementId: r.engagement_id,
      engagementCode: r.engagement_code,
      clientId: r.client_id,
      clientName: r.client_name,
      partnerId: r.partner_id,
      taskId: r.task_id,
      activityCode: r.activity_code,
      activityName: r.activity_name,
      minutes: r.minutes,
      status: r.status,
      derivedClass: r.derived_class,
      billingClass: r.billing_class,
      writtenOff: r.written_off,
      approverId: r.approver_id,
      approverName: r.approver_name,
      submittedAt: r.submitted_at,
      returnCount: r.return_count,
    }));

    /** The engagement filters, numbered after the query's own `base` parameters. */
    const engFilter = (base: number): { sql: string; args: unknown[] } => {
      const a: unknown[] = [];
      const w: string[] = [];
      const p = (v: unknown): string => {
        a.push(v);
        return `$${base + a.length}`;
      };
      if (f.partnerId) w.push(`e.engagement_partner_id = ${p(f.partnerId)}`);
      if (f.entityId) w.push(`e.entity_id = ${p(f.entityId)}`);
      if (f.engagementType) w.push(`e.engagement_type = ${p(f.engagementType)}`);
      return { sql: w.length ? `AND ${w.join(' AND ')}` : '', args: a };
    };

    let tasks: TsTaskFact[] = [];
    if (need.tasks && ids.length) {
      const ew = engFilter(4);
      const { rows } = await client.query<{
        id: string;
        title: string;
        assignee_id: string | null;
        assignee_name: string | null;
        engagement_id: string;
        engagement_code: string;
        client_name: string;
        status: string;
        due_date: string | null;
        completed_day: string | null;
        budget_minutes: number | null;
      }>(
        `SELECT t.id, t.title, t.assigned_to_employee_id AS assignee_id,
                hsdg.ts_name(t.assigned_to_employee_id) AS assignee_name, e.id AS engagement_id,
                e.engagement_code, ent.legal_name AS client_name, t.status, t.due_date::text,
                (t.completed_at AT TIME ZONE 'Asia/Kolkata')::date::text AS completed_day, t.budget_minutes
           FROM hsdg.tasks t
           JOIN hsdg.engagements e ON e.id = t.engagement_id
           JOIN hsdg.entities ent ON ent.id = e.entity_id
          WHERE t.assigned_to_employee_id = ANY ($1::uuid[])
            AND ((t.status = 'done' AND (t.completed_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN $2::date AND $3::date)
                 OR (t.status NOT IN ('done', 'cancelled') AND t.due_date < $4::date))
            ${ew.sql}
          LIMIT 5000`,
        [ids, f.from, f.to, today, ...ew.args],
      );
      const use = await budgetUse(
        client,
        rows.map((r) => r.id),
        [],
      );
      tasks = rows.map((r) => {
        const u = use.get(`task:${r.id}`);
        return {
          id: r.id,
          title: r.title,
          assigneeId: r.assignee_id,
          assigneeName: r.assignee_name,
          engagementId: r.engagement_id,
          engagementCode: r.engagement_code,
          clientName: r.client_name,
          status: r.status,
          dueDate: r.due_date,
          completedDay: r.completed_day,
          budgetMinutes: r.budget_minutes,
          usedMinutes: (u?.approved ?? 0) + (u?.pending ?? 0),
        };
      });
    }

    let engagements: TsEngagementFact[] = [];
    if (need.engagements) {
      const ew = engFilter(4);
      const { rows } = await client.query<{
        id: string;
        code: string;
        client_id: string;
        client_name: string;
        partner_name: string | null;
        manager_name: string | null;
        office_code: string | null;
        status: string;
        budget_minutes: number | null;
      }>(
        `SELECT e.id, e.engagement_code AS code, e.entity_id AS client_id, ent.legal_name AS client_name,
                hsdg.ts_name(e.engagement_partner_id) AS partner_name,
                hsdg.ts_name(e.engagement_manager_id) AS manager_name, o.code AS office_code,
                e.status, e.budget_minutes
           FROM hsdg.engagements e
           JOIN hsdg.entities ent ON ent.id = e.entity_id
           LEFT JOIN hsdg.offices o ON o.id = e.office_id
          WHERE (e.id IN (SELECT l.engagement_id FROM hsdg.timesheet_lines l
                           WHERE l.employee_id = ANY ($1::uuid[])
                             AND l.work_day BETWEEN $2::date AND $3::date)
                 OR (e.budget_minutes IS NOT NULL AND e.status <> ALL ($4::text[])))
            ${ew.sql}
          ORDER BY e.engagement_code
          LIMIT 3000`,
        [ids, f.from, f.to, CLOSED_ENGAGEMENT, ...ew.args],
      );
      const use = await budgetUse(
        client,
        [],
        rows.map((r) => r.id),
      );
      engagements = rows.map((r) => {
        const u = use.get(`engagement:${r.id}`);
        return {
          id: r.id,
          code: r.code,
          clientId: r.client_id,
          clientName: r.client_name,
          partnerName: r.partner_name,
          managerName: r.manager_name,
          officeCode: r.office_code,
          status: r.status,
          budgetMinutes: r.budget_minutes,
          approvedMinutes: u?.approved ?? 0,
          pendingMinutes: u?.pending ?? 0,
        };
      });
    }

    const months = new Set<string>();
    for (let d = f.from.slice(0, 7); d <= f.to.slice(0, 7);) {
      months.add(d);
      const [y, m] = d.split('-').map(Number) as [number, number];
      d = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
    }
    const { rows: rs } = await client.query<{
      employee_id: string;
      month: string;
      rating: number;
      note: string | null;
      rated_by_name: string | null;
    }>(
      `SELECT employee_id, month, rating, note, hsdg.ts_name(rated_by_employee_id) AS rated_by_name
         FROM hsdg.timesheet_ratings WHERE employee_id = ANY ($1::uuid[]) AND month = ANY ($2::text[])`,
      [ids, [...months]],
    );
    const ratings: TsRating[] = rs.map((r) => ({
      employeeId: r.employee_id,
      month: r.month,
      rating: r.rating,
      note: r.note,
      ratedByName: r.rated_by_name,
    }));

    const data: TsReportData = {
      from: f.from,
      to: f.to,
      now,
      settings,
      people,
      calendar,
      headers,
      lines,
      tasks,
      engagements,
      ratings,
    };
    if (need.money) {
      data.money = await moneyFacts(client, f.from, f.to, {
        ...(f.partnerId ? { partnerId: f.partnerId } : {}),
        ...(f.entityId ? { entityId: f.entityId } : {}),
      });
      const engIds = new Set(engagements.map((e) => e.id));
      data.money = data.money.filter((m) => engIds.has(m.engagementId));
      const lineEmployees = [...new Set(lines.map((l) => l.employeeId))];
      const book = await rateBook(client, lineEmployees);
      data.rates = book.rates.byGrade.size || book.rates.byEmployee.size ? book.rates : null;
    }
    return data;
  }
}
