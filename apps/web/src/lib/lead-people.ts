import type { EngagementLeadRow } from './types';

/**
 * Change list 1 and 3: who may hold a lead place goes by the roles a person
 * holds, and the pickers label people by those roles, not their grade.
 *   partner — Engagement Partner: holds Partner or Managing Partner.
 *   manager — Engagement Manager / client's manager: holds Manager.
 *   stream  — stream lead: holds Manager, Partner or Managing Partner.
 */
export type LeadPlace = 'partner' | 'manager' | 'stream';

const LEAD_ROLES = [
  ['managing_partner', 'Managing Partner'],
  ['partner', 'Partner'],
  ['manager', 'Manager'],
] as const;

/** "Managing Partner, Partner, Manager" — the lead roles held, highest first. */
export function leadRolesLabel(roles: readonly string[] | undefined, fallback = ''): string {
  const held = new Set(roles ?? []);
  const labels = LEAD_ROLES.filter(([slug]) => held.has(slug)).map(([, label]) => label);
  return labels.length ? labels.join(', ') : fallback;
}

/** May this person hold the place? */
export function mayHold(p: EngagementLeadRow, place: LeadPlace): boolean {
  if (place === 'partner') return p.isPartner;
  if (place === 'manager') return p.canManage === true;
  return p.canLeadStream === true;
}

/** The picker line: "Arjun Shakya — Manager (DEL)". */
export function leadOptionLabel(p: EngagementLeadRow): string {
  const roles = leadRolesLabel(p.roles, p.gradeName);
  return `${p.fullName} — ${roles}${p.officeCode ? ` (${p.officeCode})` : ''}`;
}

/** The people who may hold the place, by name. */
export function leadsFor(
  people: readonly EngagementLeadRow[] | undefined,
  place: LeadPlace,
): EngagementLeadRow[] {
  return (people ?? [])
    .filter((p) => mayHold(p, place))
    .sort((a, b) => a.fullName.localeCompare(b.fullName));
}
