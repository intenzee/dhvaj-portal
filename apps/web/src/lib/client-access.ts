import {
  FIRM_CHECK,
  PERMISSION,
  isBusinessFirmwide,
  type FirmChecks,
  type RoleSlug,
} from '@hsdg/contracts';
import { actsOnAllClients, can, type Principal } from './principal';

/** Roles that can hold a client as its partner or manager (RBAC-1). */
const CLIENT_LEAD_ROLES: readonly RoleSlug[] = ['managing_partner', 'partner', 'manager'];

const strictFor = (principal: Principal, checks: FirmChecks): boolean =>
  !!checks[FIRM_CHECK.assignedClientsOnly] &&
  !isBusinessFirmwide(principal.effectiveRole, principal.roles ?? []);

/**
 * May this person open new engagements? With strict access on, only the
 * client's partner or manager may (and the firm-wide), so staff and articles
 * — who can never be a client's lead — don't get the button. The API decides
 * per client; this only hides what would be refused. Pure — tested.
 */
export function mayOpenEngagements(principal: Principal | null, checks: FirmChecks): boolean {
  if (!principal || !can(principal, PERMISSION.engagementCreate)) return false;
  if (!strictFor(principal, checks)) return true;
  return CLIENT_LEAD_ROLES.some(
    (r) => principal.effectiveRole === r || (principal.roles ?? []).includes(r),
  );
}

/**
 * Which clients the new-engagement picker offers: under strict access, only
 * the ones the person is partner or manager of (`mine=any`); otherwise, and
 * for someone given every client, all they can see. Pure — tested.
 */
export function engagementClientScope(
  principal: Principal | null,
  checks: FirmChecks,
): 'any' | undefined {
  if (!principal || actsOnAllClients(principal)) return undefined;
  return strictFor(principal, checks) ? 'any' : undefined;
}
