import { Module } from '@nestjs/common';
import { IdentityModule } from '../identity/identity.module';
import { LiveModule } from '../live/live.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { TasksModule } from '../tasks/tasks.module';
import { AutomationsController } from './automations.controller';
import { AutomationsScheduler } from './automations.scheduler';
import { AutomationsService } from './automations.service';
import { WorkSummaryService } from './work-summary.service';

/** Automations AU-01, AU-03, AU-05, AU-09 (docs/automations-plan.md). */
@Module({
  imports: [IdentityModule, LiveModule, NotificationsModule, TasksModule],
  controllers: [AutomationsController],
  providers: [AutomationsService, AutomationsScheduler, WorkSummaryService],
  exports: [AutomationsService, AutomationsScheduler],
})
export class AutomationsModule {}
