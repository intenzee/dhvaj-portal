import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { SchedulerRegistry } from '@nestjs/schedule';
import { CronJob } from 'cron';
import type { PoolClient } from 'pg';
import {
  NOTIFICATION_TYPE,
  SYSTEM_ROLE,
  addDays,
  daysBetween,
  istDayOf,
  istTimeOf,
  isoWeekday,
  weekLocksAt,
  weekStartOf,
  type TimesheetSettings,
} from '@hsdg/contracts';
import { DatabaseService } from '../../database/database.service';
import type { RlsContext } from '../../database/rls-context';
import { AppConfigService } from '../../config/config.module';
import { NotificationsService } from '../notifications/notifications.service';
import { PushService, type ReminderPush } from '../live/push.service';
import {
  dayKindOf,
  isRequiredDay,
  loadCalendar,
  loadPeople,
  loadSettings,
  type PersonRowFull,
} from './timesheet.repo';
import { logOnce, partnersFor } from './timesheet.service';

const SYSTEM: RlsContext = { userId: '', role: SYSTEM_ROLE, officeId: '' };
const ON_STAFF = new Set(['active', 'on_leave', 'notice_period']);

export interface TimesheetRunResult {
  locked: number;
  notFiled: number;
  reminders: number;
}

/** The days each person still owes in [from, to] (required, not yet submitted). */
export async function owedDays(
  client: PoolClient,
  settings: TimesheetSettings,
  people: PersonRowFull[],
  from: string,
  to: string,
): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (!people.length || to < from) return out;
  const start = from < settings.goLiveOn ? settings.goLiveOn : from;
  if (to < start) return out;
  const ids = people.map((p) => p.id);
  const cal = await loadCalendar(client, start, to, ids);
  const { rows } = await client.query<{
    employee_id: string;
    day: string;
    status: string;
    not_filed: boolean;
  }>(
    `SELECT employee_id, work_day::text AS day, status, not_filed FROM hsdg.timesheet_days
      WHERE employee_id = ANY ($1::uuid[]) AND work_day BETWEEN $2::date AND $3::date`,
    [ids, start, to],
  );
  const filed = new Set(
    rows
      .filter((r) => !r.not_filed && (r.status === 'submitted' || r.status === 'approved'))
      .map((r) => `${r.employee_id}:${r.day}`),
  );
  for (const p of people) {
    const owed = daysBetween(start, to).filter(
      (d) => isRequiredDay(dayKindOf(d, p, cal, settings)) && !filed.has(`${p.id}:${d}`),
    );
    if (owed.length) out.set(p.id, owed);
  }
  return out;
}

const short = (days: string[]): string =>
  days.map((d) => d.slice(5).split('-').reverse().join('/')).join(', ');

/**
 * Every 15 minutes: the week's lock (approved days locked; days never
 * submitted marked Not filed), and the reminders at the times the timesheet
 * settings give (IST) — each sent once, logged in hsdg.timesheet_reminders.
 */
@Injectable()
export class TimesheetScheduler implements OnModuleInit {
  private readonly logger = new Logger(TimesheetScheduler.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly config: AppConfigService,
    private readonly registry: SchedulerRegistry,
    private readonly notifications: NotificationsService,
    private readonly push: PushService,
  ) {}

  onModuleInit(): void {
    if (!this.config.get('SCHEDULER_ENABLED')) return;
    const job = new CronJob(this.config.get('SCHEDULER_TIMESHEET_CRON'), () => {
      void this.db
        .runExclusive('timesheet', () => this.run())
        .catch((err: Error) =>
          this.logger.error(`Scheduled run failed: ${err.message}`, err.stack),
        );
    });
    this.registry.addCronJob(
      'timesheet',
      job as unknown as Parameters<SchedulerRegistry['addCronJob']>[1],
    );
    job.start();
  }

  /** One pass. Public for the HTTP cron trigger and tests. */
  async run(now: Date = new Date()): Promise<TimesheetRunResult> {
    // Pushed once the run has committed (a rolled-back reminder is not sent).
    const pushes: ReminderPush[] = [];
    const result = await this.db.withRlsContext(SYSTEM, async (client) => {
      const settings = await loadSettings(client);
      const people = (await loadPeople(client, null)).filter(
        (p) => ON_STAFF.has(p.employment_status) && p.has_login,
      );
      const lock = await this.lock(client, settings, people, now);
      const reminders = settings.reminders.enabled
        ? await this.remind(client, settings, people, now, pushes)
        : 0;
      if (lock.locked || lock.notFiled || reminders) {
        this.logger.log(
          `Timesheets: ${lock.locked} locked, ${lock.notFiled} not filed, ${reminders} reminder(s).`,
        );
      }
      return { ...lock, reminders };
    });
    if (pushes.length) await this.push.remind(pushes);
    return result;
  }

