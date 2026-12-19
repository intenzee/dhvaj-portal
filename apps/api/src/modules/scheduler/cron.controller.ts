import { Controller, ForbiddenException, Get, Headers, NotFoundException } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { timingSafeEqual } from 'node:crypto';
import { AppConfigService } from '../../config/config.module';
import { Public } from '../auth/auth.decorators';
import { ComplianceSchedulerService } from './compliance-scheduler.service';
import { TimeCloserScheduler } from '../engagements/time/time-closer.scheduler';
import { MonthlyDataRequestScheduler } from '../filing-workspace/monthly-data-request.scheduler';
import { NotificationDigestScheduler } from '../notifications/notification-digest.scheduler';
import { istToday } from '../engagements/time/auto-time';
import { PeopleExitsScheduler } from '../people/people-exits.scheduler';
import { PartnerPacksScheduler, isPackDay } from '../partner-packs/partner-packs.scheduler';
import { RecurringInvoicesScheduler } from '../billing/quick/recurring-invoices.scheduler';
import { TimesheetScheduler } from '../timesheet/timesheet.scheduler';
import { AutomationsScheduler } from '../automations/automations.scheduler';

/**
 * HTTP trigger for the background jobs on hosts with no long-running process
 * (Vercel serverless), where the in-process cron never ticks. Vercel Cron calls
 * it with `Authorization: Bearer <CRON_SECRET>`. Disabled (404) unless
 * CRON_SECRET is configured; the jobs themselves are idempotent.
 */
@ApiExcludeController()
@Public()
@Throttle({ default: { limit: 5, ttl: 60_000 } })
@Controller('internal/cron')
export class CronController {
  constructor(
    private readonly config: AppConfigService,
    private readonly scheduler: ComplianceSchedulerService,
    private readonly timeCloser: TimeCloserScheduler,
    private readonly monthlyRequest: MonthlyDataRequestScheduler,
    private readonly digest: NotificationDigestScheduler,
    private readonly exits: PeopleExitsScheduler,
    private readonly packs: PartnerPacksScheduler,
    private readonly invoices: RecurringInvoicesScheduler,
    private readonly timesheet: TimesheetScheduler,
    private readonly automations: AutomationsScheduler,
  ) {}

  @Get()
  async run(@Headers('authorization') authorization?: string): Promise<{ status: 'ok' }> {
    const secret = this.config.get('CRON_SECRET');
    if (!secret) throw new NotFoundException();
    const expected = Buffer.from(`Bearer ${secret}`);
    const given = Buffer.from(authorization ?? '');
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
      throw new ForbiddenException();
    }
    await this.scheduler.runSweep();
    await this.scheduler.runHorizonRoll();
    // The monthly GST data request goes out on the 1st (IST), before the drain.
    if (istToday(new Date()).endsWith('-01')) await this.monthlyRequest.run();
    // Last month's partner packs on the 3rd (IST), before the drain sends them.
    if (isPackDay(istToday(new Date()))) await this.packs.run();
    // The monthly invoices due today (issued, or drafts), before the drain.
    await this.invoices.run();
    // Yesterday's informational notices in one message (once a day).
    await this.digest.run();
    await this.scheduler.runOutboxDrain();
    await this.scheduler.runCalendarMaintenance();
    await this.timeCloser.run();
    // Leavers whose date of exit has come: exited, login off.
    await this.exits.run();
    // Timesheets: the weekly lock and the reminders due by now (IST).
    await this.timesheet.run();
    // Automations: the day and week summaries and the filing nudges due by now.
    await this.automations.run();
    return { status: 'ok' };
  }
}
