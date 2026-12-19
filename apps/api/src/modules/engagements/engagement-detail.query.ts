import type { PoolClient } from 'pg';
import { OPEN_TASK_STATUSES } from '@hsdg/contracts';
import type {
  BillingModel,
  EngagementConfidentiality,
  EngagementCoveredEntity,
  EngagementEntityRole,
  EngagementKind,
  EngagementPriority,
  EngagementServiceLine,
  EngagementServiceStatus,
  EngagementStatus,
  EngagementType,
  ReviewModelSlug,
  Stream,
} from '@hsdg/contracts';
import type { EngagementDetail, EngagementSummary } from './engagements.types';

/** The entities covered by an engagement (multi-entity / group, §30), primary first. */
export async function selectEngagementCoveredEntities(
  client: PoolClient,
  engagementId: string,
): Promise<EngagementCoveredEntity[]> {
  const { rows } = await client.query<{
    id: string;
    entity_id: string;
    entity_code: string;
    legal_name: string;
    is_primary: boolean;
    role: EngagementEntityRole;
    status: 'active' | 'removed';
    created_at: Date;
  }>(
    `SELECT ee.id, ee.entity_id, ent.entity_code, ent.legal_name,
            ee.is_primary, ee.role, ee.status, ee.created_at
     FROM hsdg.engagement_entities ee
     JOIN hsdg.entities ent ON ent.id = ee.entity_id
     WHERE ee.engagement_id = $1
     ORDER BY ee.is_primary DESC, ent.legal_name`,
    [engagementId],
  );
  return rows.map((r) => ({
    id: r.id,
    entityId: r.entity_id,
    entityCode: r.entity_code,
    entityName: r.legal_name,
    isPrimary: r.is_primary,
    role: r.role,
    status: r.status,
    createdAt: r.created_at.toISOString(),
  }));
}

/** The service lines carried by an engagement (multi-service, §9–§10), primary first. */
export async function selectEngagementServices(
  client: PoolClient,
  engagementId: string,
): Promise<EngagementServiceLine[]> {
  const { rows } = await client.query<{
    id: string;
    service_id: string;
    service_code: string;
    service_name: string;
    is_primary: boolean;
    status: EngagementServiceStatus;
    office_id: string;
    office_code: string;
    lead_employee_id: string | null;
    lead_employee_name: string | null;
    created_at: Date;
    stream: Stream | null;
  }>(
    `SELECT es.id, es.service_id, s.code AS service_code, s.name AS service_name,
            es.is_primary, es.status, es.office_id, o.code AS office_code,
            es.lead_employee_id, led.full_name AS lead_employee_name, es.created_at,
            COALESCE(s.stream, live.stream) AS stream
     FROM hsdg.engagement_services es
     JOIN hsdg.services s ON s.id = es.service_id
     JOIN hsdg.offices o ON o.id = es.office_id
     LEFT JOIN hsdg.employees led ON led.id = es.lead_employee_id
     LEFT JOIN hsdg.services live ON live.id = s.folded_into_service_id
     WHERE es.engagement_id = $1
     ORDER BY es.is_primary DESC, s.name`,
    [engagementId],
  );
  return rows.map((r) => ({
    id: r.id,
    serviceId: r.service_id,
    serviceCode: r.service_code,
    serviceName: r.service_name,
    isPrimary: r.is_primary,
    status: r.status,
    officeId: r.office_id,
    officeCode: r.office_code,
    leadEmployeeId: r.lead_employee_id,
    leadEmployeeName: r.lead_employee_name,
    createdAt: r.created_at.toISOString(),
    stream: r.stream,
  }));
}

/**
 * The one read shape for an engagement row, shared by the CRUD service and the
 * Phase 6 lifecycle/workflow services so they never drift against each other.
 */
