import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { LiveModule } from '../live/live.module';
import { TimesheetController } from './timesheet.controller';
import { TimesheetService } from './timesheet.service';
import { TimesheetReviewService } from './timesheet-review.service';
import { TimesheetSettingsService } from './timesheet-settings.service';
import { TimesheetReportsService } from './timesheet-reports.service';
import { TimesheetScheduler } from './timesheet.scheduler';
import { TimesheetTemplatesService } from './timesheet-templates.service';

/**
 * The ERP timesheet in My attendance: daily lines against engagement and
 * one-time tasks, approval, the weekly lock, budgets, reminders, the R1–R14
 * reports and the scorecard. Lines write through to the time rows billing,
 * attendance and profitability already read.
 */
@Module({
  imports: [AuditModule, NotificationsModule, LiveModule],
  controllers: [TimesheetController],
  providers: [
    TimesheetService,
    TimesheetReviewService,
    TimesheetSettingsService,
    TimesheetReportsService,
    TimesheetTemplatesService,
    TimesheetScheduler,
  ],
  exports: [TimesheetScheduler, TimesheetService],
})
export class TimesheetModule {}
