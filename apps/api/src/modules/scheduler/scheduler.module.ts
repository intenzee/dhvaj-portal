import { Module } from '@nestjs/common';
import { FilingWorkspaceModule } from '../filing-workspace/filing-workspace.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { ComponentsModule } from '../components/components.module';
import { ComplianceModule } from '../compliance/compliance.module';
import { EngagementsModule } from '../engagements/engagements.module';
import { PeopleModule } from '../people/people.module';
import { PartnerPacksModule } from '../partner-packs/partner-packs.module';
import { BillingModule } from '../billing/billing.module';
import { TimesheetModule } from '../timesheet/timesheet.module';
import { AutomationsModule } from '../automations/automations.module';
import { ComplianceSchedulerService } from './compliance-scheduler.service';
import { CronController } from './cron.controller';

/**
 * Background scheduling (spec §17/§18/§24). Wires the compliance sweep
 * (NotificationsModule) and the rolling-horizon generator (ComponentsModule)
 * into config-driven cron jobs. `ScheduleModule.forRoot()` is registered once
 * in the composition root (AppModule).
 */
@Module({
  imports: [
    NotificationsModule,
    ComponentsModule,
    ComplianceModule,
    EngagementsModule,
    FilingWorkspaceModule,
    PeopleModule,
    PartnerPacksModule,
    BillingModule,
    TimesheetModule,
    AutomationsModule,
  ],
  controllers: [CronController],
  providers: [ComplianceSchedulerService],
  exports: [ComplianceSchedulerService],
})
export class SchedulerModule {}