  /** Weeks whose lock moment has passed (the last four): lock them. */
  private async lock(
    client: PoolClient,
    settings: TimesheetSettings,
    people: PersonRowFull[],
    now: Date,
  ): Promise<{ locked: number; notFiled: number }> {
    let locked = 0;
    let notFiled = 0;
    const thisWeek = weekStartOf(istDayOf(now));
    for (let i = 1; i <= 4; i++) {
      const ws = addDays(thisWeek, -7 * i);
      const we = addDays(ws, 6);
      if (we < settings.goLiveOn || weekLocksAt(ws, settings.lockWeekday) > now) continue;
      const r = await client.query(
        `UPDATE hsdg.timesheet_days SET locked_at = now(), version = version + 1
          WHERE work_day BETWEEN $1::date AND $2::date AND status = 'approved' AND locked_at IS NULL`,
        [ws, we],
      );
      locked += r.rowCount ?? 0;
      const owed = await owedDays(client, settings, people, ws, we);
      for (const [employeeId, days] of owed) {
        for (const d of days) {
          // A day a partner reopened stays open; a submitted or returned one waits for review.
          const n = await client.query(
            `INSERT INTO hsdg.timesheet_days (employee_id, work_day, not_filed, locked_at)
             VALUES ($1, $2::date, true, now())
             ON CONFLICT (employee_id, work_day) DO UPDATE
               SET not_filed = true, locked_at = now(), version = hsdg.timesheet_days.version + 1
               WHERE hsdg.timesheet_days.status = 'draft' AND hsdg.timesheet_days.submitted_at IS NULL
                 AND hsdg.timesheet_days.reopened_at IS NULL AND hsdg.timesheet_days.locked_at IS NULL`,
            [employeeId, d],
          );
          notFiled += n.rowCount ?? 0;
        }
      }
    }
    return { locked, notFiled };
  }

