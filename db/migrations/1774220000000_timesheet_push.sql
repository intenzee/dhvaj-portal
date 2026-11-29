-- ─────────────────────────────────────────────────────────────────────────
-- Timesheet reminders by Web Push (ERP Timesheet design, "Reminders and
-- escalation": the 6:30 pm "today not submitted" goes in-app + push).
--
--   · hsdg.push_reminder_targets(ids): the devices of these people, for the
--     scheduler only (system context) — a person never reads another's.
--   · hsdg.push_reminder_forget(endpoint): the scheduler drops a device the
--     push service says is gone (404 / 410).
-- ─────────────────────────────────────────────────────────────────────────

-- Up Migration

CREATE FUNCTION hsdg.push_reminder_targets(p_employee_ids uuid[])
  RETURNS TABLE (employee_id uuid, endpoint text, p256dh text, auth text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = hsdg, pg_temp AS $$
BEGIN
  IF hsdg.ctx_role() IS DISTINCT FROM 'system' OR p_employee_ids IS NULL THEN RETURN; END IF;
  PERFORM set_config('hsdg.push_owner', 'on', true);
  RETURN QUERY SELECT s.employee_id, s.endpoint, s.p256dh, s.auth
                 FROM hsdg.push_subscriptions s WHERE s.employee_id = ANY (p_employee_ids);
  PERFORM set_config('hsdg.push_owner', '', true);
END $$;

CREATE FUNCTION hsdg.push_reminder_forget(p_endpoint text)
  RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = hsdg, pg_temp AS $$
BEGIN
  IF hsdg.ctx_role() IS DISTINCT FROM 'system' THEN RETURN; END IF;
  PERFORM set_config('hsdg.push_owner', 'on', true);
  DELETE FROM hsdg.push_subscriptions WHERE endpoint = p_endpoint;
  PERFORM set_config('hsdg.push_owner', '', true);
END $$;

REVOKE ALL ON FUNCTION hsdg.push_reminder_targets(uuid[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION hsdg.push_reminder_forget(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION hsdg.push_reminder_targets(uuid[]) TO hsdg_app;
GRANT EXECUTE ON FUNCTION hsdg.push_reminder_forget(text) TO hsdg_app;

-- Down Migration

DROP FUNCTION IF EXISTS hsdg.push_reminder_forget(text);
DROP FUNCTION IF EXISTS hsdg.push_reminder_targets(uuid[]);
