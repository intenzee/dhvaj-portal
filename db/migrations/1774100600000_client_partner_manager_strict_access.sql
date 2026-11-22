-- ─────────────────────────────────────────────────────────────────────────
-- RBAC-1 · A client's partner and manager, and strict access
--
-- WHY: the firm works client by client. Each client has a partner who owns
-- it; the partner hands some (or all) of their clients to a manager, who runs
-- the engagements and staffs them with articles. With the firm check
-- `assigned_clients_only` on ("strict access"), people below Managing Partner /
-- administrator see only what is theirs:
--
--   client partner / client manager → the client and every engagement on it
--   EP / EM / engagement team       → that engagement and its client (read)
--
-- and nobody sees a client or engagement merely because it is in their office,
-- their reporting tree is on it, or it sits in a client team they associate on
-- (the team's overseeing partner still sees it).
--
-- How: entities gain client_partner_id / client_manager_id. The two are copied
-- into engagement_access (sources client_partner / client_manager) for every
-- engagement on the client, so every check already built on engagement_access
-- (is_engagement_member, is_engagement_lead, …) follows them. Triggers keep
-- the copy in step when a client's leads change or an engagement is opened or
-- moved to another client.
-- ─────────────────────────────────────────────────────────────────────────

-- Up Migration

-- ── Columns ───────────────────────────────────────────────────────────────
ALTER TABLE hsdg.entities
  ADD COLUMN client_partner_id uuid REFERENCES hsdg.employees(id) ON DELETE SET NULL,
  ADD COLUMN client_manager_id uuid REFERENCES hsdg.employees(id) ON DELETE SET NULL;
CREATE INDEX entities_client_partner_idx ON hsdg.entities (client_partner_id) WHERE client_partner_id IS NOT NULL;
CREATE INDEX entities_client_manager_idx ON hsdg.entities (client_manager_id) WHERE client_manager_id IS NOT NULL;

ALTER TABLE hsdg.engagement_access
  DROP CONSTRAINT engagement_access_source_check,
  ADD CONSTRAINT engagement_access_source_check
    CHECK (source IN ('partner', 'manager', 'team', 'creator', 'client_partner', 'client_manager'));

-- ── Keeping engagement_access in step ─────────────────────────────────────
-- The sync reads engagements / entities as their owner, behind a flag.
CREATE POLICY engagements_client_leads_sync ON hsdg.engagements FOR SELECT TO hsdg_migrator
  USING (current_setting('hsdg.client_leads_sync', true) = 'on');
CREATE POLICY entities_client_leads_sync ON hsdg.entities FOR SELECT TO hsdg_migrator
  USING (current_setting('hsdg.client_leads_sync', true) = 'on');

-- A client's leads changed: re-copy them onto all its engagements.
CREATE FUNCTION hsdg.client_leads_from_entity() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = hsdg, pg_temp AS $$
DECLARE
  was text := current_setting('hsdg.client_leads_sync', true);
BEGIN
  PERFORM set_config('hsdg.client_leads_sync', 'on', true);
  DELETE FROM hsdg.engagement_access a
   USING hsdg.engagements e
   WHERE a.engagement_id = e.id AND e.entity_id = NEW.id
     AND a.source IN ('client_partner', 'client_manager');
  INSERT INTO hsdg.engagement_access (engagement_id, employee_id, source)
  SELECT e.id, x.emp, x.src
    FROM hsdg.engagements e
   CROSS JOIN (VALUES (NEW.client_partner_id, 'client_partner'),
                      (NEW.client_manager_id, 'client_manager')) AS x (emp, src)
   WHERE e.entity_id = NEW.id AND x.emp IS NOT NULL
  ON CONFLICT DO NOTHING;
  PERFORM set_config('hsdg.client_leads_sync', coalesce(was, ''), true);
  RETURN NULL;
END;
$$;

CREATE TRIGGER entities_client_leads
  AFTER UPDATE OF client_partner_id, client_manager_id ON hsdg.entities
  FOR EACH ROW
  WHEN (OLD.client_partner_id IS DISTINCT FROM NEW.client_partner_id
     OR OLD.client_manager_id IS DISTINCT FROM NEW.client_manager_id)
  EXECUTE FUNCTION hsdg.client_leads_from_entity();

-- An engagement was opened or moved to another client: copy that client's leads.
CREATE FUNCTION hsdg.client_leads_from_engagement() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = hsdg, pg_temp AS $$
DECLARE
  was text := current_setting('hsdg.client_leads_sync', true);
BEGIN
  PERFORM set_config('hsdg.client_leads_sync', 'on', true);
  DELETE FROM hsdg.engagement_access
   WHERE engagement_id = NEW.id AND source IN ('client_partner', 'client_manager');
  INSERT INTO hsdg.engagement_access (engagement_id, employee_id, source)
  SELECT NEW.id, x.emp, x.src
    FROM hsdg.entities en
   CROSS JOIN LATERAL (VALUES (en.client_partner_id, 'client_partner'),
                              (en.client_manager_id, 'client_manager')) AS x (emp, src)
   WHERE en.id = NEW.entity_id AND x.emp IS NOT NULL
  ON CONFLICT DO NOTHING;
  PERFORM set_config('hsdg.client_leads_sync', coalesce(was, ''), true);
  RETURN NULL;
END;
$$;

CREATE TRIGGER engagements_client_leads
  AFTER INSERT OR UPDATE OF entity_id ON hsdg.engagements
  FOR EACH ROW EXECUTE FUNCTION hsdg.client_leads_from_engagement();

-- A partner or manager who adds a client is its partner / manager.
CREATE FUNCTION hsdg.entities_default_leads() RETURNS trigger
LANGUAGE plpgsql SET search_path = hsdg, pg_temp AS $$
BEGIN
  IF hsdg.ctx_employee_id() IS NOT NULL AND NOT hsdg.ctx_is_business_firmwide() THEN
    IF NEW.client_partner_id IS NULL AND hsdg.ctx_role() = 'partner' THEN
      NEW.client_partner_id := hsdg.ctx_employee_id();
    ELSIF NEW.client_manager_id IS NULL AND hsdg.ctx_role() = 'manager' THEN
      NEW.client_manager_id := hsdg.ctx_employee_id();
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER entities_default_leads
  BEFORE INSERT ON hsdg.entities
  FOR EACH ROW EXECUTE FUNCTION hsdg.entities_default_leads();

-- ── Backfill: a client's partner is the EP of its latest engagement ───────
ALTER TABLE hsdg.entities          NO FORCE ROW LEVEL SECURITY;
ALTER TABLE hsdg.engagements       NO FORCE ROW LEVEL SECURITY;
ALTER TABLE hsdg.engagement_access NO FORCE ROW LEVEL SECURITY;
ALTER TABLE hsdg.entities DISABLE TRIGGER entities_client_leads;

UPDATE hsdg.entities en
   SET client_partner_id = latest.ep
  FROM (SELECT DISTINCT ON (e.entity_id) e.entity_id, e.engagement_partner_id AS ep
          FROM hsdg.engagements e
         WHERE e.engagement_partner_id IS NOT NULL
         ORDER BY e.entity_id, e.created_at DESC) AS latest
 WHERE latest.entity_id = en.id AND en.client_partner_id IS NULL;

INSERT INTO hsdg.engagement_access (engagement_id, employee_id, source)
SELECT e.id, en.client_partner_id, 'client_partner'
  FROM hsdg.engagements e JOIN hsdg.entities en ON en.id = e.entity_id
 WHERE en.client_partner_id IS NOT NULL
ON CONFLICT DO NOTHING;

ALTER TABLE hsdg.entities ENABLE TRIGGER entities_client_leads;
ALTER TABLE hsdg.entities          FORCE ROW LEVEL SECURITY;
ALTER TABLE hsdg.engagements       FORCE ROW LEVEL SECURITY;
ALTER TABLE hsdg.engagement_access FORCE ROW LEVEL SECURITY;

-- ── Names for lists and pickers ──────────────────────────────────────────
-- {id, fullName} of a client's partner / manager, whoever is reading.
CREATE FUNCTION hsdg.employee_ref(p_employee_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = hsdg, pg_temp AS $$
  SELECT jsonb_build_object('id', e.id, 'fullName', e.full_name)
    FROM hsdg.employees e
   WHERE e.id = p_employee_id AND hsdg.ctx_role() IS NOT NULL
$$;

-- Everyone who could be a client's partner or manager, with their main role.
CREATE FUNCTION hsdg.client_lead_people()
RETURNS TABLE (id uuid, full_name text, grade_slug text, grade_name text,
               is_partner_grade boolean, office_code text, is_active boolean, main_role text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = hsdg, pg_temp AS $$
  SELECT e.id, e.full_name, g.slug, g.name,
         g.is_partner_grade AND hsdg.main_role(e.user_id) IN ('partner', 'managing_partner'),
         o.code,
         e.employment_status <> 'exited'
           AND e.deleted_at IS NULL
           AND NOT EXISTS (SELECT 1 FROM hsdg.users u WHERE u.id = e.user_id AND NOT u.is_active),
         hsdg.main_role(e.user_id)
    FROM hsdg.employees e
    JOIN hsdg.grades g ON g.id = e.grade_id
    JOIN hsdg.offices o ON o.id = e.primary_office_id
   WHERE hsdg.ctx_role() IS NOT NULL
   ORDER BY e.full_name
$$;

-- ── Who is on what ────────────────────────────────────────────────────────
-- The caller is this engagement's client partner or client manager.
CREATE FUNCTION hsdg.ctx_client_lead_on(eng_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = hsdg, pg_temp AS $$
  SELECT hsdg.ctx_employee_id() IS NOT NULL AND EXISTS (
    SELECT 1 FROM hsdg.engagement_access a
     WHERE a.engagement_id = eng_id
       AND a.employee_id = hsdg.ctx_employee_id()
       AND a.source IN ('client_partner', 'client_manager'))
$$;

-- Office-wide client visibility ends under strict access.
CREATE OR REPLACE FUNCTION hsdg.ctx_sees_office_clients() RETURNS boolean
LANGUAGE sql STABLE SET search_path = hsdg, pg_temp AS $$
  SELECT NOT hsdg.firm_check('assigned_clients_only')
     AND (hsdg.ctx_role() IS DISTINCT FROM 'article'
          OR COALESCE((SELECT f.article_client_scope FROM hsdg.firm_settings f LIMIT 1),
                      'office') = 'office')
$$;

-- Members: as before, but the reporting tree no longer reaches under strict access.
-- (Client partner / manager rows are non-creator engagement_access rows, so they count.)
CREATE OR REPLACE FUNCTION hsdg.is_engagement_member(eng_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = hsdg, pg_temp AS $$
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
$$;

-- Leads: the EP, the manager, and now the client's partner and manager.
CREATE OR REPLACE FUNCTION hsdg.is_engagement_lead(eng_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = hsdg, pg_temp AS $$
  SELECT hsdg.ctx_is_business_firmwide()
     OR (hsdg.ctx_employee_id() IS NOT NULL AND EXISTS (
          SELECT 1 FROM hsdg.engagement_access a
          WHERE a.engagement_id = eng_id
            AND a.employee_id = hsdg.ctx_employee_id()
            AND (a.source IN ('partner', 'manager', 'client_partner', 'client_manager')
                 OR (a.source = 'creator' AND a.xact_id = pg_current_xact_id_if_assigned()))
        ))
$$;

-- The reporting tree's engagements: none under strict access.
CREATE OR REPLACE FUNCTION hsdg.tree_engagement_ids() RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = hsdg, pg_temp AS $$
  SELECT DISTINCT a.engagement_id FROM hsdg.engagement_access a
   WHERE hsdg.ctx_role() IN ('partner', 'manager')
     AND NOT hsdg.firm_check('assigned_clients_only')
     AND a.source <> 'creator'
     AND a.employee_id = ANY (hsdg.ctx_subtree())
$$;

-- Office engagements (easy mode): none under strict access.
CREATE OR REPLACE FUNCTION hsdg.ctx_works_office_engagements() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = hsdg, pg_temp AS $$
  SELECT hsdg.ctx_employee_id() IS NOT NULL
     AND hsdg.ctx_office_id() IS NOT NULL
     AND (hsdg.ctx_role() IN ('partner', 'manager', 'senior', 'article')
          OR hsdg.ctx_roles() && ARRAY['partner', 'manager', 'senior', 'article'])
     AND hsdg.ctx_sees_office_clients()
     AND NOT hsdg.firm_check('team_only_access')
     AND NOT hsdg.firm_check('assigned_clients_only')
$$;

-- Client teams: under strict access only the overseeing partner sees the team's clients.
CREATE OR REPLACE FUNCTION hsdg.is_on_client_team(p_team_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = hsdg, pg_temp AS $$
  SELECT p_team_id IS NOT NULL AND hsdg.ctx_employee_id() IS NOT NULL AND EXISTS (
    SELECT 1 FROM hsdg.team_members m
      JOIN hsdg.teams t ON t.id = m.team_id
     WHERE m.team_id = p_team_id
       AND m.employee_id = hsdg.ctx_employee_id()
       AND t.archived_at IS NULL
       AND (m.team_role = 'overseeing_partner' OR NOT hsdg.firm_check('assigned_clients_only')))
$$;

-- ── Policies ──────────────────────────────────────────────────────────────
-- Clients: their partner and manager see them.
DROP POLICY entities_select ON hsdg.entities;
CREATE POLICY entities_select ON hsdg.entities FOR SELECT USING (
  hsdg.ctx_is_business_firmwide()
  OR (hsdg.ctx_employee_id() IS NOT NULL
      AND (client_partner_id = hsdg.ctx_employee_id() OR client_manager_id = hsdg.ctx_employee_id()))
  OR (home_office_id = hsdg.ctx_office_id() AND hsdg.ctx_sees_office_clients())
  OR hsdg.can_access_entity_via_engagement(id)
  OR hsdg.is_on_client_team(team_id));

-- Changing a client: under strict access, only its partner or manager (or firm-wide).
DROP POLICY entities_update ON hsdg.entities;
CREATE POLICY entities_update ON hsdg.entities FOR UPDATE
  USING (
    hsdg.ctx_is_business_firmwide()
    OR (hsdg.ctx_employee_id() IS NOT NULL
        AND (client_partner_id = hsdg.ctx_employee_id() OR client_manager_id = hsdg.ctx_employee_id()))
    OR (home_office_id = hsdg.ctx_office_id() AND NOT hsdg.firm_check('assigned_clients_only')))
  WITH CHECK (
    hsdg.ctx_is_business_firmwide()
    OR (hsdg.ctx_employee_id() IS NOT NULL
        AND (client_partner_id = hsdg.ctx_employee_id() OR client_manager_id = hsdg.ctx_employee_id()))
    OR (home_office_id = hsdg.ctx_office_id() AND NOT hsdg.firm_check('assigned_clients_only')));

-- A client's master (registrations, contacts, addresses, …): under strict
-- access only its partner or manager (or firm-wide) changes it.
CREATE FUNCTION hsdg.ctx_may_edit_entity(ent_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = hsdg, pg_temp AS $$
  SELECT NOT hsdg.firm_check('assigned_clients_only')
      OR hsdg.ctx_is_business_firmwide()
      OR (hsdg.ctx_employee_id() IS NOT NULL AND EXISTS (
           SELECT 1 FROM hsdg.entities en
            WHERE en.id = ent_id
              AND (en.client_partner_id = hsdg.ctx_employee_id()
                   OR en.client_manager_id = hsdg.ctx_employee_id())))
$$;

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['entity_addresses', 'entity_branches', 'entity_business_activities',
                           'entity_contacts', 'entity_financial_profiles', 'entity_listings',
                           'entity_registrations', 'entity_regulatory_attributes'] LOOP
    EXECUTE format('CREATE POLICY %I ON hsdg.%I AS RESTRICTIVE FOR INSERT TO hsdg_app
                      WITH CHECK (hsdg.ctx_may_edit_entity(entity_id))', t || '_strict_insert', t);
    EXECUTE format('CREATE POLICY %I ON hsdg.%I AS RESTRICTIVE FOR UPDATE TO hsdg_app
                      USING (hsdg.ctx_may_edit_entity(entity_id))', t || '_strict_update', t);
    EXECUTE format('CREATE POLICY %I ON hsdg.%I AS RESTRICTIVE FOR DELETE TO hsdg_app
                      USING (hsdg.ctx_may_edit_entity(entity_id))', t || '_strict_delete', t);
  END LOOP;
END;
$$;

-- Engagements: the client's partner and manager see every engagement on it.
CREATE POLICY engagements_select_client_lead ON hsdg.engagements FOR SELECT
  USING (hsdg.ctx_client_lead_on(id));

-- …and, as its leads, change it (staff the team, move work along).
ALTER POLICY engagements_update ON hsdg.engagements
  WITH CHECK (
    hsdg.ctx_is_business_firmwide()
    OR (hsdg.ctx_employee_id() IS NOT NULL
        AND (engagement_partner_id = hsdg.ctx_employee_id()
             OR engagement_manager_id = hsdg.ctx_employee_id()))
    OR hsdg.ctx_client_lead_on(id));

-- Under strict access, only firm-wide people or the client's partner / manager open engagements.
CREATE POLICY engagements_insert_strict ON hsdg.engagements AS RESTRICTIVE FOR INSERT TO hsdg_app
  WITH CHECK (
    NOT hsdg.firm_check('assigned_clients_only')
    OR hsdg.ctx_is_business_firmwide()
    OR EXISTS (SELECT 1 FROM hsdg.entities en
                WHERE en.id = entity_id
                  AND hsdg.ctx_employee_id() IS NOT NULL
                  AND (en.client_partner_id = hsdg.ctx_employee_id()
                       OR en.client_manager_id = hsdg.ctx_employee_id())));

-- ── Managers manage their clients ─────────────────────────────────────────
ALTER TABLE hsdg.roles            NO FORCE ROW LEVEL SECURITY;
ALTER TABLE hsdg.permissions      NO FORCE ROW LEVEL SECURITY;
ALTER TABLE hsdg.role_permissions NO FORCE ROW LEVEL SECURITY;
INSERT INTO hsdg.role_permissions (role_id, permission_id)
SELECT r.id, p.id
  FROM hsdg.roles r JOIN hsdg.permissions p ON p.slug = 'entity.manage'
 WHERE r.slug = 'manager'
ON CONFLICT DO NOTHING;
ALTER TABLE hsdg.roles            FORCE ROW LEVEL SECURITY;
ALTER TABLE hsdg.permissions      FORCE ROW LEVEL SECURITY;
ALTER TABLE hsdg.role_permissions FORCE ROW LEVEL SECURITY;

-- Down Migration

ALTER TABLE hsdg.roles            NO FORCE ROW LEVEL SECURITY;
ALTER TABLE hsdg.permissions      NO FORCE ROW LEVEL SECURITY;
ALTER TABLE hsdg.role_permissions NO FORCE ROW LEVEL SECURITY;
DELETE FROM hsdg.role_permissions rp
 USING hsdg.roles r, hsdg.permissions p
 WHERE rp.role_id = r.id AND rp.permission_id = p.id
   AND r.slug = 'manager' AND p.slug = 'entity.manage';
ALTER TABLE hsdg.roles            FORCE ROW LEVEL SECURITY;
ALTER TABLE hsdg.permissions      FORCE ROW LEVEL SECURITY;
ALTER TABLE hsdg.role_permissions FORCE ROW LEVEL SECURITY;

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['entity_addresses', 'entity_branches', 'entity_business_activities',
                           'entity_contacts', 'entity_financial_profiles', 'entity_listings',
                           'entity_registrations', 'entity_regulatory_attributes'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON hsdg.%I', t || '_strict_insert', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON hsdg.%I', t || '_strict_update', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON hsdg.%I', t || '_strict_delete', t);
  END LOOP;
END;
$$;
DROP FUNCTION IF EXISTS hsdg.ctx_may_edit_entity(uuid);

DROP POLICY IF EXISTS engagements_insert_strict ON hsdg.engagements;
ALTER POLICY engagements_update ON hsdg.engagements
  WITH CHECK (
    hsdg.ctx_is_business_firmwide()
    OR (hsdg.ctx_employee_id() IS NOT NULL
        AND (engagement_partner_id = hsdg.ctx_employee_id()
             OR engagement_manager_id = hsdg.ctx_employee_id())));
DROP POLICY IF EXISTS engagements_select_client_lead ON hsdg.engagements;

DROP POLICY entities_update ON hsdg.entities;
CREATE POLICY entities_update ON hsdg.entities FOR UPDATE
  USING (hsdg.ctx_is_business_firmwide() OR home_office_id = hsdg.ctx_office_id())
  WITH CHECK (hsdg.ctx_is_business_firmwide() OR home_office_id = hsdg.ctx_office_id());

DROP POLICY entities_select ON hsdg.entities;
CREATE POLICY entities_select ON hsdg.entities FOR SELECT USING (
  hsdg.ctx_is_business_firmwide()
  OR (home_office_id = hsdg.ctx_office_id() AND hsdg.ctx_sees_office_clients())
  OR hsdg.can_access_entity_via_engagement(id)
  OR hsdg.is_on_client_team(team_id));

CREATE OR REPLACE FUNCTION hsdg.is_on_client_team(p_team_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = hsdg, pg_temp AS $$
  SELECT p_team_id IS NOT NULL AND hsdg.ctx_employee_id() IS NOT NULL AND EXISTS (
    SELECT 1 FROM hsdg.team_members m
      JOIN hsdg.teams t ON t.id = m.team_id
     WHERE m.team_id = p_team_id
       AND m.employee_id = hsdg.ctx_employee_id()
       AND t.archived_at IS NULL)
$$;

CREATE OR REPLACE FUNCTION hsdg.tree_engagement_ids() RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = hsdg, pg_temp AS $$
  SELECT DISTINCT a.engagement_id FROM hsdg.engagement_access a
   WHERE hsdg.ctx_role() IN ('partner', 'manager')
     AND a.source <> 'creator'
     AND a.employee_id = ANY (hsdg.ctx_subtree())
$$;

CREATE OR REPLACE FUNCTION hsdg.is_engagement_lead(eng_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = hsdg, pg_temp AS $$
  SELECT hsdg.ctx_is_business_firmwide()
     OR (hsdg.ctx_employee_id() IS NOT NULL AND EXISTS (
          SELECT 1 FROM hsdg.engagement_access a
          WHERE a.engagement_id = eng_id
            AND a.employee_id = hsdg.ctx_employee_id()
            AND (a.source IN ('partner','manager')
                 OR (a.source = 'creator' AND a.xact_id = pg_current_xact_id_if_assigned()))
        ))
$$;

CREATE OR REPLACE FUNCTION hsdg.is_engagement_member(eng_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = hsdg, pg_temp AS $$
  SELECT hsdg.ctx_is_business_firmwide()
     OR (hsdg.ctx_employee_id() IS NOT NULL AND EXISTS (
          SELECT 1 FROM hsdg.engagement_access a
          WHERE a.engagement_id = eng_id
            AND a.employee_id = hsdg.ctx_employee_id()
            AND (a.source <> 'creator' OR a.xact_id = pg_current_xact_id_if_assigned())
        ))
     OR hsdg.ctx_office_member_of(eng_id)
     OR (hsdg.ctx_role() IN ('partner', 'manager') AND EXISTS (
          SELECT 1 FROM hsdg.engagement_access a
          WHERE a.engagement_id = eng_id
            AND a.source <> 'creator'
            AND hsdg.ctx_in_subtree(a.employee_id)
        ))
$$;

CREATE OR REPLACE FUNCTION hsdg.ctx_sees_office_clients() RETURNS boolean
LANGUAGE sql STABLE SET search_path = hsdg, pg_temp AS $$
  SELECT hsdg.ctx_role() IS DISTINCT FROM 'article'
      OR COALESCE((SELECT f.article_client_scope FROM hsdg.firm_settings f LIMIT 1),
                  'office') = 'office'
$$;

CREATE OR REPLACE FUNCTION hsdg.ctx_works_office_engagements() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = hsdg, pg_temp AS $$
  SELECT hsdg.ctx_employee_id() IS NOT NULL
     AND hsdg.ctx_office_id() IS NOT NULL
     AND (hsdg.ctx_role() IN ('partner', 'manager', 'senior', 'article')
          OR hsdg.ctx_roles() && ARRAY['partner', 'manager', 'senior', 'article'])
     AND hsdg.ctx_sees_office_clients()
     AND NOT hsdg.firm_check('team_only_access')
$$;

DROP FUNCTION IF EXISTS hsdg.ctx_client_lead_on(uuid);
DROP FUNCTION IF EXISTS hsdg.client_lead_people();
DROP FUNCTION IF EXISTS hsdg.employee_ref(uuid);

DROP TRIGGER IF EXISTS entities_default_leads ON hsdg.entities;
DROP FUNCTION IF EXISTS hsdg.entities_default_leads();
DROP TRIGGER IF EXISTS engagements_client_leads ON hsdg.engagements;
DROP FUNCTION IF EXISTS hsdg.client_leads_from_engagement();
DROP TRIGGER IF EXISTS entities_client_leads ON hsdg.entities;
DROP FUNCTION IF EXISTS hsdg.client_leads_from_entity();
DROP POLICY IF EXISTS entities_client_leads_sync ON hsdg.entities;
DROP POLICY IF EXISTS engagements_client_leads_sync ON hsdg.engagements;

ALTER TABLE hsdg.engagement_access NO FORCE ROW LEVEL SECURITY;
DELETE FROM hsdg.engagement_access WHERE source IN ('client_partner', 'client_manager');
ALTER TABLE hsdg.engagement_access FORCE ROW LEVEL SECURITY;
ALTER TABLE hsdg.engagement_access
  DROP CONSTRAINT engagement_access_source_check,
  ADD CONSTRAINT engagement_access_source_check
    CHECK (source IN ('partner', 'manager', 'team', 'creator'));

ALTER TABLE hsdg.entities
  DROP COLUMN IF EXISTS client_manager_id,
  DROP COLUMN IF EXISTS client_partner_id;
