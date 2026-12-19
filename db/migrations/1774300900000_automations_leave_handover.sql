-- Up Migration
-- AU-08 — leave handover: the open tasks and filings a person does or reviews
-- that fall due while they are on approved leave, for their manager to move.
-- Owner-read through the people_read and day_summary flags (their migrator
-- policies already exist), set and cleared inside each function.

-- The items due during one approved leave. The system, people ops / MP /
-- admin, the leave's approver or decider, and anyone above the person in the
-- reporting line may read them.
CREATE FUNCTION hsdg.leave_handover_items(p_leave uuid)
RETURNS TABLE (task_id uuid, kind text, title text, client text, due_on date,
               engagement_id uuid, instance_id uuid, role text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = hsdg, pg_temp AS $$
#variable_conflict use_column
DECLARE
  v_emp uuid; v_from date; v_to date; v_ok boolean;
BEGIN
  PERFORM set_config('hsdg.people_read', 'on', true);
  PERFORM set_config('hsdg.day_summary', 'on', true);
  SELECT lr.employee_id, lr.from_day, lr.to_day,
         (hsdg.ctx_role() = 'system' OR hsdg.ctx_reads_people()
          OR lr.approver_employee_id = hsdg.ctx_employee_id()
          OR lr.decided_by_employee_id = hsdg.ctx_employee_id()
          OR (lr.employee_id <> hsdg.ctx_employee_id() AND hsdg.ctx_in_subtree(lr.employee_id)))
    INTO v_emp, v_from, v_to, v_ok
    FROM hsdg.leave_requests lr
   WHERE lr.id = p_leave AND lr.status = 'approved';
  IF v_emp IS NULL OR NOT v_ok THEN
    PERFORM set_config('hsdg.people_read', '', true);
    PERFORM set_config('hsdg.day_summary', '', true);
    RETURN;
  END IF;
  RETURN QUERY
    SELECT t.id,
           CASE WHEN t.source_compliance_instance_id IS NOT NULL THEN 'filing' ELSE 'task' END,
           t.title, ent.legal_name,
           COALESCE(t.due_date, COALESCE(ci.statutory_deadline_override, ci.statutory_deadline)::date),
           t.engagement_id, t.source_compliance_instance_id,
           CASE WHEN t.assigned_to_employee_id = v_emp THEN 'doer' ELSE 'reviewer' END
      FROM hsdg.tasks t
      JOIN hsdg.engagements g ON g.id = t.engagement_id
      JOIN hsdg.entities ent ON ent.id = g.entity_id
      LEFT JOIN hsdg.compliance_instances ci ON ci.id = t.source_compliance_instance_id
     WHERE (t.assigned_to_employee_id = v_emp OR t.reviewer_employee_id = v_emp)
       AND t.status NOT IN ('done', 'cancelled')
       AND COALESCE(t.due_date, COALESCE(ci.statutory_deadline_override, ci.statutory_deadline)::date) BETWEEN v_from AND v_to
     ORDER BY 5, 4, 3
     LIMIT 200;
  PERFORM set_config('hsdg.people_read', '', true);
  PERFORM set_config('hsdg.day_summary', '', true);
END $$;

-- Approved leaves (a day or more) that have not ended by p_today and start
-- within 30 days, whose work the caller looks after: people below them in
-- the reporting line, or everyone for people ops / MP / admin.
CREATE FUNCTION hsdg.my_leave_handovers(p_today date)
RETURNS TABLE (leave_id uuid, employee_id uuid, employee_name text, leave_type text,
               from_day date, to_day date, days numeric)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = hsdg, pg_temp AS $$
#variable_conflict use_column
DECLARE
  v_me uuid := hsdg.ctx_employee_id();
  v_all boolean := hsdg.ctx_reads_people();
BEGIN
  PERFORM set_config('hsdg.people_read', 'on', true);
  PERFORM set_config('hsdg.day_summary', 'on', true);
  RETURN QUERY
    SELECT lr.id, lr.employee_id, e.full_name, lr.leave_type, lr.from_day, lr.to_day, lr.days
      FROM hsdg.leave_requests lr
      JOIN hsdg.employees e ON e.id = lr.employee_id
     WHERE lr.status = 'approved' AND lr.days >= 1
       AND lr.to_day >= p_today AND lr.from_day <= p_today + 30
       AND lr.employee_id IS DISTINCT FROM v_me
       AND (v_all OR hsdg.ctx_in_subtree(lr.employee_id))
     ORDER BY lr.from_day, e.full_name
     LIMIT 100;
  PERFORM set_config('hsdg.people_read', '', true);
  PERFORM set_config('hsdg.day_summary', '', true);
END $$;

-- System only: approved leaves (a day or more) starting on p_day, with the
-- person's manager (else whoever decided it) and how many items are still
-- theirs during the leave.
CREATE FUNCTION hsdg.leave_handover_starting(p_day date)
RETURNS TABLE (leave_id uuid, employee_name text, manager_id uuid,
               from_day date, to_day date, open_items int)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = hsdg, pg_temp AS $$
#variable_conflict use_column
BEGIN
  IF hsdg.ctx_role() IS DISTINCT FROM 'system' THEN
    RAISE EXCEPTION 'leave_handover_starting is for the scheduler' USING ERRCODE = '42501';
  END IF;
  PERFORM set_config('hsdg.people_read', 'on', true);
  PERFORM set_config('hsdg.day_summary', 'on', true);
  RETURN QUERY
    SELECT lr.id, e.full_name, COALESCE(e.reports_to_id, lr.decided_by_employee_id),
           lr.from_day, lr.to_day,
           (SELECT count(*)::int FROM hsdg.tasks t
              LEFT JOIN hsdg.compliance_instances ci ON ci.id = t.source_compliance_instance_id
             WHERE (t.assigned_to_employee_id = lr.employee_id
                    OR t.reviewer_employee_id = lr.employee_id)
               AND t.status NOT IN ('done', 'cancelled')
               AND COALESCE(t.due_date, COALESCE(ci.statutory_deadline_override, ci.statutory_deadline)::date) BETWEEN lr.from_day AND lr.to_day)
      FROM hsdg.leave_requests lr
      JOIN hsdg.employees e ON e.id = lr.employee_id
     WHERE lr.status = 'approved' AND lr.days >= 1 AND lr.from_day = p_day;
  PERFORM set_config('hsdg.people_read', '', true);
  PERFORM set_config('hsdg.day_summary', '', true);
END $$;

REVOKE ALL ON FUNCTION hsdg.leave_handover_items(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION hsdg.my_leave_handovers(date) FROM PUBLIC;
REVOKE ALL ON FUNCTION hsdg.leave_handover_starting(date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION hsdg.leave_handover_items(uuid) TO hsdg_app;
GRANT EXECUTE ON FUNCTION hsdg.my_leave_handovers(date) TO hsdg_app;
GRANT EXECUTE ON FUNCTION hsdg.leave_handover_starting(date) TO hsdg_app;

-- Down Migration
DROP FUNCTION IF EXISTS hsdg.leave_handover_starting(date);
DROP FUNCTION IF EXISTS hsdg.my_leave_handovers(date);
DROP FUNCTION IF EXISTS hsdg.leave_handover_items(uuid);
