import type {
  WorkSection,
  BillingModel,
  EngagementConfidentiality,
  EngagementCoveredEntity,
  EngagementEntityRole,
  ComplianceYearInput,
  EngagementKind,
  EngagementPriority,
  IndependenceRule,
  Stream,
  EngagementServiceLine,
  EngagementStatus,
  EngagementType,
  ReviewModelSlug,
  TeamRole,
} from '@hsdg/contracts';

/** The service-workflow state instance an engagement currently sits in (Phase 6, §16-19). */
export interface WorkflowStateRef {
  id: string;
  slug: string;
  name: string;
  sequence: number;
  isInitial: boolean;
  isTerminal: boolean;
}

/** A review model, ranked by rigour (Phase 7). */
export interface ReviewModelRef {
  slug: ReviewModelSlug;
  name: string;
  rank: number;
  /** Whether the accountable EP's personal sign-off is mandatory before completion. */
  requiresEpSignoff: boolean;
}

export interface EngagementSummary {
  id: string;
  engagementCode: string;
  /** statutory_audit | compliance | assignment (spec Change 1). */
  kind: EngagementKind;
  /** Set when this per-FY Compliance engagement was merged into the standing one. */
  mergedIntoId: string | null;
  entityId: string;
  entityCode: string;
  entityName: string;
  serviceId: string;
  serviceCode: string;
  serviceName: string;
  /** Every service the engagement carries, the primary first ("TDS / TCS", "GST"). */
  serviceNames: string[];
  financialYear: string;
  periodLabel: string;
  officeId: string;
  officeCode: string;
  status: EngagementStatus;
  engagementPartnerId: string | null;
  engagementPartnerName: string | null;
  engagementManagerId: string | null;
  engagementManagerName: string | null;
  predecessorEngagementId: string | null;
  plannedStartDate: string | null;
  plannedEndDate: string | null;
  acceptedAt: string | null;
  // ── Type & commercial/governance fields (§3/§7) ─────────────────────────
  engagementType: EngagementType;
  priority: EngagementPriority;
  confidentiality: EngagementConfidentiality;
  currency: string;
  billingModel: BillingModel | null;
  mandateLetterReference: string | null;
  mandateLetterDate: string | null;
  /** AU-07: the letter is valid until this day (renewal reminders at 30 and 7 days). */
  mandateLetterValidUntil: string | null;
  teamCount: number;
  version: number;
  /** Independent of lifecycle status (§17) — null until the service workflow is initialised (on 'start'). */
  currentWorkflowState: WorkflowStateRef | null;
  /** §25 snapshot of the workflow family's effective-dated version taken at 'start'. */
  workflowVersion: { id: string; version: number } | null;
  onHoldReason: string | null;
  onHoldPreviousStatus: EngagementStatus | null;
  onHoldAt: string | null;
  onHoldExpectedResumeDate: string | null;
  // ── Review state (Phase 7) ──────────────────────────────────────────────
  /** The service's required model, escalated by the review plan when set. */
  effectiveReviewModel: ReviewModelRef;
  /** The explicit review-plan escalation (rank ≥ required), or null when inheriting the service default. */
  reviewPlanModel: Omit<ReviewModelRef, 'requiresEpSignoff'> | null;
  /** A current (non-superseded) sign-off exists — the professional gate for completion. */
  isSignedOff: boolean;
  signedOffById: string | null;
  signedOffByName: string | null;
  signedOffAt: string | null;
  /** Unresolved review points; completion is blocked while this is > 0. */
  openReviewPointCount: number;
  // ── Operational state (Phase 9) ─────────────────────────────────────────
  /** Has at least one open client dependency (pending / partially received). */
  isWaitingForClient: boolean;
  openTaskCount: number;
  /** Open tasks past their due date — an INTERNAL delay, distinct from waiting-for-client. */
  internallyOverdueTaskCount: number;
  /** Open client dependencies past their escalation date — a CLIENT delay. */
  clientOverdueCount: number;
}