  private async remind(
    client: PoolClient,
    s: TimesheetSettings,
    people: PersonRowFull[],
    now: Date,
    pushes: ReminderPush[],
  ): Promise<number> {
    const today = istDayOf(now);
    const t = istTimeOf(now);
    const r = s.reminders;
    const wd = isoWeekday(today);
    const lastWeek = addDays(weekStartOf(today), -7);
    const lastWeekEnd = addDays(lastWeek, 6);
    let sent = 0;
    const send = async (
      to: string,
      kind: string,
      key: string,
      channel: string,
      type: (typeof NOTIFICATION_TYPE)[keyof typeof NOTIFICATION_TYPE],
      title: string,
      body: string,
      objectType: string,
    ): Promise<boolean> => {
      if (!(await logOnce(client, to, kind, key, channel))) return false;
      await this.notifications.emitWith(client, SYSTEM, {
        type,
        recipientEmployeeIds: [to],
        title,
        body,
        objectType,
        dedupKey: `ts_${kind}:${to}:${key}`,
        link: null,
        sweep: true,
      });
      sent += 1;
      return true;
    };

    // Today not submitted, at the end of the day.
    if (t >= r.dailyAt) {
      const owed = await owedDays(client, s, people, today, today);
      const title = 'Submit today’s timesheet';
      const body = 'Log what you worked on today and submit it.';
      for (const id of owed.keys()) {
        const fresh = await send(
          id,
          'daily',
          today,
          this.push.enabled ? 'in_app+push' : 'in_app',
          NOTIFICATION_TYPE.timesheetReminder,
          title,
          body,
          'timesheet_day',
        );
        if (fresh && this.push.enabled) {
          pushes.push({
            employeeId: id,
            key: `ts-daily-${today}`,
            title,
            body,
            url: `/attendance?tab=timesheet&day=${today}`,
          });
        }
      }
    }
    // The last working day still missing, next morning.
    if (t >= r.nextDayAt) {
      const owed = await owedDays(client, s, people, addDays(today, -3), addDays(today, -1));
      for (const [id, days] of owed) {
        const d = days[days.length - 1]!;
        await send(
          id,
          'next_day',
          d,
          'in_app+email',
          NOTIFICATION_TYPE.timesheetReminder,
          `Your timesheet for ${short([d])} is missing`,
          'Fill it in and submit — the week locks soon.',
          'timesheet_day',
        );
      }
    }
    // Monday: last week's missing days, and each manager's team digest.
    if (wd === 1 && t >= r.weeklyAt) {
      const owed = await owedDays(client, s, people, lastWeek, lastWeekEnd);
      const byManager = new Map<string, { name: string; days: string[] }[]>();
      for (const p of people) {
        const days = owed.get(p.id);
        if (!days) continue;
        await send(
          p.id,
          'weekly',
          lastWeek,
          'in_app+email',
          NOTIFICATION_TYPE.timesheetReminder,
          `${days.length} day${days.length === 1 ? '' : 's'} missing from last week`,
          `${short(days)} — submit them before the week locks.`,
          'timesheet_day',
        );
        if (p.reports_to_id) {
          const l = byManager.get(p.reports_to_id) ?? [];
          l.push({ name: p.full_name, days });
          byManager.set(p.reports_to_id, l);
        }
      }
      for (const [mgr, team] of byManager) {
        await send(
          mgr,
          'manager_digest',
          lastWeek,
          'in_app+email',
          NOTIFICATION_TYPE.timesheetTeamDigest,
          `${team.length} of your team ${team.length === 1 ? 'has' : 'have'} days missing from last week`,
          team
            .map((x) => `${x.name}: ${short(x.days)}`)
            .join('; ')
            .slice(0, 900),
          'timesheet_team',
        );
      }
    }
    // Wednesday (the lock day by default): last week still not in — the manager is copied.
    if (wd === 3 && t >= r.escalationAt) {
      const owed = await owedDays(client, s, people, lastWeek, lastWeekEnd);
      for (const p of people) {
        const days = owed.get(p.id);
        if (!days) continue;
        await send(
          p.id,
          'escalation',
          lastWeek,
          'in_app+email',
          NOTIFICATION_TYPE.timesheetReminder,
          `Last week’s timesheet is still incomplete`,
          `${short(days)} — it locks tonight; after that a partner must reopen it.`,
          'timesheet_day',
        );
        if (p.reports_to_id) {
          await send(
            p.reports_to_id,
            'escalation',
            `${lastWeek}:${p.id}`,
            'in_app+email',
            NOTIFICATION_TYPE.timesheetTeamDigest,
            `${p.full_name}’s timesheet for last week is incomplete`,
            short(days),
            'timesheet_team',
          );
        }
      }
    }
    // Friday: the partners hear of last week's gaps, by branch.
    if (wd === 5 && t >= r.partnerDigestAt) {
      const owed = await owedDays(client, s, people, lastWeek, lastWeekEnd);
      const byOffice = new Map<
        string,
        { office: string | null; code: string | null; names: string[] }
      >();
      for (const p of people) {
        if (!owed.has(p.id)) continue;
        const k = p.office_id ?? '';
        const e = byOffice.get(k) ?? { office: p.office_id, code: p.office_code, names: [] };
        e.names.push(p.full_name);
        byOffice.set(k, e);
      }
      for (const [k, e] of byOffice) {
        const partners = await partnersFor(client, {
          id: '00000000-0000-0000-0000-000000000000',
          office_id: e.office,
        });
        for (const partner of partners) {
          await send(
            partner,
            'partner_digest',
            `${lastWeek}:${k}`,
            'in_app+email',
            NOTIFICATION_TYPE.timesheetTeamDigest,
            `${e.names.length} ${e.code ?? ''} timesheet${e.names.length === 1 ? '' : 's'} incomplete for last week`.replace(
              '  ',
              ' ',
            ),
            e.names.join(', ').slice(0, 900),
            'timesheet_team',
          );
        }
      }
    }
    // Daily: approvers with lines waiting longer than the approval days.
    if (t >= r.approverAt) {
      const { rows } = await client.query<{ approver: string; n: number; oldest: string }>(
        `SELECT approver_employee_id AS approver, count(*)::int AS n, min(work_day)::text AS oldest
           FROM hsdg.timesheet_lines
          WHERE status = 'submitted' AND approver_employee_id IS NOT NULL
            AND submitted_at < now() - make_interval(days => $1::int)
          GROUP BY 1`,
        [s.approvalSlaDays],
      );
      for (const a of rows) {
        await send(
          a.approver,
          'approval_pending',
          today,
          'in_app+email',
          NOTIFICATION_TYPE.timesheetToApprove,
          `${a.n} timesheet line${a.n === 1 ? '' : 's'} waiting over ${s.approvalSlaDays} days`,
          `The oldest is from ${short([a.oldest])}.`,
          'timesheet_approval',
        );
      }
    }
    return sent;
  }
}
