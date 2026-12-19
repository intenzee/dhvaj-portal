-- ─────────────────────────────────────────────────────────────────────────
-- Automations AU-01, AU-02, AU-03, AU-05, AU-09 (docs/automations-plan.md).
--
--   · Five notification types: filing_unrecorded, filing_late,
--     filing_not_ready, day_summary, week_summary.
--   · hsdg.day_summary(me, day): who did what on a day, for the Managing
--     Partner (everyone) or a partner (the Team work scope: their reportees and
--     the people on the engagements they lead). Work on engagements the
--     recipient leads comes with names (task titles, filings); work elsewhere
--     only as counts.
--   · hsdg.unrecorded_filings(me, day): filings past their statutory date with
--     no filing record, on the engagements the recipient leads.
--   · Both are for the scheduler (system context) or the person themself.
-- ─────────────────────────────────────────────────────────────────────────

-- Up Migration

-- The owner reads what these functions need while hsdg.day_summary is on.
CREATE POLICY filing_records_day_summary ON hsdg.filing_records
  FOR SELECT TO hsdg_migrator USING (current_setting('hsdg.day_summary', true) = 'on');
CREATE POLICY compliance_instances_day_summary ON hsdg.compliance_instances
  FOR SELECT TO hsdg_migrator USING (current_setting('hsdg.day_summary', true) = 'on');
CREATE POLICY compliance_rules_day_summary ON hsdg.compliance_rules
  FOR SELECT TO hsdg_migrator USING (current_setting('hsdg.day_summary', true) = 'on');
CREATE POLICY entities_day_summary ON hsdg.entities
  FOR SELECT TO hsdg_migrator USING (current_setting('hsdg.day_summary', true) = 'on');
CREATE POLICY employees_day_summary ON hsdg.employees
  FOR SELECT TO hsdg_migrator USING (current_setting('hsdg.day_summary', true) = 'on');
CREATE POLICY government_extensions_day_summary ON hsdg.government_extensions
  FOR SELECT TO hsdg_migrator USING (current_setting('hsdg.day_summary', true) = 'on');
CREATE POLICY client_dependencies_day_summary ON hsdg.client_dependencies
  FOR SELECT TO hsdg_migrator USING (current_setting('hsdg.day_summary', true) = 'on');

-- 'all' (Managing Partner) or 'lead' (partner) for an employee, else NULL.
CREATE FUNCTION hsdg.day_summary_kind(p_me uuid) RETURNS text
LANGUAGE sql STABLE SET search_path = hsdg, pg_temp AS $$
  SELECT CASE
           WHEN bool_or(r.slug = 'managing_partner') THEN 'all'
           WHEN bool_or(r.slug = 'partner') THEN 'lead'
         END
    FROM hsdg.employees e
    JOIN hsdg.user_roles ur ON ur.user_id = e.user_id
    JOIN hsdg.roles r ON r.id = ur.role_id
   WHERE e.id = p_me AND e.employment_status <> 'exited'
$$;
REVOKE ALL ON FUNCTION hsdg.day_summary_kind(uuid) FROM PUBLIC;

CREATE FUNCTION hsdg.day_summary(p_me uuid, p_day date)
RETURNS TABLE (
  employee_id      uuid,
  full_name        text,
  reportee         boolean,
  on_leave         boolean,
  minutes          integer,
  timesheet_status text,
  tasks_done       integer,
  tasks_done_other integer,
  done_titles      text[],
  reviews_done     integer,
  sent_for_review  integer,
  filings          jsonb,
  filings_other    integer
)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = hsdg, pg_temp AS $$
DECLARE
  v_kind text;
  v_lead uuid[];
