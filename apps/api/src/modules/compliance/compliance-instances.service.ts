import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { PoolClient } from 'pg';
import { ClsService } from 'nestjs-cls';
import {
  COMPLIANCE_CLOCK,
  COMPLIANCE_STATUS,
  escalationAction,
  type CalculationBasis,
  type ComplianceClock,
  type ComplianceStatus,
  type DeadlineLayerType,
  type DueDateCategory,
  type DueDateSource,
  type EngagementKind,
  type EscalationLevel,
  type RuleFrequency,
  type WorkingDayAdjustment,
} from '@hsdg/contracts';
import { DatabaseService } from '../../database/database.service';
import {
  type WorkLinkSqlRow,
  withWorkLinks,
  workLinkFilingOf,
  workLinkOf,
} from '../../common/work-links';
import type { RlsContext } from '../../database/rls-context';
import type { PageParams, PageResult } from '../../common/pagination/pagination.dto';
import { AppConfigService } from '../../config/config.module';
import { resolveAmbientCorrelationId } from '../../common/context/request-context';
import { AuditService } from '../audit/audit.service';
import {
  addWorkingDaysUTC,
  computeDeadlines,
  evaluateCondition,
  financialYearEndYear,
  parseISODate,
  resolveReferenceDate,
  toISODate,
} from './compliance-calc';
import { translateComplianceError } from './compliance-rules.service';
import { legacyPeriodDue, type PeriodRuleVersion } from './compliance-periods';
import { personallyOnEngagement } from './personally-on';
import type {
  AddDeadlineLayerInput,
  ApplyExtensionInput,
  BulkGenerateResult,
  ComplianceCalendarEventRecord,
  ComplianceCalendarRecord,
  ComplianceDeadlineLayerRecord,
  ComplianceEventKind,
  ComplianceInstanceDetail,
  ComplianceInstanceRecord,
  ComplianceOverrideRecord,
  CompleteDeadlineLayerInput,
  CompleteInstanceInput,
  EventRuleOptionRecord,
  GenerateInstanceInput,
  InstanceGovernmentExtension,
  OverrideInstanceInput,
  WaiveDeadlineLayerInput,
  WaiveInstanceInput,
} from './compliance.types';

interface CalendarExtraRow extends WorkLinkSqlRow {
  engagement_code: string;
  entity_name: string;
  engagement_kind: EngagementKind;
  service_code: string;
  escalation: EscalationLevel;
}

interface InstanceRow {
  id: string;
  engagement_id: string;
  compliance_rule_id: string;
  rule_code: string;
  rule_name: string;
  due_date_category: DueDateCategory;
  due_date_source: DueDateSource | null;
  compliance_rule_version_id: string;
  rule_version: number;
  reference_date: string;
  statutory_deadline: string;
  statutory_deadline_override: string | null;
  effective_statutory: string;
  internal_sla_date: string;
  internal_sla_override: string | null;
  effective_sla: string;
  status: ComplianceStatus;
  is_statutory_overdue: boolean;
  is_internally_overdue: boolean;
  is_extended: boolean;
  government_extension_id: string | null;
  ext_original_due_date: string | null;
  ext_revised_due_date: string | null;
  ext_notification_reference: string | null;
  ext_applicable_population: string | null;
  ext_effective_date: string | null;
  completed_at: Date | null;
  completed_by_employee_id: string | null;
  completed_by_name: string | null;
  notes: string | null;
  version: number;
  created_at: Date;
  updated_at: Date;
}

interface VersionRow {
  id: string;
  version: number;
  calculation_basis: CalculationBasis;
  offset_months: number;
  offset_days: number;
  fixed_month: number | null;
  fixed_day: number | null;
  working_day_adjustment: WorkingDayAdjustment;
  internal_sla_offset_days: number;
  offset_working_days: boolean;
  condition: unknown | null;
  frequency: RuleFrequency | null;
  schedule: PeriodRuleVersion['schedule'];
  period_overrides: PeriodRuleVersion['periodOverrides'];
  provisional_event_rule: PeriodRuleVersion['provisionalEventRule'];
}

/**
 * The operative statutory date, in precedence order (§19/§20):
 *   1. manual override  (§20 — the authorised exception)
 *   2. government extension revised date  (§19 — the overlay)
 *   3. computed snapshot  (the original statutory deadline)
 * The original (ci.statutory_deadline) is always retained alongside.
 */
const EFFECTIVE_STATUTORY = `COALESCE(ci.statutory_deadline_override, ge.revised_due_date, ci.statutory_deadline)`;

const INSTANCE_BASE = `
  SELECT ci.id, ci.engagement_id, ci.compliance_rule_id, cr.code AS rule_code, cr.name AS rule_name,
         cr.due_date_category, cr.due_date_source,
         ci.compliance_rule_version_id, crv.version AS rule_version,
         ci.reference_date::text, ci.statutory_deadline::text, ci.statutory_deadline_override::text,
         ${EFFECTIVE_STATUTORY}::text AS effective_statutory,
         ci.internal_sla_date::text, ci.internal_sla_override::text,
         COALESCE(ci.internal_sla_override, ci.internal_sla_date)::text AS effective_sla,
         ci.status,
         (ci.status = 'open' AND ${EFFECTIVE_STATUTORY} < CURRENT_DATE)
           AS is_statutory_overdue,
         (ci.status = 'open' AND COALESCE(ci.internal_sla_override, ci.internal_sla_date) < CURRENT_DATE)
           AS is_internally_overdue,
         (ci.government_extension_id IS NOT NULL) AS is_extended,
         ci.government_extension_id,
         ge.original_due_date::text AS ext_original_due_date,
         ge.revised_due_date::text AS ext_revised_due_date,
         ge.notification_reference AS ext_notification_reference,
         ge.applicable_population AS ext_applicable_population,
         ge.effective_date::text AS ext_effective_date,
         ci.completed_at, ci.completed_by_employee_id, ce.full_name AS completed_by_name,
         ci.notes, ci.version, ci.created_at, ci.updated_at
  FROM hsdg.compliance_instances ci
  JOIN hsdg.compliance_rules cr ON cr.id = ci.compliance_rule_id
  JOIN hsdg.compliance_rule_versions crv ON crv.id = ci.compliance_rule_version_id
  LEFT JOIN hsdg.employees ce ON ce.id = ci.completed_by_employee_id
  LEFT JOIN hsdg.government_extensions ge ON ge.id = ci.government_extension_id`;

interface LayerRow {
  id: string;
  compliance_instance_id: string;
  engagement_id: string;
  layer_type: DeadlineLayerType;
  label: string;
  due_date_category: DueDateCategory;
  due_date: string;
  owner_employee_id: string | null;
  owner_name: string | null;
  status: ComplianceStatus;
  is_overdue: boolean;
  completed_at: Date | null;
  completed_by_employee_id: string | null;
  completed_by_name: string | null;
  notes: string | null;
  version: number;
  created_at: Date;
  updated_at: Date;
}

const LAYER_SELECT = `
  SELECT d.id, d.compliance_instance_id, d.engagement_id, d.layer_type, d.label,
         d.due_date_category, d.due_date::text, d.owner_employee_id, oe.full_name AS owner_name,
         d.status, (d.status = 'open' AND d.due_date < CURRENT_DATE) AS is_overdue,
         d.completed_at, d.completed_by_employee_id, ce.full_name AS completed_by_name,
         d.notes, d.version, d.created_at, d.updated_at
  FROM hsdg.compliance_instance_deadlines d
  LEFT JOIN hsdg.employees oe ON oe.id = d.owner_employee_id
  LEFT JOIN hsdg.employees ce ON ce.id = d.completed_by_employee_id`;

