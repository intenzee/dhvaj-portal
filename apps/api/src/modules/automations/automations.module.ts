import { Module } from '@nestjs/common';
import { NotificationsModule } from '../notifications/notifications.module';
import { AutomationsController } from './automations.controller';
import { AutomationsScheduler } from './automations.scheduler';
import { AutomationsService } from './automations.service';

/** Automations AU-01, AU-03, AU-05, AU-09 (docs/automations-plan.md). */
@Module({
  imports: [NotificationsModule],
  controllers: [AutomationsController],
  providers: [AutomationsService, AutomationsScheduler],
  exports: [AutomationsService, AutomationsScheduler],
})
export class AutomationsModule {}