BEGIN
  IF hsdg.ctx_role() IS DISTINCT FROM 'system' AND p_me IS DISTINCT FROM hsdg.ctx_employee_id() THEN
    RAISE EXCEPTION 'The day summary is your own.' USING ERRCODE = '42501';
  END IF;
  PERFORM set_config('hsdg.people_read', 'on', true);
  PERFORM set_config('hsdg.team_work', 'on', true);
  PERFORM set_config('hsdg.day_summary', 'on', true);
  v_kind := hsdg.day_summary_kind(p_me);
  IF v_kind IS NULL THEN
    PERFORM set_config('hsdg.day_summary', '', true);
    PERFORM set_config('hsdg.team_work', '', true);
    PERFORM set_config('hsdg.people_read', '', true);
    RAISE EXCEPTION 'The day summary is for the Managing Partner and partners.' USING ERRCODE = '42501';
  END IF;
  v_lead := hsdg.team_work_lead_ids(v_kind, p_me);

  RETURN QUERY
    WITH ppl AS (SELECT * FROM hsdg.team_work_people_ids(v_kind, p_me, v_lead)),
    done AS (
      SELECT k.assigned_to_employee_id AS emp,
             count(*) FILTER (WHERE k.engagement_id = ANY (v_lead)) AS mine,
             count(*) FILTER (WHERE NOT (k.engagement_id = ANY (v_lead))) AS other,
             (array_agg(k.title::text ORDER BY k.completed_at)
                FILTER (WHERE k.engagement_id = ANY (v_lead)))[1:5] AS titles
        FROM hsdg.tasks k
       WHERE k.status = 'done'
         AND (k.completed_at AT TIME ZONE 'Asia/Kolkata')::date = p_day
         AND k.assigned_to_employee_id IN (SELECT ppl.employee_id FROM ppl)
       GROUP BY 1
    ), ev AS (
      SELECT e.actor_employee_id AS emp,
             count(*) FILTER (WHERE e.from_status = 'in_review'
                                AND e.to_status IN ('done', 'todo', 'in_progress')) AS reviewed,
             count(*) FILTER (WHERE e.to_status = 'in_review') AS sent
        FROM hsdg.task_events e
       WHERE (e.created_at AT TIME ZONE 'Asia/Kolkata')::date = p_day
         AND e.actor_employee_id IN (SELECT ppl.employee_id FROM ppl)
       GROUP BY 1
    ), fl AS (
      SELECT COALESCE(fr.filed_by_employee_id, fr.recorded_by_employee_id) AS emp,
             count(*) FILTER (WHERE NOT (fr.engagement_id = ANY (v_lead))) AS other,
             COALESCE(jsonb_agg(jsonb_build_object(
                        'client', ent.legal_name::text,
                        'form', COALESCE(ci.form_label, cr.name)::text,
                        'periodKey', ci.period_key::text,
                        'filedOn', fr.filed_on::text)
                      ORDER BY fr.created_at)
                      FILTER (WHERE fr.engagement_id = ANY (v_lead)), '[]'::jsonb) AS items
        FROM hsdg.filing_records fr
        JOIN hsdg.compliance_instances ci ON ci.id = fr.compliance_instance_id
        JOIN hsdg.compliance_rules cr ON cr.id = ci.compliance_rule_id
        JOIN hsdg.engagements g ON g.id = fr.engagement_id
        JOIN hsdg.entities ent ON ent.id = g.entity_id
       WHERE fr.undone_at IS NULL
         AND (fr.created_at AT TIME ZONE 'Asia/Kolkata')::date = p_day
         AND COALESCE(fr.filed_by_employee_id, fr.recorded_by_employee_id)
             IN (SELECT ppl.employee_id FROM ppl)
       GROUP BY 1
    ), mins AS (
      SELECT l.employee_id AS emp, sum(l.minutes) AS m
        FROM hsdg.timesheet_lines l
       WHERE l.work_day = p_day AND l.employee_id IN (SELECT ppl.employee_id FROM ppl)
       GROUP BY 1
    )
    SELECT p.employee_id, e.full_name::text, p.reportee,
           EXISTS (SELECT 1 FROM hsdg.leave_requests r
                    WHERE r.employee_id = p.employee_id AND r.status = 'approved'
                      AND p_day BETWEEN r.from_day AND r.to_day),
           COALESCE(mins.m, 0)::int,
           COALESCE((SELECT td.status::text FROM hsdg.timesheet_days td
                      WHERE td.employee_id = p.employee_id AND td.work_day = p_day), 'none'),
           COALESCE(done.mine, 0)::int, COALESCE(done.other, 0)::int,
           COALESCE(done.titles, '{}'),
           COALESCE(ev.reviewed, 0)::int, COALESCE(ev.sent, 0)::int,
           COALESCE(fl.items, '[]'::jsonb), COALESCE(fl.other, 0)::int
      FROM ppl p
      JOIN hsdg.employees e ON e.id = p.employee_id
      LEFT JOIN done ON done.emp = p.employee_id
      LEFT JOIN ev ON ev.emp = p.employee_id
      LEFT JOIN fl ON fl.emp = p.employee_id
      LEFT JOIN mins ON mins.emp = p.employee_id
     WHERE e.employment_status IN ('active', 'on_leave', 'notice_period')
     ORDER BY e.full_name;

  PERFORM set_config('hsdg.day_summary', '', true);
  PERFORM set_config('hsdg.team_work', '', true);
  PERFORM set_config('hsdg.people_read', '', true);
