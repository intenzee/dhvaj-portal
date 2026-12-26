/**
 * RBAC-1 · Who a client belongs to, and the strict access that follows.
 *
 *   Partner  — the client's partner. Sees the client, every engagement on it,
 *              and signs off. Hands the client to a manager.
 *   Manager  — the client's manager (optional). Sees the client and every
 *              engagement on it, runs them and assigns the articles.
 *   Every client — a Partner or Manager the Managing Partner gave every client
 *              (Administration → Users) stands on each where its manager does.
 *   Article / Senior — only the engagements they are on (engagement team,
 *              EP/EM or a task given to them), and those clients read-only.
 *
 * With the firm check `assigned_clients_only` on ("strict access"), nobody below
 * Managing Partner / administrator sees a client or engagement through their
 * office any more; only through the links above.
 */

import type { TeamPerson } from './teams';

/** A client's partner or manager, as lists and Client 360 show them. */
export interface ClientLeadRef {
  id: string;
  fullName: string;
}

/** On every client list row and on the client detail. */
export interface ClientLeads {
  clientPartner: ClientLeadRef | null;
  clientManager: ClientLeadRef | null;
}

/** What the signed-in person may change on this client's leads (client detail only). */
export interface ClientLeadsAbilities {
  /** Managing Partner or administrator. */
  canSetPartner: boolean;
  /** Managing Partner, administrator, or this client's partner. */
  canSetManager: boolean;
}

/**
 * PATCH /entities/:id/leads — set or clear a client's partner and/or manager.
 * Omit a field to leave it; send null to clear it. `version` is the client's.
 * The partner must hold the Partner (or Managing Partner) role; the manager the
 * Manager role or above. Audited as `entity.leads_changed`.
 */
export interface UpdateClientLeadsInput {
  version: number;
  clientPartnerId?: string | null;
  clientManagerId?: string | null;
}

/**
 * POST /entities/leads/bulk — "give these clients to this manager". Each client
 * is checked on its own (the caller must be allowed to change it); the rest
 * still go through.
 */
export interface BulkClientLeadsInput {
  entityIds: string[];
  clientPartnerId?: string | null;
  clientManagerId?: string | null;
}

export interface BulkClientLeadsResult {
  updated: number;
  skipped: { entityId: string; reason: string }[];
}

/**
 * GET /entities/lead-candidates?role=partner|manager — people who may be made a
 * client's partner (Partner / Managing Partner) or manager (Manager and above),
 * active only, sorted by name.
 */
export type ClientLeadCandidate = TeamPerson;

/** Query filters added to GET /entities. */
export interface ClientLeadFilters {
  clientPartnerId?: string;
  clientManagerId?: string;
  /** `partner` = clients I am partner of, `manager` = I am manager of, `any` = either. */
  mine?: 'partner' | 'manager' | 'any';
  /** true = clients with no partner yet (admin clean-up). */
  noPartner?: boolean;
}

// ── Review & sign-off readiness (engagement tab) ────────────────────────────

export const ENGAGEMENT_SIGN_OFF_STATUS = { ok: 'ok', warn: 'warn', block: 'block' } as const;
export type EngagementSignOffCheckStatus =
  (typeof ENGAGEMENT_SIGN_OFF_STATUS)[keyof typeof ENGAGEMENT_SIGN_OFF_STATUS];

/** One line of the partner's "is everything filled in?" list. */
export interface EngagementSignOffCheck {
  /** Stable key, e.g. `open_tasks`, `review_points`, `client_items`, `filings`, `documents`, `time`, `team`, `invoice`. */
  key: string;
  label: string;
  /** `block` stops sign-off; `warn` is shown but does not stop it. */
  status: EngagementSignOffCheckStatus;
  /** "3 tasks still open", "All 12 filings lodged". */
  detail: string;
  count?: number;
  /** Engagement tab to open to fix it, e.g. `work`, `documents`, `compliance`. */
  tab?: string;
}

/** GET /engagements/:id/sign-off-readiness */
export interface EngagementSignOffReadiness {
  engagementId: string;
  isSignedOff: boolean;
  signedOffByName: string | null;
  signedOffAt: string | null;
  /** Whether the review model needs the Engagement Partner (else any lead). */
  requiresEpSignoff: boolean;
  /** The signed-in person may press Sign off (right person, nothing blocking). */
  canSignOff: boolean;
  /** The signed-in person is someone who may sign off here (EP, or a lead when the model allows). */
  isSigner: boolean;
  checks: EngagementSignOffCheck[];
}