interface EventRow extends WorkLinkSqlRow {
  compliance_instance_id: string;
  deadline_layer_id: string | null;
  kind: ComplianceEventKind;
  layer_type: DeadlineLayerType | null;
  engagement_id: string;
  rule_code: string;
  rule_name: string;
  label: string;
  due_date_category: DueDateCategory;
  due_date_source: DueDateSource | null;
  due_date: string;
  owner_name: string | null;
  is_extended: boolean;
  status: ComplianceStatus;
  engagement_code: string;
  entity_name: string;
  service_code: string;
  is_overdue: boolean;
  escalation: EscalationLevel;
  engagement_kind: EngagementKind;
}

/**
 * The event fan-out (§16). Each obligation yields three event families: its
 * statutory event (operative date, precedence-aware), its internal-SLA event,
 * and one event per deadline layer. RLS on both source tables scopes the union.
 */
const EVENTS_UNION = `
  SELECT ci.id AS compliance_instance_id, NULL::uuid AS deadline_layer_id,
         'statutory'::text AS kind, NULL::text AS layer_type, ci.engagement_id,
         cr.code AS rule_code, cr.name AS rule_name, cr.name AS label,
         cr.due_date_category AS due_date_category, cr.due_date_source AS due_date_source,
         COALESCE(ci.statutory_deadline_override, ge.revised_due_date, ci.statutory_deadline) AS due_date,
         NULL::text AS owner_name, (ci.government_extension_id IS NOT NULL) AS is_extended,
         ci.status AS status
  FROM hsdg.compliance_instances ci
  JOIN hsdg.compliance_rules cr ON cr.id = ci.compliance_rule_id
  LEFT JOIN hsdg.government_extensions ge ON ge.id = ci.government_extension_id
  UNION ALL
  SELECT ci.id, NULL::uuid, 'internal_sla'::text, NULL::text, ci.engagement_id,
         cr.code, cr.name, 'Internal SLA'::text, 'HSDG_RECURRING'::text, 'HSDG_POLICY'::text,
         COALESCE(ci.internal_sla_override, ci.internal_sla_date), NULL::text, false, ci.status
  FROM hsdg.compliance_instances ci
  JOIN hsdg.compliance_rules cr ON cr.id = ci.compliance_rule_id
  UNION ALL
  SELECT d.compliance_instance_id, d.id, 'layer'::text, d.layer_type, d.engagement_id,
         cr.code, cr.name, d.label, d.due_date_category, NULL::text, d.due_date,
         oe.full_name, false, d.status
  FROM hsdg.compliance_instance_deadlines d
  JOIN hsdg.compliance_instances ci ON ci.id = d.compliance_instance_id
  JOIN hsdg.compliance_rules cr ON cr.id = ci.compliance_rule_id
  LEFT JOIN hsdg.employees oe ON oe.id = d.owner_employee_id`;

/**
 * The per-engagement compliance engine (Phase 8, ADR-0013).
 *
 * Generation selects the rule version in force as of the obligation's reference
 * date, computes both clocks via the pure {@link computeDeadlines} engine, and
 * SNAPSHOTS the result plus the version id. Instances are never recomputed — so
 * changing a future rule version leaves every existing instance untouched.
 * Engagement-scoped RLS (members read, leads write) governs access.
 */
