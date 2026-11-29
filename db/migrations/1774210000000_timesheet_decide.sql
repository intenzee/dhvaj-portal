-- ─────────────────────────────────────────────────────────────────────────
-- Timesheet: HR reads hours, partners decide them (ERP Timesheet design,
-- "Roles and permissions"): HR / Admin are read-only on hours; a partner
-- overrides an approver and approves reopening a locked period.
--
--   · hsdg.ctx_decides_timesheets(): partners and the Managing Partner (and
--     the scheduler). ctx_reads_timesheets() still says who READS every
--     timesheet (adds HR and the administrator).
--   · The write policies on days, lines and reopen requests, and the budget
--     setter, now ask "decides" where they asked "reads". An approver still
--     reviews their own lines whatever their role (HR approving their own
--     reportee's one-time task is an approver, not an override).
-- ─────────────────────────────────────────────────────────────────────────

-- Up Migration

CREATE FUNCTION hsdg.ctx_decides_timesheets() RETURNS boolean
  LANGUAGE sql STABLE SET search_path = hsdg, pg_temp AS $$
  SELECT hsdg.ctx_role() IN ('system', 'partner', 'managing_partner') OR hsdg.ctx_has_role('partner')
$$;
REVOKE ALL ON FUNCTION hsdg.ctx_decides_timesheets() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION hsdg.ctx_decides_timesheets() TO hsdg_app;

DROP POLICY timesheet_days_insert ON hsdg.timesheet_days;
CREATE POLICY timesheet_days_insert ON hsdg.timesheet_days FOR INSERT TO hsdg_app
  WITH CHECK (employee_id = hsdg.ctx_employee_id() OR hsdg.ctx_is_firmwide()
              OR hsdg.ctx_decides_timesheets());
DROP POLICY timesheet_days_update ON hsdg.timesheet_days;
CREATE POLICY timesheet_days_update ON hsdg.timesheet_days FOR UPDATE TO hsdg_app
  USING (employee_id = hsdg.ctx_employee_id() OR hsdg.ctx_approves_day(id)
         OR hsdg.ctx_decides_timesheets())
  WITH CHECK (employee_id = hsdg.ctx_employee_id() OR hsdg.ctx_approves_day(id)
              OR hsdg.ctx_decides_timesheets());

DROP POLICY timesheet_lines_update ON hsdg.timesheet_lines;
CREATE POLICY timesheet_lines_update ON hsdg.timesheet_lines FOR UPDATE TO hsdg_app
  USING (employee_id = hsdg.ctx_employee_id() OR approver_employee_id = hsdg.ctx_employee_id()
         OR hsdg.ctx_decides_timesheets())
  WITH CHECK (employee_id = hsdg.ctx_employee_id() OR approver_employee_id = hsdg.ctx_employee_id()
              OR hsdg.ctx_decides_timesheets());

DROP POLICY timesheet_reopen_update ON hsdg.timesheet_reopen_requests;
CREATE POLICY timesheet_reopen_update ON hsdg.timesheet_reopen_requests FOR UPDATE TO hsdg_app
  USING (employee_id = hsdg.ctx_employee_id() OR hsdg.ctx_decides_timesheets())
  WITH CHECK ((employee_id = hsdg.ctx_employee_id() AND status IN ('pending', 'cancelled'))
              OR (employee_id <> hsdg.ctx_employee_id() AND hsdg.ctx_decides_timesheets()));

CREATE OR REPLACE FUNCTION hsdg.timesheet_set_budget(p_engagement_id uuid, p_task_id uuid, p_minutes integer,
                                                     p_activity_code text, p_set_activity boolean)
  RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = hsdg, pg_temp AS $$
DECLARE
  eng uuid := p_engagement_id;
BEGIN
  -- Who may, before what: a task the caller cannot see must not read as "not on it".
  IF p_engagement_id IS NOT NULL
     AND NOT (hsdg.is_engagement_lead(p_engagement_id) OR hsdg.ctx_decides_timesheets()) THEN
    RAISE EXCEPTION 'Only the engagement''s partner or manager sets its budgets.'
      USING ERRCODE = '42501';
  END IF;
  IF p_task_id IS NOT NULL THEN
    SELECT t.engagement_id INTO eng FROM hsdg.tasks t WHERE t.id = p_task_id;
    IF eng IS NULL OR (p_engagement_id IS NOT NULL AND eng <> p_engagement_id) THEN
      RAISE EXCEPTION 'That task is not on this engagement.' USING ERRCODE = '22023';
    END IF;
  END IF;
  IF eng IS NULL OR NOT (hsdg.is_engagement_lead(eng) OR hsdg.ctx_decides_timesheets()) THEN
    RAISE EXCEPTION 'Only the engagement''s partner or manager sets its budgets.'
      USING ERRCODE = '42501';
  END IF;
  IF p_task_id IS NULL THEN
    UPDATE hsdg.engagements SET budget_minutes = p_minutes WHERE id = eng;
  ELSE
    UPDATE hsdg.tasks
       SET budget_minutes = p_minutes,
           activity_code = CASE WHEN p_set_activity THEN p_activity_code ELSE activity_code END
     WHERE id = p_task_id;
  END IF;
END $$;

-- Down Migration

CREATE OR REPLACE FUNCTION hsdg.timesheet_set_budget(p_engagement_id uuid, p_task_id uuid, p_minutes integer,
                                                     p_activity_code text, p_set_activity boolean)
  RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = hsdg, pg_temp AS $$
DECLARE
  eng uuid := p_engagement_id;
BEGIN
  IF p_task_id IS NOT NULL THEN
    SELECT t.engagement_id INTO eng FROM hsdg.tasks t WHERE t.id = p_task_id;
    IF eng IS NULL OR (p_engagement_id IS NOT NULL AND eng <> p_engagement_id) THEN
      RAISE EXCEPTION 'That task is not on this engagement.' USING ERRCODE = '22023';
    END IF;
  END IF;
  IF eng IS NULL OR NOT (hsdg.is_engagement_lead(eng) OR hsdg.ctx_reads_timesheets()) THEN
    RAISE EXCEPTION 'Only the engagement''s partner or manager sets its budgets.'
      USING ERRCODE = '42501';
  END IF;
  IF p_task_id IS NULL THEN
    UPDATE hsdg.engagements SET budget_minutes = p_minutes WHERE id = eng;
  ELSE
    UPDATE hsdg.tasks
       SET budget_minutes = p_minutes,
           activity_code = CASE WHEN p_set_activity THEN p_activity_code ELSE activity_code END
     WHERE id = p_task_id;
  END IF;
END $$;

DROP POLICY timesheet_reopen_update ON hsdg.timesheet_reopen_requests;
CREATE POLICY timesheet_reopen_update ON hsdg.timesheet_reopen_requests FOR UPDATE TO hsdg_app
  USING (employee_id = hsdg.ctx_employee_id() OR hsdg.ctx_reads_timesheets())
  WITH CHECK ((employee_id = hsdg.ctx_employee_id() AND status IN ('pending', 'cancelled'))
              OR (employee_id <> hsdg.ctx_employee_id() AND hsdg.ctx_reads_timesheets()));

DROP POLICY timesheet_lines_update ON hsdg.timesheet_lines;
CREATE POLICY timesheet_lines_update ON hsdg.timesheet_lines FOR UPDATE TO hsdg_app
  USING (employee_id = hsdg.ctx_employee_id() OR approver_employee_id = hsdg.ctx_employee_id()
         OR hsdg.ctx_reads_timesheets())
  WITH CHECK (employee_id = hsdg.ctx_employee_id() OR approver_employee_id = hsdg.ctx_employee_id()
              OR hsdg.ctx_reads_timesheets());

DROP POLICY timesheet_days_update ON hsdg.timesheet_days;
CREATE POLICY timesheet_days_update ON hsdg.timesheet_days FOR UPDATE TO hsdg_app
  USING (employee_id = hsdg.ctx_employee_id() OR hsdg.ctx_approves_day(id)
         OR hsdg.ctx_reads_timesheets())
  WITH CHECK (employee_id = hsdg.ctx_employee_id() OR hsdg.ctx_approves_day(id)
              OR hsdg.ctx_reads_timesheets());
DROP POLICY timesheet_days_insert ON hsdg.timesheet_days;
CREATE POLICY timesheet_days_insert ON hsdg.timesheet_days FOR INSERT TO hsdg_app
  WITH CHECK (employee_id = hsdg.ctx_employee_id() OR hsdg.ctx_is_firmwide()
              OR hsdg.ctx_reads_timesheets());

DROP FUNCTION IF EXISTS hsdg.ctx_decides_timesheets();