export const ENGAGEMENT_BASE = `
  SELECT eng.id, eng.engagement_code, eng.kind, eng.merged_into_id, eng.entity_id, ent.entity_code, ent.legal_name AS entity_name,
         eng.service_id, s.code AS service_code, s.name AS service_name,
         eng.financial_year, eng.period_label, eng.office_id, o.code AS office_code,
         eng.status, eng.engagement_partner_id, ep.full_name AS ep_name,
         eng.engagement_manager_id, mgr.full_name AS manager_name,
         eng.predecessor_engagement_id, eng.planned_start_date, eng.planned_end_date,
         eng.accepted_at, eng.version,
         eng.engagement_type, eng.priority, eng.confidentiality, eng.currency,
         eng.billing_model, eng.mandate_letter_reference, eng.mandate_letter_date::text,
         eng.mandate_letter_valid_until::text,
         eng.current_workflow_state_id, ws.slug AS workflow_state_slug, ws.name AS workflow_state_name,
         ws.sequence AS workflow_state_sequence, ws.is_initial AS workflow_state_is_initial,
         ws.is_terminal AS workflow_state_is_terminal,
         eng.workflow_version_id, wv.version AS workflow_version_number,
         eng.on_hold_reason, eng.on_hold_previous_status, eng.on_hold_at, eng.on_hold_expected_resume_date,
         -- Review state (Phase 7): effective model = review-plan escalation, else the service default.
         COALESCE(rmplan.slug, rmreq.slug) AS effective_review_model_slug,
         COALESCE(rmplan.name, rmreq.name) AS effective_review_model_name,
         COALESCE(rmplan.rank, rmreq.rank) AS effective_review_model_rank,
         COALESCE(rmplan.requires_ep_signoff, rmreq.requires_ep_signoff) AS effective_requires_ep_signoff,
         eng.review_model_id AS review_plan_model_id,
         rmplan.slug AS review_plan_model_slug, rmplan.name AS review_plan_model_name,
         rmplan.rank AS review_plan_model_rank,
         so.id AS sign_off_id, so.reviewer_employee_id AS signed_off_by_id,
         sob.full_name AS signed_off_by_name, so.created_at AS signed_off_at,
         (SELECT count(*) FROM hsdg.engagement_review_points rp
            WHERE rp.engagement_id = eng.id AND rp.status = 'open')::int AS open_review_point_count,
         -- Operational state (Phase 9): waiting-for-client vs internally overdue.
         EXISTS (SELECT 1 FROM hsdg.client_dependencies cd
                 WHERE cd.engagement_id = eng.id
                   AND cd.status IN ('pending', 'partially_received')) AS is_waiting_for_client,
         (SELECT count(*) FROM hsdg.tasks t
            WHERE t.engagement_id = eng.id AND t.status NOT IN ('done', 'cancelled'))::int
            AS open_task_count,
         (SELECT count(*) FROM hsdg.tasks t
            WHERE t.engagement_id = eng.id AND t.status NOT IN ('done', 'cancelled')
              AND t.due_date IS NOT NULL AND t.due_date < CURRENT_DATE)::int
            AS internally_overdue_task_count,
         (SELECT count(*) FROM hsdg.client_dependencies cd
            WHERE cd.engagement_id = eng.id AND cd.status IN ('pending', 'partially_received')
              AND cd.escalation_date IS NOT NULL AND cd.escalation_date < CURRENT_DATE)::int
            AS client_overdue_count
  FROM hsdg.engagements eng
  JOIN hsdg.entities ent ON ent.id = eng.entity_id
  JOIN hsdg.services s ON s.id = eng.service_id
  JOIN hsdg.offices o ON o.id = eng.office_id
  JOIN hsdg.review_models rmreq ON rmreq.id = s.required_review_model_id
  LEFT JOIN hsdg.review_models rmplan ON rmplan.id = eng.review_model_id
  LEFT JOIN hsdg.employees ep ON ep.id = eng.engagement_partner_id
  LEFT JOIN hsdg.employees mgr ON mgr.id = eng.engagement_manager_id
  LEFT JOIN hsdg.workflow_states ws ON ws.id = eng.current_workflow_state_id
  LEFT JOIN hsdg.workflow_versions wv ON wv.id = eng.workflow_version_id
  LEFT JOIN LATERAL (
    SELECT r.id, r.reviewer_employee_id, r.created_at
    FROM hsdg.engagement_reviews r
    WHERE r.engagement_id = eng.id AND r.review_type = 'sign_off' AND r.superseded_at IS NULL
    ORDER BY r.created_at DESC LIMIT 1
  ) so ON true
  LEFT JOIN hsdg.employees sob ON sob.id = so.reviewer_employee_id`;

