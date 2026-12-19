import { ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import {
  NOTIFICATION_TYPE,
  SYSTEM_ROLE,
  addDays,
  daysFrom,
  istDayOf,
  istTimeOf,
  isoWeekday,
  weekStartOf,
  expiryState,
  type ClientFollowUp,
  type EngagementLetterRow,
  type LeaveHandover,
  leaveHandoverText,
  type DaySummaryPerson,
  type DaySummaryView,
  type UnrecordedFiling,
  type WeekSummary,
  type WeekSummaryView,
} from '@hsdg/contracts';
import { DatabaseService } from '../../database/database.service';
import type { RlsContext } from '../../database/rls-context';
import { leaveHandoverItems } from './leave-handover';
import { NotificationsService } from '../notifications/notifications.service';
import { loadSettings } from '../timesheet/timesheet.repo';
import {
  daySummaryText,
  filingLabel,
  followUpText,
  readinessGaps,
  weekSummaryText,
} from './automations';

const SYSTEM: RlsContext = { userId: '', role: SYSTEM_ROLE, officeId: '' };

/** AU-01: the preparer's daily nudge goes out from this time (IST). */
export const UNRECORDED_NUDGE_AT = '10:00';
/** AU-05 and AU-09 go out from this time (IST). */
export const MORNING_AT = '09:30';
/** AU-01: still unrecorded this many days after the due date → the manager too. */
export const UNRECORDED_ESCALATE_DAYS = 3;
/** AU-05: the checkpoints before a due date. */
export const READINESS_DAYS = [7, 2];

interface DayRow {
  employee_id: string;
  full_name: string;
  reportee: boolean;
  on_leave: boolean;
  minutes: number;
  timesheet_status: string;
  tasks_done: number;
  tasks_done_other: number;
  done_titles: string[];
  reviews_done: number;
  sent_for_review: number;
  filings: DaySummaryPerson['filings'];
  filings_other: number;
}

interface UnrecordedRow {
  instance_id: string;
  engagement_id: string;
  client: string;
  form: string;
  period_key: string | null;
  due: string;
  preparer_id: string | null;
  preparer_name: string | null;
  manager_id: string | null;
  partner_id: string | null;
}

interface DueRow {
  instance_id: string;
  engagement_id: string;
  client: string;
  form: string;
  period_key: string | null;
  due: string;
  days_left: number;
  workflow_status: string;
  preparer_id: string | null;
  task_status: string | null;
  manager_id: string | null;
  partner_id: string | null;
  data_pending: boolean;
}

export interface AutomationsRunResult {
  daySummaries: number;
  unrecordedNudges: number;
  unrecordedEscalations: number;
  notReady: number;
  weekSummaries: number;
  followUps: number;
  leaveHandovers: number;
}

interface FollowUpRow {
  step_id: string;
  step: 'whatsapp' | 'call';
  instance_id: string;
  engagement_id: string;
  assignee_id: string | null;
  client: string;
  form: string;
  period_key: string | null;
  anchor_date: string;
  waiting_on: string | null;
  contact_name: string | null;
  phone: string | null;
}

interface MyFollowUpRow {
  id: string;
  step: 'whatsapp' | 'call';
  instance_id: string;
  engagement_id: string;
  entity_id: string;
  client: string;
  form: string;
  period_key: string | null;
  anchor_date: string;
  raised_at: Date;
  waiting_on: string | null;
  contact_name: string | null;
  phone: string | null;
}

const personOf = (r: DayRow): DaySummaryPerson => ({
  employeeId: r.employee_id,
  fullName: r.full_name,
  reportee: r.reportee,
  onLeave: r.on_leave,
  minutes: r.minutes,
  timesheetStatus: r.timesheet_status,
  tasksDone: r.tasks_done,
  tasksDoneOther: r.tasks_done_other,
  doneTitles: r.done_titles ?? [],
  reviewsDone: r.reviews_done,
  sentForReview: r.sent_for_review,
  filings: r.filings ?? [],
  filingsOther: r.filings_other,
});

const unrecordedOf = (r: UnrecordedRow): UnrecordedFiling => ({
  instanceId: r.instance_id,
  engagementId: r.engagement_id,
  client: r.client,
  form: r.form,
  periodKey: r.period_key,
  due: r.due,
  preparerId: r.preparer_id,
  preparerName: r.preparer_name,
});

/** The functions refuse with 42501 (not allowed). */
async function guard<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    const { code, message } = err as { code?: string; message?: string };
    if (code === '42501') throw new ForbiddenException(message);
    if (code === 'P0002') throw new NotFoundException(message);
    throw err;
  }
}

