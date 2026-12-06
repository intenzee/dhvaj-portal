/**
 * Change list item 7 — "my" filings: the obligations on engagements the caller
 * is personally on, as Engagement Partner, Engagement Manager, a team member, or
 * the client's partner or manager. Strict access does not change it: a person
 * who can see an office's engagements still counts only their own here.
 *
 * `eng` is the SQL alias (or expression) holding the engagement id.
 */
export function personallyOnEngagement(eng: string): string {
  return `EXISTS (
    SELECT 1 FROM hsdg.engagements pe
      LEFT JOIN hsdg.entities pen ON pen.id = pe.entity_id
     WHERE pe.id = ${eng}
       AND hsdg.ctx_employee_id() IS NOT NULL
       AND (pe.engagement_partner_id = hsdg.ctx_employee_id()
            OR pe.engagement_manager_id = hsdg.ctx_employee_id()
            OR pen.client_partner_id = hsdg.ctx_employee_id()
            OR pen.client_manager_id = hsdg.ctx_employee_id()
            OR EXISTS (SELECT 1 FROM hsdg.engagement_team pt
                        WHERE pt.engagement_id = pe.id
                          AND pt.employee_id = hsdg.ctx_employee_id())))`;
}

/** Who may switch Home's filing counts to the whole firm. */
export const FIRM_SCOPE_ROLES: readonly string[] = ['managing_partner', 'admin'];

/** The roles the caller is acting in: the switched-to role when set, else every role held. */
export function actingRoles(p: {
  effectiveRole?: string | null;
  roles: readonly string[];
}): string[] {
  return p.effectiveRole ? [p.effectiveRole] : [...p.roles];
}

export function mayScopeFirm(p: {
  effectiveRole?: string | null;
  roles: readonly string[];
}): boolean {
  return actingRoles(p).some((r) => FIRM_SCOPE_ROLES.includes(r));
}
