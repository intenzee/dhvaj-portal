import { type MiddlewareConsumer, Module, type NestModule } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { LoggerModule } from 'nestjs-pino';
import { ClsModule } from 'nestjs-cls';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { ScheduleModule } from '@nestjs/schedule';
import { AppConfigModule, AppConfigService } from './config/config.module';
import { buildLoggerConfig } from './common/logging/logger.config';
import { clsOptions } from './common/context/request-context';
import { DatabaseModule } from './database/database.module';
import { ActivityModule } from './common/activity/activity.module';
import { ActivityMiddleware } from './common/activity/activity.middleware';
import { HealthModule } from './health/health.module';
import { IdentityModule } from './modules/identity/identity.module';
import { AuditModule } from './modules/audit/audit.module';
import { ChangeLogModule } from './modules/change-log/change-log.module';
import { QuickTasksModule } from './modules/quick-tasks/quick-tasks.module';
import { ChatModule } from './modules/chat/chat.module';
import { AttendanceModule } from './modules/attendance/attendance.module';
import { TimesheetModule } from './modules/timesheet/timesheet.module';
import { LiveModule } from './modules/live/live.module';
import { PartnerPacksModule } from './modules/partner-packs/partner-packs.module';
import { AuthModule } from './modules/auth/auth.module';
import { OrganisationModule } from './modules/organisation/organisation.module';
import { EntitiesModule } from './modules/entities/entities.module';
import { ClientsModule } from './modules/clients/clients.module';
import { CatalogueModule } from './modules/catalogue/catalogue.module';
import { EngagementsModule } from './modules/engagements/engagements.module';
import { ComponentsModule } from './modules/components/components.module';
import { ComplianceModule } from './modules/compliance/compliance.module';
import { TasksModule } from './modules/tasks/tasks.module';
import { WorkSetsModule } from './modules/work-sets/work-sets.module';
import { TaxAuditsModule } from './modules/tax-audits/tax-audits.module';
import { DocumentsModule } from './modules/documents/documents.module';
import { DocumentTemplatesModule } from './modules/document-templates/document-templates.module';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { DashboardModule } from './modules/dashboard/dashboard.module';
import { ReportsModule } from './modules/reports/reports.module';
import { SchedulerModule } from './modules/scheduler/scheduler.module';
import { CommercialModule } from './modules/commercial/commercial.module';
import { AccountsModule } from './modules/accounts/accounts.module';
import { FinanceModule } from './modules/finance/finance.module';
import { BillingModule } from './modules/billing/billing.module';
import { PayrollModule } from './modules/payroll/payroll.module';
import { NotesModule } from './modules/notes/notes.module';
import { StatutoryAuditModule } from './modules/statutory-audit/statutory-audit.module';
import { FeatureFlagsModule } from './common/feature-flags/feature-flags.module';
import { FilingWorkspaceModule } from './modules/filing-workspace/filing-workspace.module';
import { NoticesModule } from './modules/notices/notices.module';
import { RegistersModule } from './modules/registers/registers.module';
import { CertificatesModule } from './modules/certificates/certificates.module';
import { ClientKycModule } from './modules/client-kyc/client-kyc.module';
import { ItrModule } from './modules/itr/itr.module';
import { SearchModule } from './modules/search/search.module';
import { TelemetryModule } from './modules/telemetry/telemetry.module';
import { WorkflowSettingsModule } from './modules/workflow-settings/workflow-settings.module';
import { FeatureRolloutsModule } from './modules/feature-rollouts/feature-rollouts.module';
import { CredentialsModule } from './modules/credentials/credentials.module';
import { NoticeIntakeModule } from './modules/notice-intake/notice-intake.module';
import { PeopleModule } from './modules/people/people.module';
import { TeamWorkModule } from './modules/team-work/team-work.module';
import { AutomationsModule } from './modules/automations/automations.module';
import { TeamsModule } from './modules/teams/teams.module';

/**
 * Composition root of the modular monolith.
 *
 * Cross-cutting foundations (Phase 0):
 *   - AppConfigModule  — validated, typed configuration
 *   - ClsModule        — per-request async context (correlation id)
 *   - LoggerModule     — structured logging + correlation ids
 *   - ThrottlerModule  — request rate limiting
 *   - DatabaseModule   — least-privilege pool + RLS-context gateway
 *   - HealthModule     — liveness / readiness
 *
 * Identity & security (Phase 1):
 *   - AuditModule / IdentityModule / AuthModule
 *
 * Organisation & people (Phase 2):
 *   - OrganisationModule — employees, grades, partners, reporting lines
 *
 * Entity master (Phase 3):
 *   - EntitiesModule — client entities, registrations, contacts, duplicates
 *
 * Service catalogue (Phase 4):
 *   - CatalogueModule — review models, service lines, workflows, services
 *
 * Engagement core (Phase 5):
 *   - EngagementsModule — the central transactional object; assignment-based access
 *
 * Remaining domain modules (lifecycle, reviews, compliance, …) are added one
 * per phase and imported here as they land.
 */
@Module({
  imports: [
    AppConfigModule,
    ClsModule.forRoot(clsOptions),
    LoggerModule.forRootAsync({
      imports: [AppConfigModule],
      inject: [AppConfigService],
      useFactory: buildLoggerConfig,
    }),
    ThrottlerModule.forRootAsync({
      imports: [AppConfigModule],
      inject: [AppConfigService],
      useFactory: (config: AppConfigService) => ({
        // Per client address (see TRUST_PROXY). Skipped under test to keep the
        // suite deterministic, including the tighter per-route limits.
        throttlers: [{ ttl: 60_000, limit: config.get('RATE_LIMIT_PER_MINUTE') }],
        skipIf: () => config.isTest,
      }),
    }),
    ScheduleModule.forRoot(),
    DatabaseModule,
    ActivityModule,
    FeatureFlagsModule,
    HealthModule,
    AuditModule,
    ChangeLogModule,
    QuickTasksModule,
    ChatModule,
    AttendanceModule,
    TimesheetModule,
    LiveModule,
    PartnerPacksModule,
    IdentityModule,
    AuthModule,
    OrganisationModule,
    EntitiesModule,
    ClientsModule,
    CatalogueModule,
    EngagementsModule,
    ComponentsModule,
    ComplianceModule,
    TasksModule,
    WorkSetsModule,
    TaxAuditsModule,
    DocumentsModule,
    DocumentTemplatesModule,
    NotificationsModule,
    DashboardModule,
    ReportsModule,
    SchedulerModule,
    CommercialModule,
    BillingModule,
    AccountsModule,
    FinanceModule,
    NotesModule,
    StatutoryAuditModule,
    FilingWorkspaceModule,
    NoticesModule,
    SearchModule,
    TelemetryModule,
    WorkflowSettingsModule,
    FeatureRolloutsModule,
    CredentialsModule,
    NoticeIntakeModule,
    PayrollModule,
    PeopleModule,
    TeamWorkModule,
    AutomationsModule,
    TeamsModule,
    RegistersModule,
    CertificatesModule,
    ClientKycModule,
    ItrModule,
  ],
  providers: [
    // Rate limiting runs ahead of authentication/authorisation.
    { provide: APP_GUARD, useClass: ThrottlerGuard },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    // When the portal was last used: background work that only matters while
    // people work waits for it, so an idle database can sleep.
    consumer.apply(ActivityMiddleware).forRoutes('*');
  }
}