@Injectable()
export class ComplianceInstancesService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    private readonly cls: ClsService,
    private readonly config: AppConfigService,
  ) {}

  /**
   * The SQL CASE that derives an obligation's escalation band (§24) from its
   * operative date `eff`. Thresholds come from firm config and are validated
   * integers, so inlining them is safe (no user input).
   */
  private escalationCase(statusCol: string, dueCol: string): string {
    const dueSoon = this.config.get('NOTIFICATION_DEADLINE_LEAD_DAYS');
    const critical = this.config.get('COMPLIANCE_CRITICAL_OVERDUE_DAYS');
    return `CASE
      WHEN ${statusCol} <> 'open' THEN 'none'
      WHEN ${dueCol} > CURRENT_DATE + ${dueSoon} THEN 'upcoming'
      WHEN ${dueCol} > CURRENT_DATE THEN 'due_soon'
      WHEN ${dueCol} = CURRENT_DATE THEN 'due_today'
      WHEN ${dueCol} >= CURRENT_DATE - ${critical} THEN 'overdue'
      ELSE 'critical' END`;
  }

  async generate(
    ctx: RlsContext,
    engagementId: string,
    input: GenerateInstanceInput,
  ): Promise<ComplianceInstanceRecord> {
    // referenceDate and eventDate are inputs for different bases — a rule uses
    // exactly one, so supplying both is ambiguous (it could pick the version
    // "as of" the wrong date). Reject rather than silently prefer one.
    if (input.referenceDate && input.eventDate) {
      throw new BadRequestException(
        'Provide either referenceDate or eventDate, not both — a compliance rule uses a single basis.',
      );
    }
    return this.db.withRlsContext(ctx, async (client) => {
      const eng = await client.query<{
        financial_year: string;
        engagement_partner_id: string | null;
        engagement_manager_id: string | null;
        review_model_slug: string | null;
        annual_turnover: string | null;
      }>(
        `SELECT e.financial_year, e.engagement_partner_id, e.engagement_manager_id,
                rm.slug AS review_model_slug, ent.annual_turnover
         FROM hsdg.engagements e
         JOIN hsdg.entities ent ON ent.id = e.entity_id
         LEFT JOIN hsdg.services s ON s.id = e.service_id
         LEFT JOIN hsdg.review_models rm ON rm.id = s.required_review_model_id
         WHERE e.id = $1`,
        [engagementId],
      );
      if (!eng.rows[0]) throw new NotFoundException('Engagement not found.');
      const financialYear = eng.rows[0].financial_year;

      const ruleRes = await client.query<{
        id: string;
        name: string;
        is_active: boolean;
        due_date_category: DueDateCategory;
      }>(
        `SELECT id, name, is_active, due_date_category FROM hsdg.compliance_rules WHERE code = $1`,
        [input.complianceRuleCode],
      );
      if (!ruleRes.rows[0]) {
        throw new BadRequestException(`Unknown compliance rule "${input.complianceRuleCode}".`);
      }
      if (!ruleRes.rows[0].is_active) {
        throw new BadRequestException(`Compliance rule "${input.complianceRuleCode}" is inactive.`);
      }
      const ruleId = ruleRes.rows[0].id;
      const ruleName = ruleRes.rows[0].name;
      const ruleCategory = ruleRes.rows[0].due_date_category;

      // The "as of" date selects the effective rule version. It is the caller's
      // explicit reference/event date, else the engagement's FY end.
      const asOf =
        input.referenceDate ??
        input.eventDate ??
        toISODate(new Date(Date.UTC(financialYearEndYear(financialYear), 2, 31)));

      const verRes = await client.query<VersionRow>(
        `SELECT id, version, calculation_basis, offset_months, offset_days, fixed_month, fixed_day,
                working_day_adjustment,
                hsdg.internal_due_days(compliance_rule_id, internal_sla_offset_days) AS internal_sla_offset_days,
                offset_working_days, condition,
                frequency, schedule, period_overrides, provisional_event_rule
         FROM hsdg.compliance_rule_versions
         WHERE compliance_rule_id = $1 AND effective_from <= $2::date
           AND (effective_to IS NULL OR $2::date <= effective_to)
         ORDER BY effective_from DESC LIMIT 1`,
        [ruleId, asOf],
      );
      if (!verRes.rows[0]) {
        throw new BadRequestException(
          `No version of compliance rule "${input.complianceRuleCode}" is effective as of ${asOf}.`,
        );
      }
      const v = verRes.rows[0];

      // Applicability context (§17): the engagement entity's turnover is always
      // available as `turnover` so threshold-gated rules evaluate; an explicit
      // caller context can add to or override it.
      const genContext: Record<string, unknown> = {
        turnover: Number(eng.rows[0].annual_turnover ?? 0),
        ...(input.context ?? {}),
      };
      if (!evaluateCondition(v.condition, genContext)) {
        throw new BadRequestException(
          'This compliance rule does not apply under the supplied context.',
        );
      }

      const holidays = await this.loadHolidays(client);
      // Calendar v2 encodings (schedule / month override / provisional event)
      // go through the period engine; everything else keeps the offset engine.
      const periodDue = legacyPeriodDue(
        {
          calculationBasis: v.calculation_basis,
          frequency: v.frequency,
          offsetMonths: v.offset_months,
          offsetDays: v.offset_days,
          offsetWorkingDays: v.offset_working_days,
          fixedMonth: v.fixed_month,
          fixedDay: v.fixed_day,
          workingDayAdjustment: v.working_day_adjustment,
          internalSlaOffsetDays: v.internal_sla_offset_days,
          schedule: v.schedule,
          periodOverrides: v.period_overrides,
          periodFilter: null,
          provisionalEventRule: v.provisional_event_rule,
          eventType: null,
          formLabel: null,
          section: null,
          isOptional: false,
          condition: null,
          variants: null,
        },
        financialYear,
        { referenceDate: input.referenceDate, eventDate: input.eventDate },
        holidays,
      );
      if (v.calculation_basis === 'schedule' && !periodDue) {
        throw new BadRequestException(
          `Compliance rule "${input.complianceRuleCode}" has no due date for that period.`,
        );
      }
      let statutoryDeadline: string;
      let internalSlaDate: string;
      let refIso: string;
      if (periodDue) {
        ({ statutoryDeadline, internalSlaDate } = periodDue);
        refIso = periodDue.referenceDate;
      } else {
        const referenceDate = resolveReferenceDate(v.calculation_basis, {
          financialYear,
          referenceDate: input.referenceDate,
          eventDate: input.eventDate,
          fixedMonth: v.fixed_month,
          fixedDay: v.fixed_day,
        });
        ({ statutoryDeadline, internalSlaDate } = computeDeadlines(
          {
            referenceDate,
            offsetMonths: v.offset_months,
            offsetDays: v.offset_days,
            workingDayAdjustment: v.working_day_adjustment,
            internalSlaOffsetDays: v.internal_sla_offset_days,
            offsetWorkingDays: v.offset_working_days,
          },
          holidays,
        ));
        refIso = toISODate(referenceDate);
      }

      let instanceId: string;
      try {
        const { rows } = await client.query<{ id: string }>(
          `INSERT INTO hsdg.compliance_instances
             (engagement_id, compliance_rule_id, compliance_rule_version_id, reference_date,
              statutory_deadline, internal_sla_date)
           VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
          [engagementId, ruleId, v.id, refIso, statutoryDeadline, internalSlaDate],
        );
        instanceId = rows[0]!.id;
      } catch (err) {
        throw translateComplianceError(err);
      }

      // §16/§17 step 8 — materialise the standard review milestones as their own
      // calendar events. Statutory obligations only (advisory/internal work stays
      // out of the calendar per §21); each review is owned by the accountable
      // lead so the §24 review-overdue escalation reaches the right person.
      await this.autoGenerateLayers(client, {
        instanceId,
        engagementId,
        statutoryDeadline,
        ruleCategory,
        managerId: eng.rows[0].engagement_manager_id,
        partnerId: eng.rows[0].engagement_partner_id,
        reviewModelSlug: eng.rows[0].review_model_slug,
        holidays,
      });

      // §17 step 10 — the single material "complete this obligation" task.
      await this.autoGenerateTask(client, ctx, {
        instanceId,
        engagementId,
        ruleName,
        ruleCategory,
        referenceLabel: refIso,
        dueDate: internalSlaDate,
        ownerId: eng.rows[0].engagement_manager_id ?? eng.rows[0].engagement_partner_id,
      });

      const instance = await this.selectInstance(client, instanceId, engagementId);
      await this.audit.recordWith(client, ctx, {
        action: 'compliance.instance_generated',
        objectType: 'compliance_instance',
        objectId: instanceId,
        after: {
          rule: input.complianceRuleCode,
          ruleVersion: v.version,
          referenceDate: refIso,
          statutoryDeadline,
          internalSlaDate,
        },
      });
      return instance!;
    });
  }

  /**
   * Generate obligations for every active rule linked to the engagement's
   * service, in one call. Each rule is generated in its own transaction, so a
   * rule that can't be derived automatically (a period/event basis needing an
   * explicit date), doesn't apply under the context, or already exists is
   * skipped with a reason rather than failing the batch.
   */
  async generateForService(
    ctx: RlsContext,
    engagementId: string,
    input: { context?: Record<string, unknown> },
  ): Promise<BulkGenerateResult> {
    const codes = await this.db.withRlsContext(ctx, async (client) => {
      const eng = await client.query<{ service_id: string }>(
        `SELECT service_id FROM hsdg.engagements WHERE id = $1`,
        [engagementId],
      );
      if (!eng.rows[0]) throw new NotFoundException('Engagement not found.');
      const { rows } = await client.query<{ code: string }>(
        `SELECT code FROM hsdg.compliance_rules
         WHERE service_id = $1 AND is_active = true ORDER BY code`,
        [eng.rows[0].service_id],
      );
      return rows.map((r) => r.code);
    });
    if (codes.length === 0) {
      throw new BadRequestException(
        "No active compliance rules are linked to this engagement's service.",
      );
    }

    const generated: ComplianceInstanceRecord[] = [];
    const skipped: Array<{ rule: string; reason: string }> = [];
    for (const code of codes) {
      try {
        generated.push(
          await this.generate(ctx, engagementId, {
            complianceRuleCode: code,
            ...(input.context ? { context: input.context } : {}),
          }),
        );
      } catch (err) {
        skipped.push({ rule: code, reason: (err as Error).message ?? 'skipped' });
      }
    }
    return { generated, skipped };
  }

  /**
   * The event-triggered rules on the engagement's service that need an explicit
   * event date (calc basis `event_date`) — the options the "record event" flow
   * offers. Bulk generate-for-service can only SKIP these (no date to compute
   * from), so they are surfaced here to be generated one at a time with the
   * recorded event. Uses the in-force version (latest effective) for the offset.
   */
  async listEventRules(ctx: RlsContext, engagementId: string): Promise<EventRuleOptionRecord[]> {
    return this.db.withRlsContext(ctx, async (client) => {
      const eng = await client.query<{ service_id: string }>(
        `SELECT service_id FROM hsdg.engagements WHERE id = $1`,
        [engagementId],
      );
      if (!eng.rows[0]) throw new NotFoundException('Engagement not found.');
      const { rows } = await client.query<{
        code: string;
        name: string;
        due_date_category: DueDateCategory;
        due_date_source: DueDateSource | null;
        offset_days: number;
      }>(
        `SELECT cr.code, cr.name, cr.due_date_category, cr.due_date_source, crv.offset_days
         FROM hsdg.compliance_rules cr
         JOIN LATERAL (
           SELECT offset_days, calculation_basis
           FROM hsdg.compliance_rule_versions v
           WHERE v.compliance_rule_id = cr.id
           ORDER BY v.effective_from DESC, v.version DESC
           LIMIT 1
         ) crv ON true
         WHERE cr.service_id = $1 AND cr.is_active = true
           AND crv.calculation_basis = 'event_date'
         ORDER BY cr.code`,
        [eng.rows[0].service_id],
      );
      return rows.map((r) => ({
        code: r.code,
        name: r.name,
        dueDateCategory: r.due_date_category,
        dueDateSource: r.due_date_source,
        offsetDays: r.offset_days,
      }));
    });
  }

  async list(
    ctx: RlsContext,
    engagementId: string,
    page: PageParams,
    filter: { status?: ComplianceStatus } = {},
  ): Promise<PageResult<ComplianceInstanceRecord>> {
    return this.db.withRlsContext(ctx, async (client) => {
      const eng = await client.query(`SELECT 1 FROM hsdg.engagements WHERE id = $1`, [
        engagementId,
      ]);
      if (!eng.rows[0]) throw new NotFoundException('Engagement not found.');

      const params: unknown[] = [engagementId];
      let statusClause = '';
      if (filter.status) {
        params.push(filter.status);
        statusClause = ` AND ci.status = $${params.length}`;
      }
      params.push(page.limit, page.offset);
      const { rows } = await client.query<InstanceRow>(
        `${INSTANCE_BASE}
         WHERE ci.engagement_id = $1${statusClause}
         ORDER BY ${EFFECTIVE_STATUTORY}
         LIMIT $${params.length - 1} OFFSET $${params.length}`,
        params,
      );
      const totalRes = await client.query<{ total: string }>(
        `SELECT count(*) AS total FROM hsdg.compliance_instances ci
         WHERE ci.engagement_id = $1${statusClause}`,
        params.slice(0, params.length - 2),
      );
      return {
        items: rows.map(mapInstance),
        total: Number(totalRes.rows[0]?.total ?? 0),
      };
    });
  }

  /**
   * A firm-wide compliance calendar (§12): every obligation across the
   * engagements the caller can see (RLS-scoped), ordered by effective statutory
   * deadline. Filter by status, a due-date window, and overdue-only — the data
   * behind a Compliance Calendar / "due soon" dashboard card.
   */
  async calendar(
    ctx: RlsContext,
    page: PageParams,
    filter: {
      status?: ComplianceStatus;
      dueFrom?: string;
      dueTo?: string;
      overdueOnly?: boolean;
      mine?: boolean;
      dueDateCategory?: DueDateCategory;
      serviceCode?: string;
      partnerId?: string;
      managerId?: string;
    } = {},
  ): Promise<PageResult<ComplianceCalendarRecord>> {
    return this.db.withRlsContext(ctx, async (client) => {
      const conditions: string[] = [];
      const params: unknown[] = [];
      if (filter.status) {
        params.push(filter.status);
        conditions.push(`ci.status = $${params.length}`);
      }
      if (filter.dueDateCategory) {
        params.push(filter.dueDateCategory);
        conditions.push(`cr.due_date_category = $${params.length}`);
      }
      // §22 views: scope the calendar to a service, an engagement partner
      // (partner portfolio), or a manager (team workload).
      if (filter.serviceCode) {
        params.push(filter.serviceCode);
        conditions.push(`s.code = $${params.length}`);
      }
      if (filter.partnerId) {
        params.push(filter.partnerId);
        conditions.push(`eng.engagement_partner_id = $${params.length}`);
      }
      if (filter.managerId) {
        params.push(filter.managerId);
        conditions.push(`eng.engagement_manager_id = $${params.length}`);
      }
      const effective = EFFECTIVE_STATUTORY;
      if (filter.dueFrom) {
        params.push(filter.dueFrom);
        conditions.push(`${effective} >= $${params.length}::date`);
      }
      if (filter.dueTo) {
        params.push(filter.dueTo);
        conditions.push(`${effective} <= $${params.length}::date`);
      }
      if (filter.overdueOnly) {
        conditions.push(`ci.status = 'open' AND ${effective} < CURRENT_DATE`);
      }
      if (filter.mine) conditions.push(personallyOnEngagement('ci.engagement_id'));
      const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
      params.push(page.limit, page.offset);

      const { rows } = await client.query<InstanceRow & CalendarExtraRow>(
        withWorkLinks(
          `${INSTANCE_BASE.replace(
            'FROM hsdg.compliance_instances ci',
            `, eng.engagement_code, ent.legal_name AS entity_name, s.code AS service_code,
               eng.kind AS engagement_kind,
               ${this.escalationCase('ci.status', effective)} AS escalation
             FROM hsdg.compliance_instances ci
             JOIN hsdg.engagements eng ON eng.id = ci.engagement_id
             JOIN hsdg.entities ent ON ent.id = eng.entity_id
             JOIN hsdg.services s ON s.id = eng.service_id`,
          )}
           ${where}
           ORDER BY ${effective}
           LIMIT $${params.length - 1} OFFSET $${params.length}`,
          'id',
          'p.effective_statutory',
        ),
        params,
      );
      const totalRes = await client.query<{ total: string }>(
        // The joins must mirror the filters: ${where} can reference the effective
        // statutory date (ge), the rule's category (cr) and the service/partner/
        // manager (eng, s).
        `SELECT count(*) AS total FROM hsdg.compliance_instances ci
         JOIN hsdg.compliance_rules cr ON cr.id = ci.compliance_rule_id
         JOIN hsdg.engagements eng ON eng.id = ci.engagement_id
         JOIN hsdg.services s ON s.id = eng.service_id
         LEFT JOIN hsdg.government_extensions ge ON ge.id = ci.government_extension_id ${where}`,
        params.slice(0, params.length - 2),
      );
      return {
        items: rows.map((r) => ({
          ...mapInstance(r),
          engagementCode: r.engagement_code,
          entityName: r.entity_name,
          serviceCode: r.service_code,
          escalation: r.escalation,
          escalationAction: escalationAction(r.escalation).action,
          engagementKind: r.engagement_kind,
          stream: r.wl_stream,
          financialYear: r.wl_financial_year,
          periodKey: r.wl_period_key,
          section: r.wl_section,
          registrationNumber: r.wl_registration_number,
          link: workLinkOf(
            { engagementId: r.engagement_id, engagementKind: r.engagement_kind },
            workLinkFilingOf(r),
          ),
        })),
        total: Number(totalRes.rows[0]?.total ?? 0),
      };
    });
  }

  async getOne(
    ctx: RlsContext,
    engagementId: string,
    instanceId: string,
  ): Promise<ComplianceInstanceDetail> {
    return this.db.withRlsContext(ctx, async (client) => {
      const detail = await this.selectInstanceDetail(client, instanceId, engagementId);
      if (!detail) throw new NotFoundException('Compliance instance not found.');
      return detail;
    });
  }

  /** Manually override a deadline on one of the two clocks (audited, reason required). */
  async override(
    ctx: RlsContext,
    engagementId: string,
    instanceId: string,
    input: OverrideInstanceInput,
  ): Promise<ComplianceInstanceDetail> {
    return this.db.withRlsContext(ctx, async (client) => {
      const before = await this.selectInstance(client, instanceId, engagementId);
      if (!before) throw new NotFoundException('Compliance instance not found.');
      if (before.status !== COMPLIANCE_STATUS.open) {
        throw new BadRequestException(
          `Cannot override a "${before.status}" compliance instance — only open obligations.`,
        );
      }

      const isStatutory = input.clock === COMPLIANCE_CLOCK.statutory;
      const previous = isStatutory
        ? before.effectiveStatutoryDeadline
        : before.effectiveInternalSlaDate;
      const column = isStatutory ? 'statutory_deadline_override' : 'internal_sla_override';

      const updated = await this.versionedUpdate(
        client,
        instanceId,
        engagementId,
        `${column} = $1`,
        [input.newDate],
        input.version,
      );
      if (!updated) return this.notPermittedOrStale(before, input.version);

      const correlationId = resolveAmbientCorrelationId(this.cls) ?? null;
      await client.query(
        `INSERT INTO hsdg.compliance_instance_overrides
           (compliance_instance_id, engagement_id, clock, previous_date, new_date, reason,
            evidence_reference, actor_user_id, actor_role, correlation_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,NULLIF($8,'')::uuid,$9,$10)`,
        [
          instanceId,
          engagementId,
          input.clock,
          previous,
          input.newDate,
          input.reason,
          input.evidenceReference ?? null,
          ctx.userId,
          ctx.role,
          correlationId,
        ],
      );
      await this.audit.recordWith(client, ctx, {
        action: 'compliance.deadline_overridden',
        objectType: 'compliance_instance',
        objectId: instanceId,
        before: { clock: input.clock, date: previous },
        after: { clock: input.clock, date: input.newDate },
        reason: input.reason,
        correlationId,
      });
      return (await this.selectInstanceDetail(client, instanceId, engagementId))!;
    });
  }

  /**
   * Apply a government extension (§19) as an OVERLAY on this obligation's
   * statutory clock. Unlike a manual override (§20), the extension is a
   * firm-wide record referenced by id — the instance keeps its original computed
   * date, and the effective statutory date becomes the extension's revised date
   * (unless a manual override, higher precedence, is also present). Open only.
   */
  async applyExtension(
    ctx: RlsContext,
    engagementId: string,
    instanceId: string,
    input: ApplyExtensionInput,
  ): Promise<ComplianceInstanceDetail> {
    return this.db.withRlsContext(ctx, async (client) => {
      const before = await this.selectInstance(client, instanceId, engagementId);
      if (!before) throw new NotFoundException('Compliance instance not found.');
      if (before.status !== COMPLIANCE_STATUS.open) {
        throw new BadRequestException(
          `Cannot apply an extension to a "${before.status}" compliance instance — only open obligations.`,
        );
      }

      // The extension must exist and target the SAME rule — an extension is
      // evidence tied to one statutory obligation, never applied cross-rule.
      const extRes = await client.query<{
        id: string;
        compliance_rule_id: string;
        revised_due_date: string;
        notification_reference: string;
      }>(
        `SELECT id, compliance_rule_id, revised_due_date::text, notification_reference
         FROM hsdg.government_extensions WHERE id = $1`,
        [input.governmentExtensionId],
      );
      if (!extRes.rows[0]) throw new BadRequestException('Unknown government extension.');
      const ext = extRes.rows[0];
      if (ext.compliance_rule_id !== before.complianceRuleId) {
        throw new BadRequestException(
          'This government extension targets a different compliance rule than the obligation.',
        );
      }

      const correlationId = resolveAmbientCorrelationId(this.cls) ?? null;
      const updated = await this.versionedUpdate(
        client,
        instanceId,
        engagementId,
        `government_extension_id = $1`,
        [ext.id],
        input.version,
      );
      if (!updated) return this.notPermittedOrStale(before, input.version);

      await this.audit.recordWith(client, ctx, {
        action: 'compliance.extension_applied',
        objectType: 'compliance_instance',
        objectId: instanceId,
        before: { effectiveStatutory: before.effectiveStatutoryDeadline },
        after: {
          governmentExtensionId: ext.id,
          revisedDueDate: ext.revised_due_date,
          notificationReference: ext.notification_reference,
        },
        correlationId,
      });
      return (await this.selectInstanceDetail(client, instanceId, engagementId))!;
    });
  }

  /** Remove a government extension overlay, reverting to the original clock (audited). */
  async clearExtension(
    ctx: RlsContext,
    engagementId: string,
    instanceId: string,
    version: number | undefined,
  ): Promise<ComplianceInstanceDetail> {
    return this.db.withRlsContext(ctx, async (client) => {
      const before = await this.selectInstance(client, instanceId, engagementId);
      if (!before) throw new NotFoundException('Compliance instance not found.');
      if (!before.isExtended) {
        throw new BadRequestException('No government extension is applied to this obligation.');
      }
      const correlationId = resolveAmbientCorrelationId(this.cls) ?? null;
      const updated = await this.versionedUpdate(
        client,
        instanceId,
        engagementId,
        `government_extension_id = NULL`,
        [],
        version,
      );
      if (!updated) return this.notPermittedOrStale(before, version);

      await this.audit.recordWith(client, ctx, {
        action: 'compliance.extension_cleared',
        objectType: 'compliance_instance',
        objectId: instanceId,
        before: { governmentExtensionId: before.governmentExtension?.id ?? null },
        after: { governmentExtensionId: null },
        correlationId,
      });
      return (await this.selectInstanceDetail(client, instanceId, engagementId))!;
    });
  }

  // ── Deadline layers (§16 — one obligation, many deadline events) ─────────

  /** Add a deadline layer (preparation / review / stage gate) to an obligation. */
  /**
   * §16/§17 step 8 — auto-materialise the standard review milestones for a newly
   * generated STATUTORY obligation, each as its own calendar event. The manager
   * review lands `MANAGER_REVIEW_LEAD` working days before the statutory date
   * (owned by the engagement manager); an EP review lands `EP_REVIEW_LEAD`
   * working days before it (owned by the partner) only when the service requires
   * full EP review. Advisory/internal categories get none (§21 — no calendar
   * noise). Runs inside the generation transaction; best-effort per layer.
   */
  private async autoGenerateLayers(
    client: PoolClient,
    args: {
      instanceId: string;
      engagementId: string;
      statutoryDeadline: string;
      ruleCategory: DueDateCategory;
      managerId: string | null;
      partnerId: string | null;
      reviewModelSlug: string | null;
      holidays: ReadonlySet<string>;
    },
  ): Promise<void> {
    if (!this.config.get('COMPLIANCE_AUTO_LAYERS')) return;
    const statutoryCategories: DueDateCategory[] = [
      'STATUTORY_FIXED',
      'STATUTORY_RULE',
      'STATUTORY_EVENT',
    ];
    if (!statutoryCategories.includes(args.ruleCategory)) return;

    const statutoryDate = parseISODate(args.statutoryDeadline);
    const managerLead = this.config.get('COMPLIANCE_MANAGER_REVIEW_LEAD_DAYS');
    const epLead = this.config.get('COMPLIANCE_EP_REVIEW_LEAD_DAYS');

    const layers: Array<{
      type: DeadlineLayerType;
      label: string;
      due: string;
      owner: string | null;
    }> = [
      {
        type: 'manager_review',
        label: 'Manager review',
        due: toISODate(addWorkingDaysUTC(statutoryDate, -managerLead, args.holidays)),
        owner: args.managerId ?? args.partnerId,
      },
    ];
    if (args.reviewModelSlug === 'full_ep_review') {
      layers.push({
        type: 'ep_review',
        label: 'EP review',
        due: toISODate(addWorkingDaysUTC(statutoryDate, -epLead, args.holidays)),
        owner: args.partnerId,
      });
    }

    // One round-trip for all (1–2) layers — unnest the parallel arrays. Bulk
    // generation (rollHorizon / generateForService) creates many instances, so
    // saving a round-trip per instance adds up.
    await client.query(
      `INSERT INTO hsdg.compliance_instance_deadlines
         (compliance_instance_id, engagement_id, layer_type, label, due_date_category,
          due_date, owner_employee_id)
       SELECT $1, $2, l.layer_type, l.label, 'HSDG_MILESTONE', l.due_date::date, l.owner
       FROM unnest($3::text[], $4::text[], $5::date[], $6::uuid[])
         AS l(layer_type, label, due_date, owner)`,
      [
        args.instanceId,
        args.engagementId,
        layers.map((l) => l.type),
        layers.map((l) => l.label),
        layers.map((l) => l.due),
        layers.map((l) => l.owner),
      ],
    );
  }

  /**
   * §17 step 10 — the ONE material task per statutory obligation ("complete this
   * filing"), assigned to the accountable owner and due at the internal SLA date.
   * Routine checklist items stay in Workflow (§21). Idempotent: the partial
   * unique index on source_compliance_instance_id makes a re-run a no-op.
   */
  private async autoGenerateTask(
    client: PoolClient,
    ctx: RlsContext,
    args: {
      instanceId: string;
      engagementId: string;
      ruleName: string;
      ruleCategory: DueDateCategory;
      referenceLabel: string;
      dueDate: string;
      ownerId: string | null;
    },
  ): Promise<void> {
    if (!this.config.get('COMPLIANCE_AUTO_TASKS')) return;
    const statutoryCategories: DueDateCategory[] = [
      'STATUTORY_FIXED',
      'STATUTORY_RULE',
      'STATUTORY_EVENT',
    ];
    if (!statutoryCategories.includes(args.ruleCategory)) return;

    await client.query(
      `INSERT INTO hsdg.tasks
         (engagement_id, title, description, assigned_to_employee_id, created_by_employee_id,
          priority, due_date, source_compliance_instance_id)
       VALUES ($1, $2, $3, $4, $5, 'normal', $6::date, $7)
       ON CONFLICT (source_compliance_instance_id)
         WHERE source_compliance_instance_id IS NOT NULL DO NOTHING`,
      [
        args.engagementId,
        `Complete ${args.ruleName} (${args.referenceLabel})`,
        'Auto-generated from the compliance obligation (§17 step 10).',
        args.ownerId,
        ctx.employeeId ?? null,
        args.dueDate,
        args.instanceId,
      ],
    );
  }

  async addDeadlineLayer(
    ctx: RlsContext,
    engagementId: string,
    instanceId: string,
    input: AddDeadlineLayerInput,
  ): Promise<ComplianceInstanceDetail> {
    return this.db.withRlsContext(ctx, async (client) => {
      const parent = await this.selectInstance(client, instanceId, engagementId);
      if (!parent) throw new NotFoundException('Compliance instance not found.');

      let layerId: string;
      try {
        const { rows } = await client.query<{ id: string }>(
          `INSERT INTO hsdg.compliance_instance_deadlines
             (compliance_instance_id, engagement_id, layer_type, label, due_date_category,
              due_date, owner_employee_id, notes)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
          [
            instanceId,
            engagementId,
            input.layerType,
            input.label,
            input.dueDateCategory,
            input.dueDate,
            input.ownerEmployeeId ?? null,
            input.notes ?? null,
          ],
        );
        layerId = rows[0]!.id;
      } catch (err) {
        throw translateComplianceError(err);
      }
      await this.audit.recordWith(client, ctx, {
        action: 'compliance.deadline_layer_added',
        objectType: 'compliance_instance',
        objectId: instanceId,
        after: {
          layerId,
          layerType: input.layerType,
          label: input.label,
          dueDateCategory: input.dueDateCategory,
          dueDate: input.dueDate,
        },
      });
      return (await this.selectInstanceDetail(client, instanceId, engagementId))!;
    });
  }

  async completeDeadlineLayer(
    ctx: RlsContext,
    engagementId: string,
    instanceId: string,
    layerId: string,
    input: CompleteDeadlineLayerInput,
  ): Promise<ComplianceInstanceDetail> {
    return this.transitionLayer(ctx, engagementId, instanceId, layerId, {
      to: COMPLIANCE_STATUS.completed,
      notes: input.notes,
      version: input.version,
      auditAction: 'compliance.deadline_layer_completed',
    });
  }

  async waiveDeadlineLayer(
    ctx: RlsContext,
    engagementId: string,
    instanceId: string,
    layerId: string,
    input: WaiveDeadlineLayerInput,
  ): Promise<ComplianceInstanceDetail> {
    return this.transitionLayer(ctx, engagementId, instanceId, layerId, {
      to: COMPLIANCE_STATUS.waived,
      reason: input.reason,
      version: input.version,
      auditAction: 'compliance.deadline_layer_waived',
    });
  }

  /** Remove a deadline layer (leads only; audited). */
  async removeDeadlineLayer(
    ctx: RlsContext,
    engagementId: string,
    instanceId: string,
    layerId: string,
  ): Promise<ComplianceInstanceDetail> {
    return this.db.withRlsContext(ctx, async (client) => {
      const parent = await this.selectInstance(client, instanceId, engagementId);
      if (!parent) throw new NotFoundException('Compliance instance not found.');
      const layer = await this.selectLayer(client, layerId, instanceId, engagementId);
      if (!layer) throw new NotFoundException('Deadline layer not found.');

      let removed: number;
      try {
        const result = await client.query(
          `DELETE FROM hsdg.compliance_instance_deadlines
           WHERE id = $1 AND compliance_instance_id = $2 AND engagement_id = $3`,
          [layerId, instanceId, engagementId],
        );
        removed = result.rowCount ?? 0;
      } catch (err) {
        throw translateComplianceError(err);
      }
      if (removed === 0) {
        throw new ForbiddenException('Not permitted to remove this deadline layer.');
      }
      await this.audit.recordWith(client, ctx, {
        action: 'compliance.deadline_layer_removed',
        objectType: 'compliance_instance',
        objectId: instanceId,
        before: { layerId, layerType: layer.layerType, label: layer.label },
      });
      return (await this.selectInstanceDetail(client, instanceId, engagementId))!;
    });
  }

  /**
   * The FLATTENED calendar events (§16): each obligation the caller can see fans
   * out into its statutory event, its internal-SLA event, and one event per
   * deadline layer — so multiple deadlines on one component surface as separate,
   * individually categorised calendar events. RLS-scoped; ordered by due date.
   */
  async calendarEvents(
    ctx: RlsContext,
    page: PageParams,
    filter: {
      dueFrom?: string;
      dueTo?: string;
      overdueOnly?: boolean;
      openOnly?: boolean;
      engagementId?: string;
      kind?: ComplianceEventKind;
      serviceCode?: string;
    } = {},
  ): Promise<PageResult<ComplianceCalendarEventRecord>> {
    return this.db.withRlsContext(ctx, async (client) => {
      const conditions: string[] = [];
      const params: unknown[] = [];
      if (filter.engagementId) {
        params.push(filter.engagementId);
        conditions.push(`ev.engagement_id = $${params.length}`);
      }
      // §22 views: the Internal-SLA view (kind=internal_sla), the statutory view,
      // or the component/service view (serviceCode) over the same event stream.
      if (filter.kind) {
        params.push(filter.kind);
        conditions.push(`ev.kind = $${params.length}`);
      }
      if (filter.serviceCode) {
        params.push(filter.serviceCode);
        conditions.push(`s.code = $${params.length}`);
      }
      if (filter.dueFrom) {
        params.push(filter.dueFrom);
        conditions.push(`ev.due_date >= $${params.length}::date`);
      }
      if (filter.dueTo) {
        params.push(filter.dueTo);
        conditions.push(`ev.due_date <= $${params.length}::date`);
      }
      if (filter.openOnly) conditions.push(`ev.status = 'open'`);
      if (filter.overdueOnly) conditions.push(`ev.status = 'open' AND ev.due_date < CURRENT_DATE`);
      const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
      params.push(page.limit, page.offset);

      const { rows } = await client.query<EventRow>(
        withWorkLinks(
          `WITH ev AS (${EVENTS_UNION})
           SELECT ev.compliance_instance_id, ev.deadline_layer_id, ev.kind, ev.layer_type,
                  ev.engagement_id, ev.rule_code, ev.rule_name, ev.label, ev.due_date_category,
                  ev.due_date_source, ev.due_date::text AS due_date, ev.owner_name, ev.is_extended,
                  ev.status,
                  eng.engagement_code, ent.legal_name AS entity_name, s.code AS service_code,
                  eng.kind AS engagement_kind,
                  (ev.status = 'open' AND ev.due_date < CURRENT_DATE) AS is_overdue,
                  ${this.escalationCase('ev.status', 'ev.due_date')} AS escalation
           FROM ev
           JOIN hsdg.engagements eng ON eng.id = ev.engagement_id
           JOIN hsdg.entities ent ON ent.id = eng.entity_id
           JOIN hsdg.services s ON s.id = eng.service_id
           ${where}
           ORDER BY ev.due_date, ev.kind
           LIMIT $${params.length - 1} OFFSET $${params.length}`,
          'compliance_instance_id',
          'p.due_date, p.kind',
        ),
        params,
      );
      const totalRes = await client.query<{ total: string }>(
        // Mirror the main query's joins — ${where} can reference the service (s).
        `WITH ev AS (${EVENTS_UNION})
         SELECT count(*) AS total FROM ev
         JOIN hsdg.engagements eng ON eng.id = ev.engagement_id
         JOIN hsdg.services s ON s.id = eng.service_id
         ${where}`,
        params.slice(0, params.length - 2),
      );
      return {
        items: rows.map(mapEvent),
        total: Number(totalRes.rows[0]?.total ?? 0),
      };
    });
  }

  async complete(
    ctx: RlsContext,
    engagementId: string,
    instanceId: string,
    input: CompleteInstanceInput,
  ): Promise<ComplianceInstanceRecord> {
    return this.transitionStatus(ctx, engagementId, instanceId, {
      to: COMPLIANCE_STATUS.completed,
      notes: input.notes,
      version: input.version,
      auditAction: 'compliance.instance_completed',
    });
  }

  async waive(
    ctx: RlsContext,
    engagementId: string,
    instanceId: string,
    input: WaiveInstanceInput,
  ): Promise<ComplianceInstanceRecord> {
    return this.transitionStatus(ctx, engagementId, instanceId, {
      to: COMPLIANCE_STATUS.waived,
      reason: input.reason,
      version: input.version,
      auditAction: 'compliance.instance_waived',
    });
  }

  // ── internals ──────────────────────────────────────────────────────────

  private async transitionStatus(
    ctx: RlsContext,
    engagementId: string,
    instanceId: string,
    opts: {
      to: ComplianceStatus;
      notes?: string;
      reason?: string;
      version?: number;
      auditAction: string;
    },
  ): Promise<ComplianceInstanceRecord> {
    return this.db.withRlsContext(ctx, async (client) => {
      const before = await this.selectInstance(client, instanceId, engagementId);
      if (!before) throw new NotFoundException('Compliance instance not found.');
      if (before.status !== COMPLIANCE_STATUS.open) {
        throw new BadRequestException(
          `Compliance instance is already "${before.status}" — only open obligations can change.`,
        );
      }

      const completing = opts.to === COMPLIANCE_STATUS.completed;
      const sets = completing
        ? `status = 'completed', completed_at = now(), completed_by_employee_id = $1`
        : `status = 'waived', notes = COALESCE($1, notes)`;
      const firstParam = completing ? (ctx.employeeId ?? null) : (opts.reason ?? null);

      const updated = await this.versionedUpdate(
        client,
        instanceId,
        engagementId,
        sets,
        [firstParam],
        opts.version,
      );
      if (!updated) return this.notPermittedOrStale(before, opts.version);
      // The workspace and the firm calendar read workflow_status: Filed / Not applicable.
      await client.query(`SELECT hsdg.refresh_instance_workflow_status($1)`, [instanceId]);

      await this.audit.recordWith(client, ctx, {
        action: opts.auditAction,
        objectType: 'compliance_instance',
        objectId: instanceId,
        before: { status: before.status },
        after: { status: opts.to },
        reason: opts.reason ?? null,
      });
      return (await this.selectInstance(client, instanceId, engagementId))!;
    });
  }

  /** UPDATE the instance with an optimistic version guard, scoped to the engagement. */
  private async versionedUpdate(
    client: PoolClient,
    instanceId: string,
    engagementId: string,
    setClause: string,
    setParams: unknown[],
    expectedVersion: number | undefined,
  ): Promise<boolean> {
    const params = [...setParams, instanceId, engagementId];
    const idParam = `$${params.length - 1}`;
    const engParam = `$${params.length}`;
    let versionClause = '';
    if (expectedVersion !== undefined) {
      params.push(expectedVersion);
      versionClause = ` AND version = $${params.length}`;
    }
    let updated: number;
    try {
      const result = await client.query(
        `UPDATE hsdg.compliance_instances SET ${setClause}, version = version + 1
         WHERE id = ${idParam} AND engagement_id = ${engParam}${versionClause}`,
        params,
      );
      updated = result.rowCount ?? 0;
    } catch (err) {
      throw translateComplianceError(err);
    }
    return updated > 0;
  }

  /** 0 rows updated on a visible row ⇒ either a stale version or RLS (non-lead). */
  private notPermittedOrStale(
    before: ComplianceInstanceRecord,
    expectedVersion: number | undefined,
  ): never {
    if (expectedVersion !== undefined && before.version !== expectedVersion) {
      throw new ConflictException(
        'Compliance instance was modified by someone else. Refresh and retry (stale version).',
      );
    }
    throw new ForbiddenException('Not permitted to modify this compliance instance.');
  }

  private async loadHolidays(client: PoolClient): Promise<Set<string>> {
    const { rows } = await client.query<{ holiday_date: string }>(
      `SELECT holiday_date::text FROM hsdg.compliance_holidays`,
    );
    return new Set(rows.map((r) => r.holiday_date));
  }

  private async selectInstance(
    client: PoolClient,
    instanceId: string,
    engagementId: string,
  ): Promise<ComplianceInstanceRecord | null> {
    const { rows } = await client.query<InstanceRow>(
      `${INSTANCE_BASE} WHERE ci.id = $1 AND ci.engagement_id = $2`,
      [instanceId, engagementId],
    );
    return rows[0] ? mapInstance(rows[0]) : null;
  }

  private async selectInstanceDetail(
    client: PoolClient,
    instanceId: string,
    engagementId: string,
  ): Promise<ComplianceInstanceDetail | null> {
    const base = await this.selectInstance(client, instanceId, engagementId);
    if (!base) return null;
    const { rows } = await client.query<{
      id: string;
      clock: ComplianceClock;
      previous_date: string | null;
      new_date: string;
      reason: string;
      evidence_reference: string | null;
      actor_user_id: string | null;
      actor_role: string | null;
      created_at: Date;
    }>(
      `SELECT id, clock, previous_date::text, new_date::text, reason, evidence_reference,
              actor_user_id, actor_role, created_at
       FROM hsdg.compliance_instance_overrides
       WHERE compliance_instance_id = $1
       ORDER BY created_at DESC`,
      [instanceId],
    );
    const overrides: ComplianceOverrideRecord[] = rows.map((r) => ({
      id: r.id,
      clock: r.clock,
      previousDate: r.previous_date,
      newDate: r.new_date,
      reason: r.reason,
      evidenceReference: r.evidence_reference,
      actorUserId: r.actor_user_id,
      actorRole: r.actor_role,
      createdAt: r.created_at.toISOString(),
    }));
    const deadlines = await this.selectLayers(client, instanceId);
    return { ...base, overrides, deadlines };
  }

  private async selectLayers(
    client: PoolClient,
    instanceId: string,
  ): Promise<ComplianceDeadlineLayerRecord[]> {
    const { rows } = await client.query<LayerRow>(
      `${LAYER_SELECT}
       WHERE d.compliance_instance_id = $1
       ORDER BY d.due_date, d.created_at`,
      [instanceId],
    );
    return rows.map(mapLayer);
  }

  private async selectLayer(
    client: PoolClient,
    layerId: string,
    instanceId: string,
    engagementId: string,
  ): Promise<ComplianceDeadlineLayerRecord | null> {
    const { rows } = await client.query<LayerRow>(
      `${LAYER_SELECT}
       WHERE d.id = $1 AND d.compliance_instance_id = $2 AND d.engagement_id = $3`,
      [layerId, instanceId, engagementId],
    );
    return rows[0] ? mapLayer(rows[0]) : null;
  }

  /** Complete/waive a deadline layer with an optimistic version guard (audited). */
  private async transitionLayer(
    ctx: RlsContext,
    engagementId: string,
    instanceId: string,
    layerId: string,
    opts: {
      to: ComplianceStatus;
      notes?: string;
      reason?: string;
      version?: number;
      auditAction: string;
    },
  ): Promise<ComplianceInstanceDetail> {
    return this.db.withRlsContext(ctx, async (client) => {
      const parent = await this.selectInstance(client, instanceId, engagementId);
      if (!parent) throw new NotFoundException('Compliance instance not found.');
      const before = await this.selectLayer(client, layerId, instanceId, engagementId);
      if (!before) throw new NotFoundException('Deadline layer not found.');
      if (before.status !== COMPLIANCE_STATUS.open) {
        throw new BadRequestException(
          `Deadline layer is already "${before.status}" — only open layers can change.`,
        );
      }

      const completing = opts.to === COMPLIANCE_STATUS.completed;
      // Build SET + params together so no parameter is left unreferenced (a bare,
      // unused $n makes Postgres fail with "could not determine data type").
      const setClauses: string[] = [];
      const params: unknown[] = [];
      if (completing) {
        params.push(ctx.employeeId ?? null);
        setClauses.push(
          `status = 'completed'`,
          `completed_at = now()`,
          `completed_by_employee_id = $${params.length}::uuid`,
        );
      } else {
        setClauses.push(`status = 'waived'`);
      }
      params.push(opts.notes ?? opts.reason ?? null);
      setClauses.push(`notes = COALESCE($${params.length}, notes)`);
      params.push(layerId);
      const idParam = `$${params.length}`;
      params.push(instanceId);
      const instParam = `$${params.length}`;
      params.push(engagementId);
      const engParam = `$${params.length}`;
      let versionClause = '';
      if (opts.version !== undefined) {
        params.push(opts.version);
        versionClause = ` AND version = $${params.length}`;
      }
      let updated: number;
      try {
        const result = await client.query(
          `UPDATE hsdg.compliance_instance_deadlines
           SET ${setClauses.join(', ')}, version = version + 1
           WHERE id = ${idParam} AND compliance_instance_id = ${instParam}
             AND engagement_id = ${engParam}${versionClause}`,
          params,
        );
        updated = result.rowCount ?? 0;
      } catch (err) {
        throw translateComplianceError(err);
      }
      if (updated === 0) {
        if (opts.version !== undefined && before.version !== opts.version) {
          throw new ConflictException(
            'Deadline layer was modified by someone else. Refresh and retry (stale version).',
          );
        }
        throw new ForbiddenException('Not permitted to modify this deadline layer.');
      }

      await this.audit.recordWith(client, ctx, {
        action: opts.auditAction,
        objectType: 'compliance_instance',
        objectId: instanceId,
        before: { layerId, status: before.status },
        after: { layerId, status: opts.to },
        reason: opts.reason ?? null,
      });
      return (await this.selectInstanceDetail(client, instanceId, engagementId))!;
    });
  }
}

