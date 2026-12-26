/** DI token for the shared pg Pool. */
export const PG_POOL = Symbol('PG_POOL');

/**
 * Names of the transaction-local settings that carry the security context into
 * PostgreSQL. RLS policies (added from Phase 1 onward) read these via
 * `current_setting(...)`. They are always set with `SET LOCAL`, so they live
 * only for the duration of a single transaction and can never leak between
 * pooled connections.
 *
 * The `hsdg.` prefix namespaces them as custom GUCs.
 */
export const RLS_SETTINGS = {
  userId: 'hsdg.user_id',
  role: 'hsdg.role',
  officeId: 'hsdg.office_id',
  orgId: 'hsdg.org_id',
  /** Acting user's employee id — drives engagement-assignment access (Phase 5). */
  employeeId: 'hsdg.employee_id',
  /** Every role held, comma-separated — read by hsdg.ctx_has_role(). */
  roles: 'hsdg.roles',
  /** The acting person and everyone under them (reports_to), as a uuid list — hsdg.ctx_subtree(). */
  subtree: 'hsdg.subtree',
  /** 'on' for a Partner or Manager given every client — hsdg.ctx_sees_all_clients(). */
  allClients: 'hsdg.all_clients',
} as const;

/**
 * Transaction-local settings naming the change set a mutating request writes
 * under, read by the audit-file undo trigger (see 1765600000000_audit_file_undo).
 */
export const CHANGE_SET_SETTINGS = {
  id: 'hsdg.change_set',
  label: 'hsdg.change_label',
} as const;