const dmy = (d: string): string => d.slice(0, 10).split('-').reverse().join('/');

/**
 * Automations AU-01, AU-03, AU-05, AU-09 (docs/automations-plan.md): the
 * summaries for the Managing Partner and partners, and the nudges about
 * filings. Every message is sent once (the notification's dedup key).
 */
@Injectable()
export class AutomationsService {
  private readonly logger = new Logger(AutomationsService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly notifications: NotificationsService,
  ) {}

  // ── Reads (the person themself) ─────────────────────────────────────────

  async daySummary(ctx: RlsContext, me: string, day: string): Promise<DaySummaryView> {
    return guard(() => this.db.withRlsContext(ctx, (client) => this.dayOf(client, me, day)));
  }

  /** AU-06: the caller's open client follow-ups, for My Work. */
  async myFollowUps(ctx: RlsContext): Promise<ClientFollowUp[]> {
    const { rows } = await this.db.withRlsContext(ctx, (client) =>
      client.query<MyFollowUpRow>(`SELECT * FROM hsdg.my_client_follow_ups()`),
    );
    return rows.map((r) => ({
      id: r.id,
      step: r.step,
      instanceId: r.instance_id,
      engagementId: r.engagement_id,
      entityId: r.entity_id,
      client: r.client,
      form: r.form,
      periodKey: r.period_key,
      waitingSince: String(r.anchor_date).slice(0, 10),
      raisedAt: r.raised_at.toISOString(),
      waitingOn: r.waiting_on,
      contactName: r.contact_name,
      phone: r.phone,
    }));
  }

  /** AU-06: "Called" / "Reminded" — the assignee closes their own follow-up. */
  async followUpDone(ctx: RlsContext, id: string): Promise<void> {
    const { rows } = await this.db.withRlsContext(ctx, (client) =>
      client.query<{ ok: boolean }>(`SELECT hsdg.client_follow_up_done($1) AS ok`, [id]),
    );
    if (!rows[0]?.ok) throw new NotFoundException('No open follow-up of yours with that id.');
  }

  /**
   * AU-07 — the engagement letter register: every engagement the caller can
   * see that is accepted or running, with its letter and validity, soonest
   * expiry first and missing dates flagged.
   */
  async engagementLetters(ctx: RlsContext, today: string): Promise<EngagementLetterRow[]> {
    const { rows } = await this.db.withRlsContext(ctx, (client) =>
      client.query<{
        id: string;
        engagement_code: string;
        engagement_name: string | null;
        client: string;
        partner_name: string | null;
        reference: string | null;
        letter_date: string | null;
        valid_until: string | null;
        version: number;
      }>(
        `SELECT g.id, g.engagement_code, g.period_label AS engagement_name, ent.legal_name AS client,
                p.full_name AS partner_name, g.mandate_letter_reference AS reference,
                g.mandate_letter_date::text AS letter_date,
                g.mandate_letter_valid_until::text AS valid_until, g.version
           FROM hsdg.engagements g
           JOIN hsdg.entities ent ON ent.id = g.entity_id
           LEFT JOIN hsdg.employees p ON p.id = g.engagement_partner_id
          WHERE g.status IN ('accepted', 'active', 'on_hold', 'completed')
          ORDER BY g.mandate_letter_valid_until NULLS LAST, ent.legal_name, g.engagement_code
          LIMIT 2000`,
      ),
    );
    return rows.map((r) => ({
      engagementId: r.id,
      engagementCode: r.engagement_code,
      engagementName: r.engagement_name,
      client: r.client,
      partnerName: r.partner_name,
      reference: r.reference,
      letterDate: r.letter_date,
      validUntil: r.valid_until,
      daysLeft: r.valid_until ? daysFrom(today, r.valid_until) : null,
      state: expiryState(r.valid_until, today),
      version: r.version,
    }));
  }

  async weekSummary(ctx: RlsContext, me: string, from: string): Promise<WeekSummaryView> {
    return guard(() => this.db.withRlsContext(ctx, (client) => this.weekOf(client, me, from)));
  }