export interface EngagementTeamMember {
  id: string;
  employeeId: string;
  employeeCode: string;
  employeeName: string;
  roleOnEngagement: TeamRole;
  assignedAt: string;
  /** Open tasks they do or review on this engagement (as the reader sees them). */
  openTaskCount: number;
}

export interface EngagementDetail extends EngagementSummary {
  team: EngagementTeamMember[];
  /**
   * Every service carried by this engagement (multi-service, §9–§10). Always at
   * least one — the primary row mirrors the top-level serviceId/serviceName,
   * which remain for backward compatibility.
   */
  services: EngagementServiceLine[];
  /**
   * Every entity covered by this engagement (multi-entity / group, §30). Always
   * at least one — the primary row mirrors the top-level entityId.
   */
  coveredEntities: EngagementCoveredEntity[];
}

export interface AddServiceInput {
  serviceId: string;
  /** Servicing office for this service; defaults to the engagement's office. */
  officeCode?: string;
  leadEmployeeId?: string;
}

export interface AddCoveredEntityInput {
  entityId: string;
  role?: EngagementEntityRole;
}

export interface EngagementFilter {
  status?: EngagementStatus;
  kind?: EngagementKind;
  entityId?: string;
  serviceCode?: string;
  officeCode?: string;
  /** Limit to engagements the caller is personally assigned to. */
  mine?: boolean;
  /** Case-insensitive search on engagement code or client legal name. */
  search?: string;
  /** Any-of: a stream the engagement covers, or its kind (statutory_audit / assignment). */
  section?: WorkSection[];
}

export interface CreateEngagementInput {
  kind?: EngagementKind;
  entityId: string;
  /** Required for an assignment (or when kind is omitted). */
  serviceId?: string;
  financialYear: string;
  periodLabel?: string;
  officeCode?: string;
  engagementPartnerEmployeeId?: string;
  engagementManagerEmployeeId?: string;
  status?: EngagementStatus;
  plannedStartDate?: string;
  plannedEndDate?: string;
  predecessorEngagementId?: string;
  engagementType?: EngagementType;
  priority?: EngagementPriority;
  confidentiality?: EngagementConfidentiality;
  currency?: string;
  billingModel?: BillingModel;
  mandateLetterReference?: string;
  mandateLetterDate?: string;
  mandateLetterValidUntil?: string;
  /** Compliance: years in scope (default: financialYear). */
  years?: ComplianceYearInput[];
  streams?: Stream[];
  streamRegistrations?: Partial<Record<Stream, string[]>>;
  streamLeads?: Partial<Record<Stream, string>>;
  /** Filed before the portal: {stream: 'YYYY-MM' | 'FY:YYYY-YY'}. */
  priorFiled?: Partial<Record<Stream, string[]>>;
  acknowledgedIndependenceRules?: IndependenceRule[];
  /** PS-404: a partner's reason to open the engagement while the client's KYC is not complete. */
  kycOverrideReason?: string;
  /** CM-8: people to staff as members (the wizard pre-fills the client team's associates). */
  teamMemberEmployeeIds?: string[];
}

/**
 * Partial update of non-lifecycle fields. Status has no place here from
 * Phase 6 onward — it moves only through the guarded transition endpoints
 * (POST /engagements/:id/<action>), never a generic PATCH.
 */
export interface UpdateEngagementInput {
  engagementManagerEmployeeId?: string | null;
  officeCode?: string;
  plannedStartDate?: string | null;
  plannedEndDate?: string | null;
  mandateLetterReference?: string | null;
  mandateLetterDate?: string | null;
  mandateLetterValidUntil?: string | null;
  version?: number;
}

/** One row of hsdg.engagement_lifecycle_history — the engagement's business journey. */
export interface LifecycleHistoryRecord {
  id: string;
  action: string;
  fromStatus: EngagementStatus;
  toStatus: EngagementStatus;
  actorUserId: string | null;
  actorRole: string | null;
  reason: string | null;
  correlationId: string | null;
  previousVersion: number;
  resultingVersion: number;
  createdAt: string;
}

export interface AssignTeamMemberInput {
  employeeId: string;
  roleOnEngagement?: TeamRole;
}
