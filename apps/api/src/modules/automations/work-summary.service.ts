import { Injectable, Logger } from '@nestjs/common';
import {
  ALERT_PUSH_KIND,
  FEATURE_FLAG,
  NOTIFICATION_TYPE,
  PERMISSION,
  SYSTEM_ROLE,
  TODAY_GROUP,
  istDayOf,
  istTimeOf,
  type TodayView,
} from '@hsdg/contracts';
import { FeatureFlagsService } from '../../common/feature-flags/feature-flags.service';
import { DatabaseService } from '../../database/database.service';
import type { RlsContext } from '../../database/rls-context';
import { pickEffectiveRole } from '../auth/auth.service';
import { IdentityService } from '../identity/identity.service';
import { PushService, type ReminderPush } from '../live/push.service';
import { WorkTodayService } from '../tasks/work-today.service';
import { MORNING_AT } from './automations.service';

/** The last minute (IST) the morning alert may go; an API first up later skips the day. */
export const MORNING_UNTIL = '12:00';

const SYSTEM: RlsContext = { userId: '', role: SYSTEM_ROLE, officeId: '' };

/** "3 due today, 2 overdue" and what comes first; null with nothing due. Pure — tested. */
export function workSummaryText(view: TodayView): { title: string; body: string } | null {
  const of = (group: string) => view.groups.find((g) => g.group === group);
  const today = of(TODAY_GROUP.dueToday);
  const overdue = of(TODAY_GROUP.overdue);
  const title = [
    today?.total ? `${today.total} due today` : '',
    overdue?.total ? `${overdue.total} overdue` : '',
  ]
    .filter(Boolean)
    .join(', ');
  if (!title) return null;
  return {
    title,
    body: [...(today?.items ?? []), ...(overdue?.items ?? [])]
      .slice(0, 3)
      .map((i) => `${i.title} · ${i.entityName}`)
      .join('\n'),
  };
}

/**
 * The morning alert on people's phones: what is due today and overdue, counted
 * as their Today screen counts it — the same query, run as them. Once a working
 * day, in the morning; a person with nothing due gets none. hsdg.work_summary_people hands out
 * a day's people only once, so a second run sends nothing (and a run cut short
 * is not repeated).
 */
@Injectable()
export class WorkSummaryService {
  private readonly logger = new Logger(WorkSummaryService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly flags: FeatureFlagsService,
    private readonly identity: IdentityService,
    private readonly today: WorkTodayService,
    private readonly push: PushService,
  ) {}

  /** One pass; resolves with the pushes delivered. */
  async run(now: Date = new Date()): Promise<number> {
    const day = istDayOf(now);
    const time = istTimeOf(now);
    // Before asking for the people: asking marks the day as done.
    if (!this.push.enabled || time < MORNING_AT || time > MORNING_UNTIL) return 0;
    const people = await this.db.withRlsContext(SYSTEM, async (client) => {
      const { rows } = await client.query<{ email: string }>(
        `SELECT p.email FROM hsdg.work_summary_people(
           CASE WHEN hsdg.automations_working_day($1::date) THEN $1::date END) p`,
        [day],
      );
      return rows;
    });
    const alerts: ReminderPush[] = [];
    for (const { email } of people) {
      try {
        const alert = await this.alertFor(email, day);
        if (alert) alerts.push(alert);
      } catch (err) {
        this.logger.warn(`The day's work for one person could not be read: ${String(err)}`);
      }
    }
    return this.push.remind(alerts);
  }

  private async alertFor(email: string, day: string): Promise<ReminderPush | null> {
    const p = await this.identity.loadPrincipalByEmail(email);
    if (!p?.employeeId || !p.permissions.includes(PERMISSION.engagementRead)) return null;
    const ctx: RlsContext = {
      userId: p.userId,
      role: pickEffectiveRole(p.roles) ?? '',
      roles: p.roles,
      officeId: p.officeId,
      employeeId: p.employeeId,
    };
    const text = workSummaryText(
      await this.today.today(ctx, undefined, {
        itr: this.flags.isOnFor(FEATURE_FLAG.itrDesk, p.officeCode),
      }),
    );
    return (
      text && {
        ...text,
        employeeId: p.employeeId,
        type: NOTIFICATION_TYPE.workSummary,
        kind: ALERT_PUSH_KIND.workSummary,
        key: `work-summary-${day}`,
        url: this.flags.isOnFor(FEATURE_FLAG.todayView, p.officeCode) ? '/today' : '/my-work',
      }
    );
  }
}