export interface EngagementRow {
  id: string;
  engagement_code: string;
  kind: EngagementKind;
  merged_into_id: string | null;
  entity_id: string;
  entity_code: string;
  entity_name: string;
  service_id: string;
  service_code: string;
  service_name: string;
  financial_year: string;
  period_label: string;
  office_id: string;
  office_code: string;
  status: EngagementStatus;
  engagement_partner_id: string | null;
  ep_name: string | null;
  engagement_manager_id: string | null;
  manager_name: string | null;
  predecessor_engagement_id: string | null;
  planned_start_date: string | null;
  planned_end_date: string | null;
  accepted_at: Date | null;
  version: number;
  engagement_type: EngagementType;
  priority: EngagementPriority;
  confidentiality: EngagementConfidentiality;
  currency: string;
  billing_model: BillingModel | null;
  mandate_letter_reference: string | null;
  mandate_letter_date: string | null;
  mandate_letter_valid_until: string | null;
  current_workflow_state_id: string | null;
  workflow_state_slug: string | null;
  workflow_state_name: string | null;
  workflow_state_sequence: number | null;
  workflow_state_is_initial: boolean | null;
  workflow_state_is_terminal: boolean | null;
  workflow_version_id: string | null;
  workflow_version_number: number | null;
  on_hold_reason: string | null;
  on_hold_previous_status: string | null;
  on_hold_at: Date | null;
  on_hold_expected_resume_date: string | null;
  effective_review_model_slug: string;
  effective_review_model_name: string;
  effective_review_model_rank: number;
  effective_requires_ep_signoff: boolean;
  review_plan_model_id: string | null;
  review_plan_model_slug: string | null;
  review_plan_model_name: string | null;
  review_plan_model_rank: number | null;
  sign_off_id: string | null;
  signed_off_by_id: string | null;
  signed_off_by_name: string | null;
  signed_off_at: Date | null;
  open_review_point_count: number;
  is_waiting_for_client: boolean;
  open_task_count: number;
  internally_overdue_task_count: number;
  client_overdue_count: number;
}