END;
$$;
REVOKE ALL ON FUNCTION hsdg.day_summary(uuid, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION hsdg.day_summary(uuid, date) TO hsdg_app;

-- Open filings past their statutory date with no filing record, on the
-- engagements the person leads (every engagement for the Managing Partner).
CREATE FUNCTION hsdg.unrecorded_filings(p_me uuid, p_day date)
RETURNS TABLE (
  instance_id   uuid,
  engagement_id uuid,
  client        text,
  form          text,
  period_key    text,
  due           date,
  preparer_id   uuid,
  preparer_name text,
  manager_id    uuid,
  partner_id    uuid
)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = hsdg, pg_temp AS $$
DECLARE
  v_kind text;
  v_lead uuid[];
BEGIN
  IF hsdg.ctx_role() IS DISTINCT FROM 'system' AND p_me IS DISTINCT FROM hsdg.ctx_employee_id() THEN
    RAISE EXCEPTION 'This list is your own.' USING ERRCODE = '42501';
  END IF;
  PERFORM set_config('hsdg.people_read', 'on', true);
  PERFORM set_config('hsdg.day_summary', 'on', true);
  v_kind := hsdg.day_summary_kind(p_me);
  IF v_kind IS NULL THEN
    PERFORM set_config('hsdg.day_summary', '', true);
    PERFORM set_config('hsdg.people_read', '', true);
    RAISE EXCEPTION 'This list is for the Managing Partner and partners.' USING ERRCODE = '42501';
  END IF;
  v_lead := hsdg.team_work_lead_ids(v_kind, p_me);
  RETURN QUERY
    SELECT ci.id, ci.engagement_id, ent.legal_name::text, COALESCE(ci.form_label, cr.name)::text,
           ci.period_key::text,
           COALESCE(ci.statutory_deadline_override, ge.revised_due_date, ci.statutory_deadline)::date,
           t.assigned_to_employee_id, pe.full_name::text,
           g.engagement_manager_id, g.engagement_partner_id
      FROM hsdg.compliance_instances ci
      JOIN hsdg.compliance_rules cr ON cr.id = ci.compliance_rule_id
      JOIN hsdg.engagements g ON g.id = ci.engagement_id
      JOIN hsdg.entities ent ON ent.id = g.entity_id
      LEFT JOIN hsdg.government_extensions ge ON ge.id = ci.government_extension_id
      LEFT JOIN LATERAL (
        SELECT k.assigned_to_employee_id FROM hsdg.tasks k
         WHERE k.source_compliance_instance_id = ci.id AND k.status <> 'cancelled'
         ORDER BY k.created_at DESC LIMIT 1) t ON true
      LEFT JOIN hsdg.employees pe ON pe.id = t.assigned_to_employee_id
     WHERE ci.status = 'open'
       AND cr.due_date_category IS DISTINCT FROM 'CLIENT_COMMITTED'
       AND ci.engagement_id = ANY (v_lead)
       AND COALESCE(ci.statutory_deadline_override, ge.revised_due_date, ci.statutory_deadline) < p_day
       AND NOT EXISTS (SELECT 1 FROM hsdg.filing_records fr
                        WHERE fr.compliance_instance_id = ci.id AND fr.undone_at IS NULL)
     ORDER BY 6, 3;
  PERFORM set_config('hsdg.day_summary', '', true);
  PERFORM set_config('hsdg.people_read', '', true);
END;
$$;
REVOKE ALL ON FUNCTION hsdg.unrecorded_filings(uuid, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION hsdg.unrecorded_filings(uuid, date) TO hsdg_app;


-- AU-05: open filings due exactly p_days ahead (7 and 2), not yet ready, with
-- what is known about them. The scheduler decides what is missing.
CREATE FUNCTION hsdg.filings_due_check(p_day date, p_days integer[])
RETURNS TABLE (
  instance_id     uuid,
  engagement_id   uuid,
  client          text,
  form            text,
  period_key      text,
  due             date,
  days_left       integer,
  workflow_status text,
  preparer_id     uuid,
  task_status     text,
  manager_id      uuid,
  partner_id      uuid,
  data_pending    boolean
)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = hsdg, pg_temp AS $$
BEGIN
  IF hsdg.ctx_role() IS DISTINCT FROM 'system' THEN
    RAISE EXCEPTION 'For the scheduler.' USING ERRCODE = '42501';
  END IF;
  PERFORM set_config('hsdg.people_read', 'on', true);
  PERFORM set_config('hsdg.day_summary', 'on', true);
  RETURN QUERY
    WITH due AS (
      SELECT ci.*, cr.name AS rule_name, g.engagement_manager_id, g.engagement_partner_id,
             g.entity_id,
             COALESCE(ci.statutory_deadline_override, ge.revised_due_date, ci.statutory_deadline)::date AS eff
        FROM hsdg.compliance_instances ci
        JOIN hsdg.compliance_rules cr ON cr.id = ci.compliance_rule_id
        JOIN hsdg.engagements g ON g.id = ci.engagement_id
        LEFT JOIN hsdg.government_extensions ge ON ge.id = ci.government_extension_id
       WHERE ci.status = 'open'
         AND ci.workflow_status IN ('not_started', 'awaiting_data', 'in_preparation')
         AND cr.due_date_category IS DISTINCT FROM 'CLIENT_COMMITTED'
    )
    SELECT d.id, d.engagement_id, ent.legal_name::text, COALESCE(d.form_label, d.rule_name)::text,
           d.period_key::text, d.eff, (d.eff - p_day)::int, d.workflow_status::text,
           t.assigned_to_employee_id, t.status::text, d.engagement_manager_id, d.engagement_partner_id,
           (d.workflow_status = 'awaiting_data'
            OR EXISTS (SELECT 1 FROM hsdg.client_dependencies cd
                        WHERE cd.compliance_instance_id = d.id AND cd.received_date IS NULL
                          AND cd.status IN ('pending', 'partially_received')))
      FROM due d
      JOIN hsdg.entities ent ON ent.id = d.entity_id
      LEFT JOIN LATERAL (
        SELECT k.assigned_to_employee_id, k.status FROM hsdg.tasks k
         WHERE k.source_compliance_instance_id = d.id AND k.status <> 'cancelled'
         ORDER BY k.created_at DESC LIMIT 1) t ON true
     WHERE (d.eff - p_day) = ANY (p_days)
       AND NOT EXISTS (SELECT 1 FROM hsdg.filing_records fr
                        WHERE fr.compliance_instance_id = d.id AND fr.undone_at IS NULL)
     ORDER BY d.eff, 3;
  PERFORM set_config('hsdg.day_summary', '', true);
  PERFORM set_config('hsdg.people_read', '', true);
END;
$$;
REVOKE ALL ON FUNCTION hsdg.filings_due_check(date, integer[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION hsdg.filings_due_check(date, integer[]) TO hsdg_app;

-- AU-09: the week p_from … p_to in numbers, for the Managing Partner (the
-- firm) or a partner (their people and the engagements they lead).
CREATE FUNCTION hsdg.week_summary(p_me uuid, p_from date, p_to date) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = hsdg, pg_temp AS $$
DECLARE
  v_kind text;
  v_lead uuid[];
  v_out jsonb;
BEGIN
  IF hsdg.ctx_role() IS DISTINCT FROM 'system' AND p_me IS DISTINCT FROM hsdg.ctx_employee_id() THEN
    RAISE EXCEPTION 'The week summary is your own.' USING ERRCODE = '42501';
  END IF;
  PERFORM set_config('hsdg.people_read', 'on', true);
  PERFORM set_config('hsdg.team_work', 'on', true);
  PERFORM set_config('hsdg.day_summary', 'on', true);
  v_kind := hsdg.day_summary_kind(p_me);
  IF v_kind IS NULL THEN
    PERFORM set_config('hsdg.day_summary', '', true);
    PERFORM set_config('hsdg.team_work', '', true);
    PERFORM set_config('hsdg.people_read', '', true);
    RAISE EXCEPTION 'The week summary is for the Managing Partner and partners.' USING ERRCODE = '42501';
  END IF;
  v_lead := hsdg.team_work_lead_ids(v_kind, p_me);
  WITH ppl AS (SELECT employee_id FROM hsdg.team_work_people_ids(v_kind, p_me, v_lead)),
  fr AS (
    SELECT f.*, COALESCE(ci.statutory_deadline_override, ge.revised_due_date, ci.statutory_deadline) AS eff
      FROM hsdg.filing_records f
      JOIN hsdg.compliance_instances ci ON ci.id = f.compliance_instance_id
      LEFT JOIN hsdg.government_extensions ge ON ge.id = ci.government_extension_id
     WHERE f.undone_at IS NULL AND f.engagement_id = ANY (v_lead)
       AND (f.created_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN p_from AND p_to
  ), nxt AS (
    SELECT ci.workflow_status
      FROM hsdg.compliance_instances ci
      JOIN hsdg.compliance_rules cr ON cr.id = ci.compliance_rule_id
      LEFT JOIN hsdg.government_extensions ge ON ge.id = ci.government_extension_id
     WHERE ci.status = 'open' AND ci.engagement_id = ANY (v_lead)
       AND cr.due_date_category IS DISTINCT FROM 'CLIENT_COMMITTED'
       AND COALESCE(ci.statutory_deadline_override, ge.revised_due_date, ci.statutory_deadline)
           BETWEEN p_to + 1 AND p_to + 7
       AND NOT EXISTS (SELECT 1 FROM hsdg.filing_records x
                        WHERE x.compliance_instance_id = ci.id AND x.undone_at IS NULL)
  ), inv AS (
    SELECT i.total FROM hsdg.invoices i
     WHERE i.engagement_id = ANY (v_lead) AND i.deleted_at IS NULL AND i.voided_at IS NULL
       AND i.issued_at IS NOT NULL
       AND (i.issued_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN p_from AND p_to
  ), col AS (
    SELECT a.amount FROM hsdg.receipt_allocations a
      JOIN hsdg.receipts r ON r.id = a.receipt_id AND r.reversed_at IS NULL
      JOIN hsdg.invoices i ON i.id = a.invoice_id
     WHERE i.engagement_id = ANY (v_lead) AND r.received_on BETWEEN p_from AND p_to
  ), unbilled AS (
    SELECT b.duration_seconds FROM hsdg.billable_time_entry_rows b
     WHERE b.is_billable AND b.engagement_id = ANY (v_lead) AND b.duration_seconds IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM hsdg.time_billings tb
                        WHERE tb.time_entry_id = b.entry_id AND tb.released_at IS NULL)
  )
  SELECT jsonb_build_object(
    'scope', v_kind,
    'people', (SELECT count(*) FROM ppl),
    'minutes', (SELECT COALESCE(sum(l.minutes), 0) FROM hsdg.timesheet_lines l
                 WHERE l.work_day BETWEEN p_from AND p_to
                   AND l.employee_id IN (SELECT employee_id FROM ppl)),
    'expectedMinutes', (SELECT count(*) FROM ppl)
                       * COALESCE((SELECT standard_minutes FROM hsdg.timesheet_settings LIMIT 1), 480)
                       * (SELECT count(*) FROM hsdg.team_work_days(p_from, p_to)),
    'tasksDone', (SELECT count(*) FROM hsdg.tasks k
                   WHERE k.status = 'done' AND k.engagement_id = ANY (v_lead)
                     AND (k.completed_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN p_from AND p_to),
    'filingsRecorded', (SELECT count(*) FROM fr),
    'filedLate', (SELECT count(*) FROM fr WHERE fr.filed_on > fr.eff),
    'recordedLate', (SELECT count(*) FROM fr
                      WHERE (fr.created_at AT TIME ZONE 'Asia/Kolkata')::date - fr.filed_on > 3),
    'dueNextWeek', (SELECT count(*) FROM nxt),
    'notReadyNextWeek', (SELECT count(*) FROM nxt
                          WHERE nxt.workflow_status IN ('not_started', 'awaiting_data')),
    'unrecorded', (SELECT count(*) FROM hsdg.compliance_instances ci
                     JOIN hsdg.compliance_rules cr ON cr.id = ci.compliance_rule_id
                     LEFT JOIN hsdg.government_extensions ge ON ge.id = ci.government_extension_id
                    WHERE ci.status = 'open' AND ci.engagement_id = ANY (v_lead)
                      AND cr.due_date_category IS DISTINCT FROM 'CLIENT_COMMITTED'
                      AND COALESCE(ci.statutory_deadline_override, ge.revised_due_date, ci.statutory_deadline) <= p_to
                      AND NOT EXISTS (SELECT 1 FROM hsdg.filing_records x
                                       WHERE x.compliance_instance_id = ci.id AND x.undone_at IS NULL)),
    'invoicesRaised', (SELECT count(*) FROM inv),
    'invoicedAmount', (SELECT COALESCE(sum(total), 0) FROM inv),
    'collectedAmount', (SELECT COALESCE(sum(amount), 0) FROM col),
    'unbilledMinutes', (SELECT COALESCE(sum(duration_seconds), 0) / 60 FROM unbilled),
    'newNotices', (SELECT count(*) FROM hsdg.notices n
                    WHERE (n.engagement_id = ANY (v_lead) OR (v_kind = 'all'))
                      AND (n.created_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN p_from AND p_to)
  ) INTO v_out;
  PERFORM set_config('hsdg.day_summary', '', true);
  PERFORM set_config('hsdg.team_work', '', true);
  PERFORM set_config('hsdg.people_read', '', true);
  RETURN v_out;
END;
$$;
REVOKE ALL ON FUNCTION hsdg.week_summary(uuid, date, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION hsdg.week_summary(uuid, date, date) TO hsdg_app;

-- Who gets the summaries: the Managing Partner and the partners on staff.
CREATE FUNCTION hsdg.summary_recipients()
RETURNS TABLE (employee_id uuid, kind text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = hsdg, pg_temp AS $$
BEGIN
  IF hsdg.ctx_role() IS DISTINCT FROM 'system' THEN
    RAISE EXCEPTION 'For the scheduler.' USING ERRCODE = '42501';
  END IF;
  PERFORM set_config('hsdg.day_summary', 'on', true);
  RETURN QUERY
    SELECT e.id, hsdg.day_summary_kind(e.id)
      FROM hsdg.employees e
     WHERE e.deleted_at IS NULL AND e.user_id IS NOT NULL
       AND e.employment_status IN ('active', 'notice_period')
       AND hsdg.day_summary_kind(e.id) IS NOT NULL;
  PERFORM set_config('hsdg.day_summary', '', true);
END;
$$;
REVOKE ALL ON FUNCTION hsdg.summary_recipients() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION hsdg.summary_recipients() TO hsdg_app;

-- Is the day a working day for the firm (no Sunday, holiday or off Saturday)?
CREATE FUNCTION hsdg.automations_working_day(p_day date) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = hsdg, pg_temp AS $$
DECLARE
  v boolean;
BEGIN
  PERFORM set_config('hsdg.team_work', 'on', true);
  v := EXISTS (SELECT 1 FROM hsdg.team_work_days(p_day, p_day));
  PERFORM set_config('hsdg.team_work', '', true);
  RETURN v;
END;
$$;
REVOKE ALL ON FUNCTION hsdg.automations_working_day(date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION hsdg.automations_working_day(date) TO hsdg_app;

-- ── Notification types ─────────────────────────────────────────────────────
DO $$
DECLARE
  added text[] := ARRAY['filing_unrecorded', 'filing_late', 'filing_not_ready',
                        'day_summary', 'week_summary'];
  types text[] := hsdg.notification_types_now();
  t text;
BEGIN
  IF coalesce(array_length(types, 1), 0) < 10 THEN
    RAISE EXCEPTION 'could not read the notification type list: %', types;
  END IF;
  FOREACH t IN ARRAY added LOOP
    types := array_remove(types, t);
  END LOOP;
  types := types || added;
  ALTER TABLE hsdg.notifications DROP CONSTRAINT notifications_type_check;
  EXECUTE format('ALTER TABLE hsdg.notifications ADD CONSTRAINT notifications_type_check CHECK (type = ANY (%L::text[]))', types);
END;
$$;

-- Down Migration

ALTER TABLE hsdg.notifications NO FORCE ROW LEVEL SECURITY;
DELETE FROM hsdg.notifications
 WHERE type IN ('filing_unrecorded', 'filing_late', 'filing_not_ready', 'day_summary', 'week_summary');
ALTER TABLE hsdg.notifications FORCE ROW LEVEL SECURITY;
DO $$
DECLARE
  types text[] := hsdg.notification_types_now();
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['filing_unrecorded', 'filing_late', 'filing_not_ready',
                           'day_summary', 'week_summary'] LOOP
    types := array_remove(types, t);
  END LOOP;
  IF coalesce(array_length(types, 1), 0) < 10 THEN
    RAISE EXCEPTION 'could not read the notification type list: %', types;
  END IF;
  ALTER TABLE hsdg.notifications DROP CONSTRAINT notifications_type_check;
  EXECUTE format('ALTER TABLE hsdg.notifications ADD CONSTRAINT notifications_type_check CHECK (type = ANY (%L::text[]))', types);
END;
$$;

DROP FUNCTION IF EXISTS hsdg.automations_working_day(date);
DROP FUNCTION IF EXISTS hsdg.summary_recipients();
DROP FUNCTION IF EXISTS hsdg.week_summary(uuid, date, date);
DROP FUNCTION IF EXISTS hsdg.filings_due_check(date, integer[]);
DROP FUNCTION IF EXISTS hsdg.unrecorded_filings(uuid, date);
DROP FUNCTION IF EXISTS hsdg.day_summary(uuid, date);
DROP FUNCTION IF EXISTS hsdg.day_summary_kind(uuid);
DROP POLICY IF EXISTS client_dependencies_day_summary ON hsdg.client_dependencies;
DROP POLICY IF EXISTS government_extensions_day_summary ON hsdg.government_extensions;
DROP POLICY IF EXISTS employees_day_summary ON hsdg.employees;
DROP POLICY IF EXISTS entities_day_summary ON hsdg.entities;
DROP POLICY IF EXISTS compliance_rules_day_summary ON hsdg.compliance_rules;
DROP POLICY IF EXISTS compliance_instances_day_summary ON hsdg.compliance_instances;
DROP POLICY IF EXISTS filing_records_day_summary ON hsdg.filing_records;
