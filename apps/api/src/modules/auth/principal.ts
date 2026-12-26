import type { RoleSlug } from '@hsdg/contracts';
import type { RlsContext } from '../../database/rls-context';

/**
 * The authenticated actor for a request. Built once by the auth layer from the
 * verified token + the identity store, then attached to the request and used
 * for authorisation and to derive the database security context.
 */
export interface Principal {
  userId: string;
  email: string;
  displayName: string;
  officeId: string;
  officeCode: string;
  /** The user's linked employee id, if any (drives engagement-assignment access). */
  employeeId: string | null;
  roles: RoleSlug[];
  /**
   * Highest-precedence role — what RLS policies test (firm-wide vs office).
   * Undefined when the user holds no role; the database context role is then
   * empty, so RLS treats them as office-scoped with no firm-wide access.
   */
  effectiveRole: RoleSlug | undefined;
  permissions: string[];
  /** Given every client: stands on each where its own manager stands (RLS decides). */
  seesAllClients?: boolean;
  mfaRequired: boolean;
  mfaSatisfied: boolean;
  /** How this session was signed in (Microsoft, portal password, an administrator's approval, or dev token). */
  authMethod?: 'microsoft' | 'password' | 'approval' | 'dev';
  /** Approved sessions: when it was approved (epoch seconds); renewing cannot pass its limit. */
  approvedAt?: number;
}

/** Derive the transaction-local database security context from a principal. */
export function rlsContextFromPrincipal(principal: Principal): RlsContext {
  return {
    userId: principal.userId,
    role: principal.effectiveRole ?? '',
    roles: principal.roles,
    officeId: principal.officeId,
    ...(principal.employeeId ? { employeeId: principal.employeeId } : {}),
  };
}