export function mapEngagement(
  row: EngagementRow & { team_count: string; service_names?: string[] | null },
): EngagementSummary {
  return {
    id: row.id,
    engagementCode: row.engagement_code,
    kind: row.kind,
    mergedIntoId: row.merged_into_id,
    entityId: row.entity_id,
    entityCode: row.entity_code,
    entityName: row.entity_name,
    serviceId: row.service_id,
    serviceCode: row.service_code,
    serviceName: row.service_name,
    serviceNames: row.service_names?.length ? row.service_names : [row.service_name],
    financialYear: row.financial_year,
    periodLabel: row.period_label,
    officeId: row.office_id,
    officeCode: row.office_code,
    status: row.status,
    engagementPartnerId: row.engagement_partner_id,
    engagementPartnerName: row.ep_name,
    engagementManagerId: row.engagement_manager_id,
    engagementManagerName: row.manager_name,
    predecessorEngagementId: row.predecessor_engagement_id,
    plannedStartDate: row.planned_start_date,
    plannedEndDate: row.planned_end_date,
    acceptedAt: row.accepted_at ? row.accepted_at.toISOString() : null,
    engagementType: row.engagement_type,
    priority: row.priority,
    confidentiality: row.confidentiality,
    currency: row.currency,
    billingModel: row.billing_model,
    mandateLetterReference: row.mandate_letter_reference,
    mandateLetterDate: row.mandate_letter_date,
    mandateLetterValidUntil: row.mandate_letter_valid_until,
    teamCount: Number(row.team_count),
    version: row.version,
    currentWorkflowState: row.current_workflow_state_id
      ? {
          id: row.current_workflow_state_id,
          slug: row.workflow_state_slug!,
          name: row.workflow_state_name!,
          sequence: row.workflow_state_sequence!,
          isInitial: row.workflow_state_is_initial!,
          isTerminal: row.workflow_state_is_terminal!,
        }
      : null,
    workflowVersion: row.workflow_version_id
      ? { id: row.workflow_version_id, version: row.workflow_version_number! }
      : null,
    onHoldReason: row.on_hold_reason,
    onHoldPreviousStatus: (row.on_hold_previous_status as EngagementStatus | null) ?? null,
    onHoldAt: row.on_hold_at ? row.on_hold_at.toISOString() : null,
    onHoldExpectedResumeDate: row.on_hold_expected_resume_date,
    effectiveReviewModel: {
      slug: row.effective_review_model_slug as ReviewModelSlug,
      name: row.effective_review_model_name,
      rank: row.effective_review_model_rank,
      requiresEpSignoff: row.effective_requires_ep_signoff,
    },
    reviewPlanModel: row.review_plan_model_id
      ? {
          slug: row.review_plan_model_slug as ReviewModelSlug,
          name: row.review_plan_model_name!,
          rank: row.review_plan_model_rank!,
        }
      : null,
    isSignedOff: row.sign_off_id !== null,
    signedOffById: row.signed_off_by_id,
    signedOffByName: row.signed_off_by_name,
    signedOffAt: row.signed_off_at ? row.signed_off_at.toISOString() : null,
    openReviewPointCount: Number(row.open_review_point_count),
    isWaitingForClient: row.is_waiting_for_client,
    openTaskCount: Number(row.open_task_count),
    internallyOverdueTaskCount: Number(row.internally_overdue_task_count),
    clientOverdueCount: Number(row.client_overdue_count),
  };
}

/** Full detail (summary + team roster) for one engagement, or null if RLS hides it / it doesn't exist. */
export async function selectEngagementDetail(
  client: PoolClient,
  id: string,
): Promise<EngagementDetail | null> {
  const { rows } = await client.query<EngagementRow>(`${ENGAGEMENT_BASE} WHERE eng.id = $1`, [id]);
  if (!rows[0]) return null;
  const team = await client.query<{
    id: string;
    employee_id: string;
    employee_code: string;
    full_name: string;
    role_on_engagement: EngagementDetail['team'][number]['roleOnEngagement'];
    assigned_at: Date;
    open_task_count: number;
  }>(
    // Open tasks each person does or reviews here: who is busy, and what a
    // removal hands over. Counted through the reader's own RLS.
    `SELECT t.id, t.employee_id, e.employee_code, e.full_name, t.role_on_engagement, t.assigned_at,
            (SELECT count(*)::int FROM hsdg.tasks ot
              WHERE ot.engagement_id = t.engagement_id AND ot.status = ANY($2::text[])
                AND (ot.assigned_to_employee_id = t.employee_id
                     OR ot.reviewer_employee_id = t.employee_id)) AS open_task_count
     FROM hsdg.engagement_team t
     JOIN hsdg.employees e ON e.id = t.employee_id
     WHERE t.engagement_id = $1
     ORDER BY t.assigned_at`,
    [id, OPEN_TASK_STATUSES],
  );
  const services = await selectEngagementServices(client, id);
  const coveredEntities = await selectEngagementCoveredEntities(client, id);
  return {
    ...mapEngagement({ ...rows[0], team_count: String(team.rows.length) }),
    team: team.rows.map((m) => ({
      id: m.id,
      employeeId: m.employee_id,
      employeeCode: m.employee_code,
      employeeName: m.full_name,
      roleOnEngagement: m.role_on_engagement,
      assignedAt: m.assigned_at.toISOString(),
      openTaskCount: m.open_task_count,
    })),
    services,
    coveredEntities,
  };
}
