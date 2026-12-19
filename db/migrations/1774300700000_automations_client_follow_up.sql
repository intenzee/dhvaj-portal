-- Up Migration
-- AU-06 — client reminders that escalate. A filing still waiting on the
-- client 3 days after the first request gets a "Send WhatsApp reminder"
-- follow-up for the person chasing it; at 5 days, "Call the client" with the
-- contact's number. The steps stop (and close) once the data arrives; each one
-- shows in the filing's chase history and in My Work.
-- Also registers the notification types of AU-06, AU-07 and AU-08.

CREATE TABLE hsdg.client_chase_steps (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  compliance_instance_id uuid NOT NULL REFERENCES hsdg.compliance_instances(id) ON DELETE CASCADE,
  engagement_id          uuid NOT NULL REFERENCES hsdg.engagements(id) ON DELETE CASCADE,
  step                   text NOT NULL CHECK (step IN ('whatsapp', 'call')),
  -- The first open request's date: a new round of requests is a new chase.
  anchor_date            date NOT NULL,
  assignee_employee_id   uuid REFERENCES hsdg.employees(id) ON DELETE SET NULL,
  raised_at              timestamptz NOT NULL DEFAULT now(),
  done_at                timestamptz,
  done_reason            text CHECK (done_reason IN ('data_received', 'reminded', 'called')),
  done_by_employee_id    uuid REFERENCES hsdg.employees(id) ON DELETE SET NULL,
  CONSTRAINT client_chase_steps_once UNIQUE (compliance_instance_id, step, anchor_date)
);
CREATE INDEX client_chase_steps_open_idx
  ON hsdg.client_chase_steps (assignee_employee_id) WHERE done_at IS NULL;

ALTER TABLE hsdg.client_chase_steps ENABLE ROW LEVEL SECURITY;
ALTER TABLE hsdg.client_chase_steps FORCE ROW LEVEL SECURITY;
GRANT SELECT ON hsdg.client_chase_steps TO hsdg_app;

-- Read with the filing: whoever can see the filing sees its follow-ups.
CREATE POLICY client_chase_steps_read ON hsdg.client_chase_steps
  FOR SELECT TO hsdg_app
  USING (EXISTS (SELECT 1 FROM hsdg.compliance_instances ci
                  WHERE ci.id = client_chase_steps.compliance_instance_id));
-- Written only through the functions below (owned by the migrator).
CREATE POLICY client_chase_steps_owner ON hsdg.client_chase_steps
  FOR ALL TO hsdg_migrator
  USING (current_setting('hsdg.day_summary', true) = 'on')
  WITH CHECK (current_setting('hsdg.day_summary', true) = 'on');

CREATE POLICY client_reminders_day_summary ON hsdg.client_reminders
  FOR SELECT TO hsdg_migrator
  USING (current_setting('hsdg.day_summary', true) = 'on');
CREATE POLICY entity_contacts_day_summary ON hsdg.entity_contacts
  FOR SELECT TO hsdg_migrator
  USING (current_setting('hsdg.day_summary', true) = 'on');