function mapInstance(row: InstanceRow): ComplianceInstanceRecord {
  return {
    id: row.id,
    engagementId: row.engagement_id,
    complianceRuleId: row.compliance_rule_id,
    complianceRuleCode: row.rule_code,
    complianceRuleName: row.rule_name,
    complianceRuleVersionId: row.compliance_rule_version_id,
    complianceRuleVersion: row.rule_version,
    dueDateCategory: row.due_date_category,
    dueDateSource: row.due_date_source,
    referenceDate: row.reference_date,
    statutoryDeadline: row.statutory_deadline,
    statutoryDeadlineOverride: row.statutory_deadline_override,
    revisedStatutoryDeadline: row.ext_revised_due_date,
    effectiveStatutoryDeadline: row.effective_statutory,
    internalSlaDate: row.internal_sla_date,
    internalSlaOverride: row.internal_sla_override,
    effectiveInternalSlaDate: row.effective_sla,
    status: row.status,
    isStatutoryOverdue: row.is_statutory_overdue,
    isInternallyOverdue: row.is_internally_overdue,
    isExtended: row.is_extended,
    governmentExtension: mapInstanceExtension(row),
    completedAt: row.completed_at ? row.completed_at.toISOString() : null,
    completedById: row.completed_by_employee_id,
    completedByName: row.completed_by_name,
    notes: row.notes,
    version: row.version,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

/** Build the embedded government-extension summary from a joined instance row (§19). */
function mapInstanceExtension(row: InstanceRow): InstanceGovernmentExtension | null {
  if (
    row.government_extension_id === null ||
    row.ext_original_due_date === null ||
    row.ext_revised_due_date === null ||
    row.ext_notification_reference === null ||
    row.ext_applicable_population === null ||
    row.ext_effective_date === null
  ) {
    return null;
  }
  return {
    id: row.government_extension_id,
    originalDueDate: row.ext_original_due_date,
    revisedDueDate: row.ext_revised_due_date,
    notificationReference: row.ext_notification_reference,
    applicablePopulation: row.ext_applicable_population,
    effectiveDate: row.ext_effective_date,
  };
}

function mapLayer(row: LayerRow): ComplianceDeadlineLayerRecord {
  return {
    id: row.id,
    complianceInstanceId: row.compliance_instance_id,
    engagementId: row.engagement_id,
    layerType: row.layer_type,
    label: row.label,
    dueDateCategory: row.due_date_category,
    dueDate: row.due_date,
    ownerEmployeeId: row.owner_employee_id,
    ownerName: row.owner_name,
    status: row.status,
    isOverdue: row.is_overdue,
    completedAt: row.completed_at ? row.completed_at.toISOString() : null,
    completedById: row.completed_by_employee_id,
    completedByName: row.completed_by_name,
    notes: row.notes,
    version: row.version,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

function mapEvent(row: EventRow): ComplianceCalendarEventRecord {
  return {
    eventId: row.deadline_layer_id
      ? `layer:${row.deadline_layer_id}`
      : `${row.kind}:${row.compliance_instance_id}`,
    kind: row.kind,
    complianceInstanceId: row.compliance_instance_id,
    deadlineLayerId: row.deadline_layer_id,
    layerType: row.layer_type,
    engagementId: row.engagement_id,
    engagementCode: row.engagement_code,
    entityName: row.entity_name,
    serviceCode: row.service_code,
    complianceRuleCode: row.rule_code,
    complianceRuleName: row.rule_name,
    label: row.label,
    dueDateCategory: row.due_date_category,
    dueDateSource: row.due_date_source,
    dueDate: row.due_date,
    ownerName: row.owner_name,
    status: row.status,
    isOverdue: row.is_overdue,
    isExtended: row.is_extended,
    escalation: row.escalation,
    escalationAction: escalationAction(row.escalation).action,
    link: workLinkOf(
      { engagementId: row.engagement_id, engagementKind: row.engagement_kind },
      workLinkFilingOf(row),
    ),
  };
}
