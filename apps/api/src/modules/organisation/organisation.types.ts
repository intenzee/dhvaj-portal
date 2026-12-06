import type { EmploymentStatus, GradeSlug } from '@hsdg/contracts';

/**
 * Someone who can lead an engagement or a stream, firm-wide. Deliberately
 * narrow: what the Engagement Partner / Manager / stream lead pickers show.
 * Who qualifies goes by the roles held (change list 1 and 3), not the grade.
 */
export interface EngagementLeadCandidate {
  id: string;
  fullName: string;
  gradeSlug: GradeSlug;
  gradeName: string;
  /** May be the Engagement Partner (holds Partner / Managing Partner). */
  isPartner: boolean;
  officeCode: string;
  /** Role slugs the person holds, for the picker label. */
  roles: string[];
  /** May be the Engagement Manager or a client's manager (holds Manager). */
  canManage: boolean;
  /** May lead a stream (holds Manager, Partner or Managing Partner). */
  canLeadStream: boolean;
}

/** An employee as exposed by the API (RLS decides which are visible). */
export interface EmployeeRecord {
  id: string;
  employeeCode: string;
  fullName: string;
  userId: string | null;
  userEmail: string | null;
  gradeSlug: GradeSlug;
  gradeName: string;
  isPartner: boolean;
  officeId: string;
  officeCode: string;
  reportsToId: string | null;
  reportsToName: string | null;
  employmentStatus: EmploymentStatus;
  dateOfJoining: string;
  dateOfExit: string | null;
  membershipNo: string | null;
  partnerSince: string | null;
  /** Certificate of practice (partners): only a holder with a valid COP signs a tax audit. */
  copNo: string | null;
  /** ISO date the COP is valid until. */
  copValidUntil: string | null;
  /** Optimistic-concurrency token; increments on every update. */
  version: number;
}

export interface EmployeeFilter {
  status?: EmploymentStatus;
  gradeSlug?: GradeSlug;
  officeCode?: string;
}

export interface CreateEmployeeInput {
  employeeCode: string;
  fullName: string;
  gradeSlug: GradeSlug;
  officeCode: string;
  dateOfJoining: string;
  userId?: string;
  reportsToId?: string;
  employmentStatus?: EmploymentStatus;
  membershipNo?: string;
  partnerSince?: string;
  copNo?: string;
  copValidUntil?: string;
}

export interface UpdateEmployeeInput {
  fullName?: string;
  gradeSlug?: GradeSlug;
  officeCode?: string;
  reportsToId?: string | null;
  employmentStatus?: EmploymentStatus;
  dateOfExit?: string | null;
  userId?: string | null;
  /** Partner profile (partner grade only). */
  membershipNo?: string | null;
  partnerSince?: string | null;
  copNo?: string | null;
  copValidUntil?: string | null;
  /** Expected current version. If given and stale, the update fails with 409. */
  version?: number;
}
