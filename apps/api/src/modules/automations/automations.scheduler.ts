import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { SchedulerRegistry } from '@nestjs/schedule';
import { CronJob } from 'cron';
import { DatabaseService } from '../../database/database.service';
import { AppConfigService } from '../../config/config.module';
import { AutomationsService } from './automations.service';

/** Every 15 minutes (offset from the timesheet pass): the automations due by now (IST). */
export const AUTOMATIONS_CRON = '5,20,35,50 * * * *';

@Injectable()
export class AutomationsScheduler implements OnModuleInit {
  private readonly logger = new Logger(AutomationsScheduler.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly config: AppConfigService,
    private readonly registry: SchedulerRegistry,
    private readonly automations: AutomationsService,
  ) {}

  onModuleInit(): void {
    if (!this.config.get('SCHEDULER_ENABLED')) return;
    const job = new CronJob(AUTOMATIONS_CRON, () => {
      void this.run().catch((err: Error) =>
        this.logger.error(`Scheduled run failed: ${err.message}`, err.stack),
      );
    });
    this.registry.addCronJob(
      'automations',
      job as unknown as Parameters<SchedulerRegistry['addCronJob']>[1],
    );
    job.start();
  }

  /** One pass under the advisory lock. Public for the HTTP cron trigger. */
  async run(now: Date = new Date()): Promise<void> {
    await this.db.runExclusive('automations', () => this.automations.run(now));
  }
}