  private async dayOf(client: PoolClient, me: string, day: string): Promise<DaySummaryView> {
    const { rows } = await client.query<DayRow>(`SELECT * FROM hsdg.day_summary($1, $2::date)`, [
      me,
      day,
    ]);
    const { rows: un } = await client.query<UnrecordedRow>(
      `SELECT * FROM hsdg.unrecorded_filings($1, $2::date)`,
      [me, day],
    );
    const people = rows.map(personOf);
    const unrecorded = un.map(unrecordedOf);
    return { day, people, unrecorded, ...daySummaryText(people, unrecorded) };
  }

  private async weekOf(client: PoolClient, me: string, from: string): Promise<WeekSummaryView> {
    const to = addDays(from, 6);
    const { rows } = await client.query<{ s: WeekSummary }>(
      `SELECT hsdg.week_summary($1, $2::date, $3::date) AS s`,
      [me, from, to],
    );
    const raw = rows[0]!.s;
    const summary = Object.fromEntries(
      Object.entries(raw).map(([k, v]) => [
        k,
        typeof v === 'string' && k !== 'scope' ? Number(v) : v,
      ]),
    ) as unknown as WeekSummary;
    return { from, to, summary, ...weekSummaryText(summary) };
  }

  // ── The scheduled pass ──────────────────────────────────────────────────

  /** One pass, every 15 minutes. Public for the HTTP cron trigger and tests. */
  async run(now: Date = new Date()): Promise<AutomationsRunResult> {
    const today = istDayOf(now);
    const t = istTimeOf(now);
    const result: AutomationsRunResult = {
      daySummaries: 0,
      unrecordedNudges: 0,
      unrecordedEscalations: 0,
      notReady: 0,
      weekSummaries: 0,
      followUps: 0,
      leaveHandovers: 0,
    };
    await this.db.withRlsContext(SYSTEM, async (client) => {
      const working = await this.isWorkingDay(client, today);
      const settings = await loadSettings(client);
      const recipients = (
        await client.query<{ employee_id: string; kind: string }>(
          `SELECT * FROM hsdg.summary_recipients()`,
        )
      ).rows;

      if (working && t >= MORNING_AT) {
        result.notReady = await this.readiness(client, today);
      }
      if (working && t >= UNRECORDED_NUDGE_AT) {
        const n = await this.unrecorded(client, today, recipients);
        result.unrecordedNudges = n.nudges;
        result.unrecordedEscalations = n.escalations;
      }
      if (working && t >= UNRECORDED_NUDGE_AT) {
        result.followUps = await this.followUps(client, today);
      }
      // AU-08: the morning a leave starts, if its work is still with them.
      if (t >= MORNING_AT) {
        result.leaveHandovers = await this.leaveStarting(client, today);
      }
      // AU-03: with the timesheet's end-of-day reminder (18:30 by default).
      if (working && t >= settings.reminders.dailyAt) {
        for (const r of recipients) {
          const view = await this.dayOf(client, r.employee_id, today);
          result.daySummaries += await this.notifications.emitWith(client, SYSTEM, {
            type: NOTIFICATION_TYPE.daySummary,
            recipientEmployeeIds: [r.employee_id],
            title: view.title,
            body: view.body.slice(0, 3900),
            objectType: 'day_summary',
            dedupKey: `day_summary:${today}`,
            link: null,
            sweep: true,
          });
        }
      }
      // AU-09: Monday morning, last week.
      if (isoWeekday(today) === 1 && t >= MORNING_AT) {
        const from = addDays(weekStartOf(today), -7);
        for (const r of recipients) {
          const view = await this.weekOf(client, r.employee_id, from);
          result.weekSummaries += await this.notifications.emitWith(client, SYSTEM, {
            type: NOTIFICATION_TYPE.weekSummary,
            recipientEmployeeIds: [r.employee_id],
            title: view.title,
            body: view.body,
            objectType: 'week_summary',
            dedupKey: `week_summary:${from}`,
            link: null,
            sweep: true,
          });
        }
      }
    });
    const sent = Object.values(result).reduce((a, b) => a + b, 0);
    if (sent) this.logger.log(`Automations: ${JSON.stringify(result)}`);
    return result;
  }

