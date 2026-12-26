-- ─────────────────────────────────────────────────────────────────────────
-- People who see every client (change list 21)
--
-- WHY: strict access gives a client one partner and one manager, and nobody
-- else below the Managing Partner sees it. At the firm the Managing Partner
-- has handed every client to two managers at once: either may work any client
-- or give it to someone else.
--
-- all_client_people — a row = that login sees every client. The Managing
-- Partner or an administrator adds and removes it (user.manage + RLS), so HR,
-- who may onboard people, cannot give it. It counts only while the person acts
-- as a Partner or Manager (hsdg.given_all_clients).
--
-- They stand on every client where its own manager stands: the client and its
-- master data, every engagement on it, as a lead. They are not added to teams
-- or engagement_access, so "my" lists stay the work that is theirs.
-- ─────────────────────────────────────────────────────────────────────────

-- Up Migration

CREATE TABLE hsdg.all_client_people (
  user_id           uuid PRIMARY KEY REFERENCES hsdg.users (id) ON DELETE CASCADE,
  given_by_user_id  uuid REFERENCES hsdg.users (id) ON DELETE SET NULL,
  given_at          timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE hsdg.all_client_people ENABLE ROW LEVEL SECURITY;
ALTER TABLE hsdg.all_client_people FORCE  ROW LEVEL SECURITY;
CREATE POLICY all_client_people_read ON hsdg.all_client_people FOR SELECT TO hsdg_app
  USING (hsdg.ctx_role() IS NOT NULL);
CREATE POLICY all_client_people_give ON hsdg.all_client_people FOR INSERT TO hsdg_app
  WITH CHECK (hsdg.ctx_is_business_firmwide());
CREATE POLICY all_client_people_take ON hsdg.all_client_people FOR DELETE TO hsdg_app
  USING (hsdg.ctx_is_business_firmwide());
CREATE POLICY all_client_people_owner ON hsdg.all_client_people FOR SELECT TO hsdg_migrator
  USING (true);
CREATE POLICY all_client_people_client_merge ON hsdg.all_client_people FOR ALL TO hsdg_migrator
  USING (hsdg.merging_clients()) WITH CHECK (hsdg.merging_clients());
CREATE POLICY erase_person ON hsdg.all_client_people FOR ALL TO hsdg_migrator
  USING (current_setting('hsdg.erasing_person', true) = 'on')
  WITH CHECK (current_setting('hsdg.erasing_person', true) = 'on');
GRANT SELECT, INSERT, DELETE ON hsdg.all_client_people TO hsdg_app;

-- Looked up once per request (DatabaseService sets hsdg.all_clients from it, as
-- it does hsdg.subtree): the checks below run for every row of a list.
CREATE FUNCTION hsdg.given_all_clients(p_user text, p_role text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = hsdg, pg_temp AS $$
  SELECT p_role IN ('partner', 'manager') AND p_user <> ''
     AND EXISTS (SELECT 1 FROM hsdg.all_client_people p WHERE p.user_id::text = p_user)
$$;
REVOKE ALL ON FUNCTION hsdg.given_all_clients(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION hsdg.given_all_clients(text, text) TO hsdg_app;

CREATE FUNCTION hsdg.ctx_sees_all_clients() RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT COALESCE(current_setting('hsdg.all_clients', true), '') = 'on'
$$;

-- ── The checks every screen is built on ──────────────────────────────────
CREATE OR REPLACE FUNCTION hsdg.is_engagement_member(eng_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'hsdg', 'pg_temp'
AS $function$
  SELECT hsdg.ctx_is_business_firmwide()
     OR hsdg.ctx_sees_all_clients()
     OR (hsdg.ctx_employee_id() IS NOT NULL AND EXISTS (
          SELECT 1 FROM hsdg.engagement_access a
          WHERE a.engagement_id = eng_id
            AND a.employee_id = hsdg.ctx_employee_id()
            AND (a.source <> 'creator' OR a.xact_id = pg_current_xact_id_if_assigned())
        ))
     OR hsdg.ctx_office_member_of(eng_id)
     OR (hsdg.ctx_role() IN ('partner', 'manager')
         AND NOT hsdg.firm_check('assigned_clients_only')
         AND EXISTS (
          SELECT 1 FROM hsdg.engagement_access a
          WHERE a.engagement_id = eng_id
            AND a.source <> 'creator'
            AND hsdg.ctx_in_subtree(a.employee_id)
        ))
$function$;

CREATE OR REPLACE FUNCTION hsdg.is_engagement_lead(eng_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'hsdg', 'pg_temp'
AS $function$
  SELECT hsdg.ctx_is_business_firmwide()
     OR hsdg.ctx_sees_all_clients()
     OR (hsdg.ctx_employee_id() IS NOT NULL AND EXISTS (
          SELECT 1 FROM hsdg.engagement_access a
          WHERE a.engagement_id = eng_id
            AND a.employee_id = hsdg.ctx_employee_id()
            AND (a.source IN ('partner', 'manager', 'client_partner', 'client_manager')
                 OR (a.source = 'creator' AND a.xact_id = pg_current_xact_id_if_assigned()))
        ))
$function$;

CREATE OR REPLACE FUNCTION hsdg.ctx_client_lead_on(eng_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'hsdg', 'pg_temp'
AS $function$
  SELECT hsdg.ctx_sees_all_clients() OR hsdg.ctx_employee_id() IS NOT NULL AND EXISTS (
    SELECT 1 FROM hsdg.engagement_access a
     WHERE a.engagement_id = eng_id
       AND a.employee_id = hsdg.ctx_employee_id()
       AND a.source IN ('client_partner', 'client_manager'))
$function$;

CREATE OR REPLACE FUNCTION hsdg.ctx_on_entity_team(p_entity_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'hsdg', 'pg_temp'
AS $function$
  SELECT hsdg.ctx_sees_all_clients() OR hsdg.ctx_employee_id() IS NOT NULL AND EXISTS (
    SELECT 1
      FROM hsdg.engagements g
      JOIN hsdg.engagement_access a ON a.engagement_id = g.id
     WHERE g.entity_id = p_entity_id
       AND a.employee_id = hsdg.ctx_employee_id()
       AND a.source <> 'creator'
  )
$function$;

CREATE OR REPLACE FUNCTION hsdg.ctx_may_edit_entity(ent_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'hsdg', 'pg_temp'
AS $function$
  SELECT NOT hsdg.firm_check('assigned_clients_only')
      OR hsdg.ctx_is_business_firmwide()
      OR hsdg.ctx_sees_all_clients()
      OR (hsdg.ctx_employee_id() IS NOT NULL AND EXISTS (
           SELECT 1 FROM hsdg.entities en
            WHERE en.id = ent_id
              AND (en.client_partner_id = hsdg.ctx_employee_id()
                   OR en.client_manager_id = hsdg.ctx_employee_id())))
$function$;

CREATE OR REPLACE FUNCTION hsdg.shares_engagement_with(emp_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'hsdg', 'pg_temp'
AS $function$
  WITH theirs AS (
    SELECT e.id FROM hsdg.engagements e
     WHERE e.id IN (SELECT x.id FROM hsdg.engagements x WHERE x.engagement_partner_id = emp_id
                    UNION
                    SELECT x.id FROM hsdg.engagements x WHERE x.engagement_manager_id = emp_id
                    UNION
                    SELECT t.engagement_id FROM hsdg.engagement_team t WHERE t.employee_id = emp_id)
  )
  SELECT hsdg.ctx_employee_id() IS NOT NULL AND (
    -- is_engagement_member, a branch at a time.
    ((hsdg.ctx_is_business_firmwide() OR hsdg.ctx_sees_all_clients()) AND EXISTS (SELECT 1 FROM theirs))
    OR EXISTS (
      SELECT 1 FROM theirs x
        JOIN hsdg.engagement_access a ON a.engagement_id = x.id
       WHERE a.employee_id = hsdg.ctx_employee_id()
         AND (a.source <> 'creator' OR a.xact_id = pg_current_xact_id_if_assigned()))
    OR (hsdg.ctx_works_office_engagements() AND EXISTS (
      SELECT 1 FROM theirs x
        JOIN hsdg.engagement_offices o ON o.engagement_id = x.id
       WHERE o.office_id = hsdg.ctx_office_id()))
  )
$function$;

-- ── Policies ─────────────────────────────────────────────────────────────
CREATE POLICY entities_select_all_clients ON hsdg.entities FOR SELECT TO hsdg_app
  USING ((SELECT hsdg.ctx_sees_all_clients()));
CREATE POLICY entities_update_all_clients ON hsdg.entities FOR UPDATE TO hsdg_app
  USING ((SELECT hsdg.ctx_sees_all_clients()))
  WITH CHECK ((SELECT hsdg.ctx_sees_all_clients()));

-- A client's master, whichever office the client belongs to.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['entity_addresses', 'entity_branches', 'entity_business_activities',
                           'entity_contacts', 'entity_financial_profiles', 'entity_listings',
                           'entity_registrations', 'entity_regulatory_attributes',
                           'entity_relationships'] LOOP
    EXECUTE format('CREATE POLICY %I ON hsdg.%I FOR ALL TO hsdg_app
                      USING ((SELECT hsdg.ctx_sees_all_clients()))
                      WITH CHECK ((SELECT hsdg.ctx_sees_all_clients()))', t || '_all_clients', t);
  END LOOP;
END;
$$;

-- Opening an engagement under strict access.
ALTER POLICY engagements_insert_strict ON hsdg.engagements
  WITH CHECK (
    NOT hsdg.firm_check('assigned_clients_only')
    OR hsdg.ctx_is_business_firmwide()
    OR hsdg.ctx_sees_all_clients()
    OR EXISTS (SELECT 1 FROM hsdg.entities en
                WHERE en.id = entity_id
                  AND hsdg.ctx_employee_id() IS NOT NULL
                  AND (en.client_partner_id = hsdg.ctx_employee_id()
                       OR en.client_manager_id = hsdg.ctx_employee_id())));

-- Down Migration

ALTER POLICY engagements_insert_strict ON hsdg.engagements
  WITH CHECK (
    NOT hsdg.firm_check('assigned_clients_only')
    OR hsdg.ctx_is_business_firmwide()
    OR EXISTS (SELECT 1 FROM hsdg.entities en
                WHERE en.id = entity_id
                  AND hsdg.ctx_employee_id() IS NOT NULL
                  AND (en.client_partner_id = hsdg.ctx_employee_id()
                       OR en.client_manager_id = hsdg.ctx_employee_id())));

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['entity_addresses', 'entity_branches', 'entity_business_activities',
                           'entity_contacts', 'entity_financial_profiles', 'entity_listings',
                           'entity_registrations', 'entity_regulatory_attributes',
                           'entity_relationships'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON hsdg.%I', t || '_all_clients', t);
  END LOOP;
END;
$$;
DROP POLICY IF EXISTS entities_update_all_clients ON hsdg.entities;
DROP POLICY IF EXISTS entities_select_all_clients ON hsdg.entities;

CREATE OR REPLACE FUNCTION hsdg.is_engagement_member(eng_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'hsdg', 'pg_temp'
AS $function$
  SELECT hsdg.ctx_is_business_firmwide()
     OR (hsdg.ctx_employee_id() IS NOT NULL AND EXISTS (
          SELECT 1 FROM hsdg.engagement_access a
          WHERE a.engagement_id = eng_id
            AND a.employee_id = hsdg.ctx_employee_id()
            AND (a.source <> 'creator' OR a.xact_id = pg_current_xact_id_if_assigned())
        ))
     OR hsdg.ctx_office_member_of(eng_id)
     OR (hsdg.ctx_role() IN ('partner', 'manager')
         AND NOT hsdg.firm_check('assigned_clients_only')
         AND EXISTS (
          SELECT 1 FROM hsdg.engagement_access a
          WHERE a.engagement_id = eng_id
            AND a.source <> 'creator'
            AND hsdg.ctx_in_subtree(a.employee_id)
        ))
$function$;

CREATE OR REPLACE FUNCTION hsdg.is_engagement_lead(eng_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'hsdg', 'pg_temp'
AS $function$
  SELECT hsdg.ctx_is_business_firmwide()
     OR (hsdg.ctx_employee_id() IS NOT NULL AND EXISTS (
          SELECT 1 FROM hsdg.engagement_access a
          WHERE a.engagement_id = eng_id
            AND a.employee_id = hsdg.ctx_employee_id()
            AND (a.source IN ('partner', 'manager', 'client_partner', 'client_manager')
                 OR (a.source = 'creator' AND a.xact_id = pg_current_xact_id_if_assigned()))
        ))
$function$;

CREATE OR REPLACE FUNCTION hsdg.ctx_client_lead_on(eng_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'hsdg', 'pg_temp'
AS $function$
  SELECT hsdg.ctx_employee_id() IS NOT NULL AND EXISTS (
    SELECT 1 FROM hsdg.engagement_access a
     WHERE a.engagement_id = eng_id
       AND a.employee_id = hsdg.ctx_employee_id()
       AND a.source IN ('client_partner', 'client_manager'))
$function$;

CREATE OR REPLACE FUNCTION hsdg.ctx_on_entity_team(p_entity_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'hsdg', 'pg_temp'
AS $function$
  SELECT hsdg.ctx_employee_id() IS NOT NULL AND EXISTS (
    SELECT 1
      FROM hsdg.engagements g
      JOIN hsdg.engagement_access a ON a.engagement_id = g.id
     WHERE g.entity_id = p_entity_id
       AND a.employee_id = hsdg.ctx_employee_id()
       AND a.source <> 'creator'
  )
$function$;

CREATE OR REPLACE FUNCTION hsdg.ctx_may_edit_entity(ent_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'hsdg', 'pg_temp'
AS $function$
  SELECT NOT hsdg.firm_check('assigned_clients_only')
      OR hsdg.ctx_is_business_firmwide()
      OR (hsdg.ctx_employee_id() IS NOT NULL AND EXISTS (
           SELECT 1 FROM hsdg.entities en
            WHERE en.id = ent_id
              AND (en.client_partner_id = hsdg.ctx_employee_id()
                   OR en.client_manager_id = hsdg.ctx_employee_id())))
$function$;

CREATE OR REPLACE FUNCTION hsdg.shares_engagement_with(emp_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'hsdg', 'pg_temp'
AS $function$
  WITH theirs AS (
    SELECT e.id FROM hsdg.engagements e
     WHERE e.id IN (SELECT x.id FROM hsdg.engagements x WHERE x.engagement_partner_id = emp_id
                    UNION
                    SELECT x.id FROM hsdg.engagements x WHERE x.engagement_manager_id = emp_id
                    UNION
                    SELECT t.engagement_id FROM hsdg.engagement_team t WHERE t.employee_id = emp_id)
  )
  SELECT hsdg.ctx_employee_id() IS NOT NULL AND (
    -- is_engagement_member, a branch at a time.
    (hsdg.ctx_is_business_firmwide() AND EXISTS (SELECT 1 FROM theirs))
    OR EXISTS (
      SELECT 1 FROM theirs x
        JOIN hsdg.engagement_access a ON a.engagement_id = x.id
       WHERE a.employee_id = hsdg.ctx_employee_id()
         AND (a.source <> 'creator' OR a.xact_id = pg_current_xact_id_if_assigned()))
    OR (hsdg.ctx_works_office_engagements() AND EXISTS (
      SELECT 1 FROM theirs x
        JOIN hsdg.engagement_offices o ON o.engagement_id = x.id
       WHERE o.office_id = hsdg.ctx_office_id()))
  )
$function$;

DROP FUNCTION IF EXISTS hsdg.ctx_sees_all_clients();
DROP FUNCTION IF EXISTS hsdg.given_all_clients(text, text);
DROP TABLE IF EXISTS hsdg.all_client_people;