-- The scheduler's pass: close what is answered, raise what is due. Returns
-- the steps raised now, with what the message needs.
CREATE FUNCTION hsdg.client_chase_scan(p_day date)
RETURNS TABLE (
  step_id       uuid,
  step          text,
  instance_id   uuid,
  engagement_id uuid,
  assignee_id   uuid,
  client        text,
  form          text,
  period_key    text,
  anchor_date   date,
  waiting_on    text,
  contact_name  text,
  phone         text
)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = hsdg, pg_temp AS $$
#variable_conflict use_column
BEGIN
  IF hsdg.ctx_role() IS DISTINCT FROM 'system' THEN
    RAISE EXCEPTION 'For the scheduler.' USING ERRCODE = '42501';
  END IF;
  PERFORM set_config('hsdg.people_read', 'on', true);
  PERFORM set_config('hsdg.day_summary', 'on', true);

  -- The data arrived: every open step of that chase closes.
  UPDATE hsdg.client_chase_steps s
     SET done_at = now(), done_reason = 'data_received'
   WHERE s.done_at IS NULL
     AND NOT EXISTS (SELECT 1 FROM hsdg.client_dependencies cd
                      WHERE cd.compliance_instance_id = s.compliance_instance_id
                        AND cd.received_date IS NULL
                        AND cd.status IN ('pending', 'partially_received')
                        AND cd.request_date = s.anchor_date);
  -- A reminder went after the WhatsApp step was raised: that step is done.
  UPDATE hsdg.client_chase_steps s
     SET done_at = r.sent_at, done_reason = 'reminded', done_by_employee_id = r.sent_by
    FROM (SELECT DISTINCT ON (st.id) st.id AS sid, cr.sent_at, cr.sent_by_employee_id AS sent_by
            FROM hsdg.client_chase_steps st
            JOIN hsdg.client_reminders cr
              ON cr.compliance_instance_id = st.compliance_instance_id AND cr.sent_at >= st.raised_at
           WHERE st.done_at IS NULL AND st.step = 'whatsapp'
           ORDER BY st.id, cr.sent_at) r
   WHERE s.id = r.sid;

  RETURN QUERY
    WITH open_chase AS (
      SELECT cd.compliance_instance_id AS iid,
             min(cd.request_date) AS anchor,
             string_agg(cd.requested_info, ', ' ORDER BY cd.request_date, cd.requested_info) AS items,
             (array_agg(cd.responsible_employee_id ORDER BY cd.request_date, cd.created_at)
               FILTER (WHERE cd.responsible_employee_id IS NOT NULL))[1] AS responsible
        FROM hsdg.client_dependencies cd
       WHERE cd.compliance_instance_id IS NOT NULL
         AND cd.received_date IS NULL
         AND cd.status IN ('pending', 'partially_received')
       GROUP BY cd.compliance_instance_id
    ),
    due AS (
      SELECT oc.*, ci.engagement_id AS eid, g.entity_id, g.engagement_manager_id,
             COALESCE(ci.form_label, cr.name)::text AS form_name, ci.period_key::text AS pk,
             CASE WHEN p_day - oc.anchor >= 5 THEN 'call'
                  WHEN p_day - oc.anchor >= 3 THEN 'whatsapp' END AS want
        FROM open_chase oc
        JOIN hsdg.compliance_instances ci ON ci.id = oc.iid
        JOIN hsdg.compliance_rules cr ON cr.id = ci.compliance_rule_id
        JOIN hsdg.engagements g ON g.id = ci.engagement_id
       WHERE ci.status = 'open'
         AND ci.workflow_status NOT IN ('filed', 'not_applicable')
         AND NOT EXISTS (SELECT 1 FROM hsdg.filing_records fr
                          WHERE fr.compliance_instance_id = ci.id AND fr.undone_at IS NULL)
    ),
    raised AS (
      INSERT INTO hsdg.client_chase_steps
        (compliance_instance_id, engagement_id, step, anchor_date, assignee_employee_id)
      SELECT d.iid, d.eid, d.want, d.anchor,
             COALESCE(d.responsible,
                      (SELECT k.assigned_to_employee_id FROM hsdg.tasks k
                        WHERE k.source_compliance_instance_id = d.iid AND k.status <> 'cancelled'
                          AND k.assigned_to_employee_id IS NOT NULL
                        ORDER BY k.created_at DESC LIMIT 1),
                      d.engagement_manager_id)
        FROM due d
       WHERE d.want IS NOT NULL
      ON CONFLICT ON CONSTRAINT client_chase_steps_once DO NOTHING
      RETURNING client_chase_steps.id, client_chase_steps.step,
                client_chase_steps.compliance_instance_id, client_chase_steps.assignee_employee_id
    )
    SELECT r.id, r.step, r.compliance_instance_id, d.eid, r.assignee_employee_id,
           ent.legal_name::text, d.form_name, d.pk, d.anchor, d.items,
           c.full_name::text, c.phone::text
      FROM raised r
      JOIN due d ON d.iid = r.compliance_instance_id
      JOIN hsdg.entities ent ON ent.id = d.entity_id
      LEFT JOIN LATERAL (
        SELECT ec.full_name, ec.phone FROM hsdg.entity_contacts ec
         WHERE ec.entity_id = d.entity_id AND NULLIF(trim(ec.phone), '') IS NOT NULL
         ORDER BY ec.is_primary DESC, ec.created_at LIMIT 1) c ON true;

  PERFORM set_config('hsdg.day_summary', '', true);
  PERFORM set_config('hsdg.people_read', '', true);