  private async isWorkingDay(client: PoolClient, day: string): Promise<boolean> {
    const { rows } = await client.query<{ ok: boolean }>(
      `SELECT hsdg.automations_working_day($1::date) AS ok`,
      [day],
    );
    return rows[0]?.ok ?? true;
  }

  /**
   * AU-01: each preparer, once a day, the filings past due that nobody has
   * recorded — worded "filed? record it", since it is often filed already. After
   * a few days, the engagement manager (else partner) once per filing.
   */
  private async unrecorded(
    client: PoolClient,
    today: string,
    recipients: { employee_id: string; kind: string }[],
  ): Promise<{ nudges: number; escalations: number }> {
    const mp = recipients.find((r) => r.kind === 'all');
    if (!mp) return { nudges: 0, escalations: 0 };
    const { rows } = await client.query<UnrecordedRow>(
      `SELECT * FROM hsdg.unrecorded_filings($1, $2::date)`,
      [mp.employee_id, today],
    );
    let nudges = 0;
    let escalations = 0;
    const byPreparer = new Map<string, UnrecordedRow[]>();
    for (const r of rows) {
      const who = r.preparer_id ?? r.manager_id ?? r.partner_id;
      if (!who) continue;
      const l = byPreparer.get(who) ?? [];
      l.push(r);
      byPreparer.set(who, l);
    }
    for (const [who, list] of byPreparer) {
      const lines = list
        .slice(0, 15)
        .map(
          (r) =>
            `${filingLabel({ form: r.form, periodKey: r.period_key, client: r.client })} — due ${dmy(r.due)}`,
        );
      const more = list.length > 15 ? `\n…and ${list.length - 15} more` : '';
      nudges += await this.notifications.emitWith(client, SYSTEM, {
        type: NOTIFICATION_TYPE.filingUnrecorded,
        recipientEmployeeIds: [who],
        title: `Filed? Record ${list.length === 1 ? 'it' : `these ${list.length}`} — filed date and ARN`,
        body:
          `${list.length === 1 ? 'This filing is' : 'These filings are'} past the due date with no filing record. ` +
          `If filed, record the date it was actually filed — late fees go by that date, not today's.\n` +
          lines.join('\n') +
          more,
        objectType: list.length === 1 ? 'compliance_instance' : 'filing_unrecorded',
        objectId: list.length === 1 ? list[0]!.instance_id : null,
        engagementId: list.length === 1 ? list[0]!.engagement_id : null,
        dedupKey: `filing_unrecorded:${today}`,
        sweep: true,
      });
    }
    for (const r of rows) {
      const overdueBy = Math.round((Date.parse(today) - Date.parse(r.due)) / 86_400_000);
      const boss = r.manager_id ?? r.partner_id;
      if (overdueBy < UNRECORDED_ESCALATE_DAYS || !boss || boss === r.preparer_id) continue;
      const what = filingLabel({ form: r.form, periodKey: r.period_key, client: r.client });
      escalations += await this.notifications.emitWith(client, SYSTEM, {
        type: NOTIFICATION_TYPE.filingUnrecorded,
        recipientEmployeeIds: [boss],
        title: `Still no filing record — ${what}`,
        body: `Due ${dmy(r.due)}, ${overdueBy} days ago${
          r.preparer_name ? `; preparer ${r.preparer_name}` : ''
        }. Filed and not recorded, or not filed?`,
        objectType: 'compliance_instance',
        objectId: r.instance_id,
        engagementId: r.engagement_id,
        dedupKey: `filing_unrecorded_escalated:${r.instance_id}`,
        sweep: true,
      });
    }
    return { nudges, escalations };
  }

  /** AU-06: WhatsApp at day 3, a call at day 5 — to whoever is chasing the client. */
  private async followUps(client: PoolClient, today: string): Promise<number> {
    const { rows } = await client.query<FollowUpRow>(
      `SELECT * FROM hsdg.client_chase_scan($1::date)`,
      [today],
    );
    let sent = 0;
    for (const r of rows) {
      if (!r.assignee_id) continue;
      const text = followUpText({
        step: r.step,
        client: r.client,
        what: filingLabel({ form: r.form, periodKey: r.period_key, client: r.client }),
        waitingSince: dmy(String(r.anchor_date)),
        waitingOn: r.waiting_on,
        contactName: r.contact_name,
        phone: r.phone,
      });
      sent += await this.notifications.emitWith(client, SYSTEM, {
        type: NOTIFICATION_TYPE.clientFollowUp,
        recipientEmployeeIds: [r.assignee_id],
        title: text.title,
        body: text.body,
        objectType: 'compliance_instance',
        objectId: r.instance_id,
        engagementId: r.engagement_id,
        dedupKey: `client_follow_up:${r.step_id}`,
        sweep: true,
      });
    }
    return sent;
  }

