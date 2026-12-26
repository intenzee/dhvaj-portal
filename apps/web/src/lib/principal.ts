import type { PermissionSlug, RoleSlug } from '@hsdg/contracts';

/** The authenticated principal, as returned by `GET /auth/me`. */
export interface Principal {
  userId: string;
  email: string;
  displayName: string;
  officeId: string;
  officeCode: string;
  employeeId: string | null;
  roles: RoleSlug[];
  effectiveRole: RoleSlug | undefined;
  permissions: PermissionSlug[];
  /** A Partner or Manager given every client: acts on each as its manager does. */
  seesAllClients?: boolean;
  mfaRequired: boolean;
  mfaSatisfied: boolean;
  /** How this session signed in: a portal password, an approval, Microsoft, or dev token. */
  authMethod?: 'microsoft' | 'password' | 'approval' | 'dev';
}

/** Does the principal hold the given permission? */
export function can(principal: Principal | null, permission: PermissionSlug): boolean {
  return !!principal && principal.permissions.includes(permission);
}

/** Acts on every client as its own manager does (hsdg.ctx_sees_all_clients). */
export function actsOnAllClients(principal: Principal | null): boolean {
  return (
    !!principal?.seesAllClients &&
    !!principal.employeeId &&
    (principal.effectiveRole === 'partner' || principal.effectiveRole === 'manager')
  );
}

/** Is the principal any of the given roles (by effective role or held roles)? */
export function hasRole(principal: Principal | null, ...roles: RoleSlug[]): boolean {
  if (!principal) return false;
  return roles.some((r) => principal.effectiveRole === r || principal.roles.includes(r));
}

const ROLE_LABELS: Record<RoleSlug, string> = {
  managing_partner: 'Managing Partner',
  admin: 'Administrator',
  partner: 'Partner',
  manager: 'Manager',
  senior: 'Senior',
  article: 'Article',
  accountant: 'Accountant',
  hr: 'HR',
};

export function roleLabel(role: RoleSlug | undefined): string {
  return role ? ROLE_LABELS[role] : 'No role';
}

/** Two-letter initials from a display name, for avatars. */
export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  const first = parts[0]![0] ?? '';
  const last = parts.length > 1 ? (parts[parts.length - 1]![0] ?? '') : '';
  return (first + last).toUpperCase();
}
