-- ─────────────────────────────────────────────────────────────────────────
-- Phone alerts: chat messages, work given to you, approvals, the day's work
--
--   · hsdg.push_reminder_targets(ids): as before, but never the devices of
--     someone who has left or whose login is off.
--   · hsdg.push_switched_off(ids): the notification types each of these people
--     turned off (notification_preferences), so their phone stays quiet too.
--   · hsdg.work_summary_people(day): who gets the day's "3 due today, 2
--     overdue" — everyone with a device, the first time it is asked for a day,
--     and no one after that (work_summary_runs), so a second run sends nothing.
--   All three are for the scheduler (system context) only.
-- ─────────────────────────────────────────────────────────────────────────

-- Up Migration

CREATE OR REPLACE FUNCTION hsdg.push_reminder_targets(p_employee_ids uuid[])
  RETURNS TABLE (employee_id uuid, endpoint text, p256dh text, auth text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = hsdg, pg_temp AS $$
BEGIN
  IF hsdg.ctx_role() IS DISTINCT FROM 'system' OR p_employee_ids IS NULL THEN RETURN; END IF;
  PERFORM set_config('hsdg.push_owner', 'on', true);
  RETURN QUERY SELECT s.employee_id, s.endpoint, s.p256dh, s.auth
                 FROM hsdg.push_subscriptions s
                 JOIN hsdg.employees e ON e.id = s.employee_id AND e.employment_status <> 'exited'
                 JOIN hsdg.users u ON u.id = e.user_id AND u.is_active
                WHERE s.employee_id = ANY (p_employee_ids);
  PERFORM set_config('hsdg.push_owner', '', true);
END $$;

CREATE FUNCTION hsdg.push_switched_off(p_employee_ids uuid[])
  RETURNS TABLE (employee_id uuid, types text[])
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = hsdg, pg_temp AS $$
BEGIN
  IF hsdg.ctx_role() IS DISTINCT FROM 'system' OR p_employee_ids IS NULL THEN RETURN; END IF;
  RETURN QUERY SELECT e.id, array_agg(p.type)
                 FROM hsdg.employees e
                 JOIN hsdg.notification_preferences p ON p.user_id = e.user_id
                WHERE e.id = ANY (p_employee_ids) AND p.delivery = 'off'
                GROUP BY e.id;
END $$;

CREATE TABLE hsdg.work_summary_runs (
  day    date PRIMARY KEY,
  ran_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON hsdg.work_summary_runs FROM hsdg_app;
ALTER TABLE hsdg.work_summary_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE hsdg.work_summary_runs FORCE ROW LEVEL SECURITY;
-- The owner (the function below) works on rows only while push_owner says so.
CREATE POLICY work_summary_runs_owner ON hsdg.work_summary_runs
  FOR ALL TO hsdg_migrator
  USING (current_setting('hsdg.push_owner', true) = 'on')
  WITH CHECK (current_setting('hsdg.push_owner', true) = 'on');

CREATE FUNCTION hsdg.work_summary_people(p_day date)
  RETURNS TABLE (email text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = hsdg, pg_temp AS $$
BEGIN
  IF hsdg.ctx_role() IS DISTINCT FROM 'system' OR p_day IS NULL THEN RETURN; END IF;
  PERFORM set_config('hsdg.push_owner', 'on', true);
  INSERT INTO hsdg.work_summary_runs (day) VALUES (p_day) ON CONFLICT DO NOTHING;
  IF FOUND THEN
    RETURN QUERY SELECT DISTINCT u.email::text
                   FROM hsdg.push_subscriptions s
                   JOIN hsdg.employees e ON e.id = s.employee_id AND e.employment_status <> 'exited'
                   JOIN hsdg.users u ON u.id = e.user_id AND u.is_active;
  END IF;
  PERFORM set_config('hsdg.push_owner', '', true);
END $$;

REVOKE ALL ON FUNCTION hsdg.push_switched_off(uuid[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION hsdg.work_summary_people(date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION hsdg.push_switched_off(uuid[]) TO hsdg_app;
GRANT EXECUTE ON FUNCTION hsdg.work_summary_people(date) TO hsdg_app;

-- Down Migration

DROP FUNCTION IF EXISTS hsdg.work_summary_people(date);
DROP TABLE IF EXISTS hsdg.work_summary_runs;
DROP FUNCTION IF EXISTS hsdg.push_switched_off(uuid[]);

CREATE OR REPLACE FUNCTION hsdg.push_reminder_targets(p_employee_ids uuid[])
  RETURNS TABLE (employee_id uuid, endpoint text, p256dh text, auth text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = hsdg, pg_temp AS $$
BEGIN
  IF hsdg.ctx_role() IS DISTINCT FROM 'system' OR p_employee_ids IS NULL THEN RETURN; END IF;
  PERFORM set_config('hsdg.push_owner', 'on', true);
  RETURN QUERY SELECT s.employee_id, s.endpoint, s.p256dh, s.auth
                 FROM hsdg.push_subscriptions s WHERE s.employee_id = ANY (p_employee_ids);
  PERFORM set_config('hsdg.push_owner', '', true);
END $$;