  /** AU-08: once, on the first day of leave, if work due in it is still theirs. */
  private async leaveStarting(client: PoolClient, today: string): Promise<number> {
    const { rows } = await client.query<{
      leave_id: string;
      employee_name: string;
      manager_id: string | null;
      from_day: string;
      to_day: string;
      open_items: number;
    }>(
      `SELECT leave_id, employee_name, manager_id, from_day::text, to_day::text, open_items
         FROM hsdg.leave_handover_starting($1::date)`,
      [today],
    );
    let sent = 0;
    for (const r of rows) {
      if (!r.manager_id || r.open_items === 0) continue;
      const text = leaveHandoverText({
        when: 'starting',
        name: r.employee_name,
        from: r.from_day,
        to: r.to_day,
        items: r.open_items,
      });
      sent += await this.notifications.emitWith(client, SYSTEM, {
        type: NOTIFICATION_TYPE.leaveHandover,
        recipientEmployeeIds: [r.manager_id],
        title: text.title,
        body: text.body,
        objectType: 'leave_request',
        objectId: r.leave_id,
        dedupKey: `leave_handover_start:${r.leave_id}`,
        link: null,
        sweep: true,
      });
    }
    return sent;
  }

  /**
   * AU-08 — the Team work "Leave handover" card: approved leaves of the
   * people whose work the caller looks after, each with what falls due in it.
   */
  async leaveHandovers(ctx: RlsContext, today: string): Promise<LeaveHandover[]> {
    return this.db.withRlsContext(ctx, async (client) => {
      const { rows: leaves } = await client.query<{
        leave_id: string;
        employee_id: string;
        employee_name: string;
        leave_type: string;
        from_day: string;
        to_day: string;
        days: string;
      }>(
        `SELECT leave_id, employee_id, employee_name, leave_type, from_day::text, to_day::text, days
           FROM hsdg.my_leave_handovers($1::date)`,
        [today],
      );
      const out: LeaveHandover[] = [];
      for (const l of leaves) {
        out.push({
          leaveId: l.leave_id,
          employeeId: l.employee_id,
          employeeName: l.employee_name,
          leaveType: l.leave_type,
          fromDay: l.from_day,
          toDay: l.to_day,
          days: Number(l.days),
          items: await leaveHandoverItems(client, l.leave_id),
        });
      }
      return out;
    });
  }

  /** AU-05: 7 and 2 days before a due date, what is still missing — to the preparer and manager. */
  private async readiness(client: PoolClient, today: string): Promise<number> {
    const { rows } = await client.query<DueRow>(
      `SELECT * FROM hsdg.filings_due_check($1::date, $2::int[])`,
      [today, READINESS_DAYS],
    );
    let sent = 0;
    for (const r of rows) {
      const gaps = readinessGaps({
        workflowStatus: r.workflow_status,
        preparerId: r.preparer_id,
        taskStatus: r.task_status,
        dataPending: r.data_pending,
      });
      if (!gaps.length) continue;
      const what = filingLabel({ form: r.form, periodKey: r.period_key, client: r.client });
      const to = [
        ...new Set([r.preparer_id, r.manager_id ?? r.partner_id].filter((x): x is string => !!x)),
      ];
      sent += await this.notifications.emitWith(client, SYSTEM, {
        type: NOTIFICATION_TYPE.filingNotReady,
        recipientEmployeeIds: to,
        title: `Due in ${r.days_left} days, not ready — ${what}`,
        body: `Due ${dmy(r.due)}: ${gaps.join(', ')}.`,
        objectType: 'compliance_instance',
        objectId: r.instance_id,
        engagementId: r.engagement_id,
        dedupKey: `filing_not_ready:${r.instance_id}:${r.days_left}`,
        sweep: true,
      });
    }
    return sent;
  }
}
