/**
 * RBAC-2 · Engagement people: bulk assignment from the Engagements list, and
 * a team member's role changed in place on the Team tab.
 *
 * Who may change what (the same rules as one engagement at a time):
 *   - Engagement Partner: the Managing Partner or an administrator
 *     (engagement.assign), at any stage.
 *   - Manager: engagement.assign at any stage; while the engagement is open,
 *     its Engagement Partner or the client's partner.
 *   - Team (add, remove, change a member's role): engagement.assign at any
 *     stage; while open, its Engagement Partner / Manager or the client's
 *     partner / manager.
 *
 * Who may be picked: anyone who HOLDS the role, whatever their other roles —
 * someone who is both Partner and Manager appears in both pickers.
 *   - Engagement Partner: holds Partner or Managing Partner (or is
 *     partner-grade).
 *   - Manager: holds Manager, Partner or Managing Partner (or is manager-grade
 *     or above).
 */

import type { TeamRole } from './engagements';

/** Most engagements one bulk request may change. */
export const BULK_ENGAGEMENT_PEOPLE_MAX = 200;

/**
 * POST /engagements/people/bulk — give the ticked engagements this partner,
 * this manager and/or these team members. Omit a field to leave it. Each
 * engagement is checked and saved on its own; the rest still go through.
 * Every change is audited and notified as if made one at a time.
 */
export interface BulkEngagementPeopleInput {
  engagementIds: string[];
  engagementPartnerId?: string;
  engagementManagerId?: string;
  /** Added to each engagement's team; someone already on it (or its lead) is left as is. */
  addMembers?: { employeeId: string; roleOnEngagement?: TeamRole }[];
  /** Recorded on the audit trail with each change. */
  reason?: string;
}

export interface BulkEngagementPeopleSkip {
  engagementId: string;
  /** Null when the engagement was not found or cannot be seen. */
  engagementCode: string | null;
  reason: string;
}

export interface BulkEngagementPeopleResult {
  /** Engagements where at least one thing changed. */
  updated: number;
  /** Engagements where nothing needed changing. */
  unchanged: number;
  skipped: BulkEngagementPeopleSkip[];
}

/** PATCH /engagements/:id/team/:employeeId — change a member's role on the engagement. */
export interface UpdateTeamMemberInput {
  roleOnEngagement: TeamRole;
}