END;
$$;
REVOKE ALL ON FUNCTION hsdg.client_chase_scan(date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION hsdg.client_chase_scan(date) TO hsdg_app;

-- My Work: the caller's open follow-ups.
CREATE FUNCTION hsdg.my_client_follow_ups()
RETURNS TABLE (
  id            uuid,
  step          text,
  instance_id   uuid,
  engagement_id uuid,
  entity_id     uuid,
  client        text,
  form          text,
  period_key    text,
  anchor_date   date,
  raised_at     timestamptz,
  waiting_on    text,
  contact_name  text,
  phone         text
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = hsdg, pg_temp AS $$
#variable_conflict use_column
DECLARE
  v_me uuid := hsdg.ctx_employee_id();
BEGIN
  IF v_me IS NULL THEN
    RETURN;
  END IF;
  PERFORM set_config('hsdg.day_summary', 'on', true);
  RETURN QUERY
    SELECT s.id, s.step, s.compliance_instance_id, s.engagement_id, g.entity_id,
           ent.legal_name::text, COALESCE(ci.form_label, cr.name)::text, ci.period_key::text,
           s.anchor_date, s.raised_at,
           (SELECT string_agg(cd.requested_info, ', ' ORDER BY cd.request_date, cd.requested_info)
              FROM hsdg.client_dependencies cd
             WHERE cd.compliance_instance_id = s.compliance_instance_id
               AND cd.received_date IS NULL AND cd.status IN ('pending', 'partially_received')),
           c.full_name::text, c.phone::text
      FROM hsdg.client_chase_steps s
      JOIN hsdg.compliance_instances ci ON ci.id = s.compliance_instance_id
      JOIN hsdg.compliance_rules cr ON cr.id = ci.compliance_rule_id
      JOIN hsdg.engagements g ON g.id = s.engagement_id
      JOIN hsdg.entities ent ON ent.id = g.entity_id
      LEFT JOIN LATERAL (
        SELECT ec.full_name, ec.phone FROM hsdg.entity_contacts ec
         WHERE ec.entity_id = g.entity_id AND NULLIF(trim(ec.phone), '') IS NOT NULL
         ORDER BY ec.is_primary DESC, ec.created_at LIMIT 1) c ON true
     WHERE s.assignee_employee_id = v_me AND s.done_at IS NULL
     ORDER BY s.raised_at;
  PERFORM set_config('hsdg.day_summary', '', true);
END;
$$;
REVOKE ALL ON FUNCTION hsdg.my_client_follow_ups() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION hsdg.my_client_follow_ups() TO hsdg_app;

-- "Called" / "Reminded" from My Work: the assignee closes their own step.
CREATE FUNCTION hsdg.client_follow_up_done(p_id uuid) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = hsdg, pg_temp AS $$
DECLARE
  v_me uuid := hsdg.ctx_employee_id();
  v_n int;
BEGIN
  PERFORM set_config('hsdg.day_summary', 'on', true);
  UPDATE hsdg.client_chase_steps
     SET done_at = now(),
         done_reason = CASE step WHEN 'call' THEN 'called' ELSE 'reminded' END,
         done_by_employee_id = v_me
   WHERE id = p_id AND done_at IS NULL AND assignee_employee_id = v_me;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  PERFORM set_config('hsdg.day_summary', '', true);
  RETURN v_n = 1;
END;
$$;
REVOKE ALL ON FUNCTION hsdg.client_follow_up_done(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION hsdg.client_follow_up_done(uuid) TO hsdg_app;

-- ── Notification types (AU-06, AU-07, AU-08) ───────────────────────────────
DO $$
DECLARE
  added text[] := ARRAY['client_follow_up', 'kyc_expiring', 'engagement_letter_expiring',
                        'leave_handover'];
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
 WHERE type IN ('client_follow_up', 'kyc_expiring', 'engagement_letter_expiring', 'leave_handover');
ALTER TABLE hsdg.notifications FORCE ROW LEVEL SECURITY;
DO $$
DECLARE
  types text[] := hsdg.notification_types_now();
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['client_follow_up', 'kyc_expiring', 'engagement_letter_expiring',
                           'leave_handover'] LOOP
    types := array_remove(types, t);
  END LOOP;
  IF coalesce(array_length(types, 1), 0) < 10 THEN
    RAISE EXCEPTION 'could not read the notification type list: %', types;
  END IF;
  ALTER TABLE hsdg.notifications DROP CONSTRAINT notifications_type_check;
  EXECUTE format('ALTER TABLE hsdg.notifications ADD CONSTRAINT notifications_type_check CHECK (type = ANY (%L::text[]))', types);
END;
$$;

DROP FUNCTION IF EXISTS hsdg.client_follow_up_done(uuid);
DROP FUNCTION IF EXISTS hsdg.my_client_follow_ups();
DROP FUNCTION IF EXISTS hsdg.client_chase_scan(date);
DROP POLICY IF EXISTS entity_contacts_day_summary ON hsdg.entity_contacts;
DROP POLICY IF EXISTS client_reminders_day_summary ON hsdg.client_reminders;
DROP TABLE IF EXISTS hsdg.client_chase_steps;
