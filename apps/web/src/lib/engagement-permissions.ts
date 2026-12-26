import { PERMISSION } from '@hsdg/contracts';
import { actsOnAllClients, can, type Principal } from './principal';
import type { EngagementDetail } from './types';

/** Past doing: only engagement.assign changes its people (mirrors the API). */
const FINISHED_STATUSES: readonly string[] = [
  'completed',
  'closed',
  'declined',
  'withdrawn',
  'cancelled',
  'merged',
];

/**
 * What the current user may do to an engagement — a UI mirror of the server's
 * rules, used only to hide buttons that would be refused. The server stays the
 * source of truth:
 *  - every review/lifecycle endpoint requires `engagement.manage`;
 *  - the `engagements_update` RLS policy admits only a "lead": the Managing
 *    Partner (by effective role — `ctx_is_business_firmwide()`), or the
 *    engagement's EP or manager (`is_engagement_lead`);
 *  - an EP review, and sign-off under an EP-required review model, must be the
 *    accountable EP (EngagementReviewsService);
 *  - reopen is Managing-Partner-only by effective role (managingPartnerOnlyGuard);
 *  - `engagement.assign` (Managing Partner, administrator) changes the
 *    partner, manager and team at any stage; while the engagement is open its
 *    own EP — or the client's partner — changes the manager and team, and its
 *    manager — or the client's manager — the team; everyone else only sees
 *    them (EngagementsService.assertMayChange, RBAC-2);
 *  - complete needs a current sign-off and no open review points
 *    (reviewSignedOffGuard).
 */
export interface EngagementAbilities {
  /** May change status and record reviews at all (permission + lead). */
  canManage: boolean;
  canRecordReview: boolean;
  canRecordEpReview: boolean;
  canSignOff: boolean;
  /** A lead who cannot sign off only because the review model needs the EP. */
  awaitingEpSignOff: boolean;
  canReopen: boolean;
  /** May change the Engagement Partner (engagement.assign). */
  canChangePartner: boolean;
  /** May change the manager: engagement.assign, or (while open) the EP or the client's partner. */
  canChangeManager: boolean;
  /**
   * May add, remove and re-role team: engagement.assign, or (while open) the EP
   * or manager, or the client's partner or manager.
   */
  canChangeTeam: boolean;
  /** Why Complete would be refused right now, or null if it would pass. */
  completeBlockedReason: string | null;
}

type EngagementFacts = Pick<
  EngagementDetail,
  | 'status'
  | 'engagementPartnerId'
  | 'engagementManagerId'
  | 'isSignedOff'
  | 'openReviewPointCount'
  | 'effectiveReviewModel'
>;

/** The client's partner and manager (strict access), when known. */
export interface ClientLeadIds {
  clientPartnerId?: string | null;
  clientManagerId?: string | null;
}

export function engagementAbilities(
  principal: Principal | null,
  e: EngagementFacts,
  client: ClientLeadIds = {},
): EngagementAbilities {
  const employeeId = principal?.employeeId ?? null;
  // The server keys firm-wide authority off the *effective* role, not held roles.
  const isMp = principal?.effectiveRole === 'managing_partner';
  const isEp = !!employeeId && e.engagementPartnerId === employeeId;
  const isManager = !!employeeId && e.engagementManagerId === employeeId;
  // Given every client: runs any engagement and may hand it to another manager.
  const onAll = actsOnAllClients(principal);
  const isClientPartner = onAll || (!!employeeId && client.clientPartnerId === employeeId);
  const isClientManager = onAll || (!!employeeId && client.clientManagerId === employeeId);
  const canManage =
    can(principal, PERMISSION.engagementManage) && (isMp || isEp || isManager || onAll);

  const reviewOpen = canManage && e.status === 'active' && !e.isSignedOff;
  const canAssign = can(principal, PERMISSION.engagementAssign);
  const open = !FINISHED_STATUSES.includes(e.status);
  const epGateBlocks = e.effectiveReviewModel.requiresEpSignoff && !isEp;

  let completeBlockedReason: string | null = null;
  if (!e.isSignedOff) {
    completeBlockedReason = e.effectiveReviewModel.requiresEpSignoff
      ? 'The Engagement Partner must sign off first.'
      : 'The engagement must be signed off first.';
  } else if (e.openReviewPointCount > 0) {
    completeBlockedReason = `Resolve the ${e.openReviewPointCount} open review point(s) first.`;
  }

  return {
    canManage,
    canRecordReview: reviewOpen,
    canRecordEpReview: reviewOpen && isEp,
    canSignOff: reviewOpen && !epGateBlocks,
    awaitingEpSignOff: reviewOpen && epGateBlocks,
    canReopen: canManage && isMp,
    canChangePartner: canAssign,
    canChangeManager: canAssign || (open && (isEp || isClientPartner)),
    canChangeTeam: canAssign || (open && (isEp || isManager || isClientPartner || isClientManager)),
    completeBlockedReason,
  };
}
