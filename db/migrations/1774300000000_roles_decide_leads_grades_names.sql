-- ─────────────────────────────────────────────────────────────────────────
-- Change list 1, 2, 3 · Roles decide who leads; grade and name follow the login
--
-- 1. Engagement Manager (and a client's manager) = holds the Manager role.
--    A Partner without the Manager role no longer qualifies, grade no longer
--    counts, and staff with no login cannot be picked. Checked by the EP / EM
--    trigger, so no screen can get round it. Existing managers stay until
--    changed (the trigger looks only at a new or changed manager).
--
-- 3. A stream lead must hold Manager, Partner or Managing Partner
--    (hsdg.can_be_stream_lead), checked when a lead is set or changed.
--    Existing leads stay until changed.
--    The grade follows the highest role held, up AND down, every time roles
--    are saved (hsdg.sync_employee_from_roles); a one-time pass brings every
--    current login into line. Staff with no login keep the grade HR set.
--    hsdg.employee_is_partner (HR's login-link ceiling) goes by roles.
--    The lead pickers (engagement_lead_candidates, client_lead_people) return
--    each person's roles so screens label people by role, not grade.
--
-- 2. A login's display name and its staff record's full name stay the same:
--    renaming either renames the other (triggers, below). A one-time pass
--    copies each login's name onto its staff record.
--
-- Data checks at the end raise a NOTICE listing engagements whose Manager,
-- and stream lines whose lead, no longer qualify (the one-time report; the
-- same queries live in db/reports/leads_that_no_longer_qualify.sql).
-- ─────────────────────────────────────────────────────────────────────────

-- Up Migration

-- ── 1. Who may be an Engagement Manager / a client's manager ─────────────
CREATE OR REPLACE FUNCTION hsdg.can_be_engagement_manager(p_employee uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = hsdg, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM hsdg.employees e
     WHERE e.id = p_employee
       AND hsdg.holds_any_role(e.user_id, ARRAY['manager']))
$$;
COMMENT ON FUNCTION hsdg.can_be_engagement_manager(uuid) IS
  'Change list 1: may be an Engagement Manager or a client''s manager — holds the Manager role (grade does not count).';

CREATE OR REPLACE FUNCTION hsdg.enforce_engagement_grades() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = hsdg, pg_temp AS $$
BEGIN
  IF NEW.engagement_partner_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.engagement_partner_id IS DISTINCT FROM OLD.engagement_partner_id)
     AND NOT hsdg.can_be_engagement_partner(NEW.engagement_partner_id) THEN
    RAISE EXCEPTION 'Engagement Partner must hold the Partner or Managing Partner role.';
  END IF;

  IF NEW.engagement_manager_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.engagement_manager_id IS DISTINCT FROM OLD.engagement_manager_id)
     AND NOT hsdg.can_be_engagement_manager(NEW.engagement_manager_id) THEN
    RAISE EXCEPTION 'Engagement Manager must hold the Manager role.';
  END IF;

  RETURN NEW;
END;
$$;

-- ── 3a. Who may lead a stream ────────────────────────────────────────────
CREATE FUNCTION hsdg.can_be_stream_lead(p_employee uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = hsdg, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM hsdg.employees e
     WHERE e.id = p_employee
       AND hsdg.holds_any_role(e.user_id, ARRAY['manager', 'partner', 'managing_partner']))
$$;
COMMENT ON FUNCTION hsdg.can_be_stream_lead(uuid) IS
  'Change list 3: may lead a stream (engagement service line) — holds Manager, Partner or Managing Partner.';
GRANT EXECUTE ON FUNCTION hsdg.can_be_stream_lead(uuid) TO hsdg_app;

CREATE FUNCTION hsdg.enforce_stream_lead() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = hsdg, pg_temp AS $$
BEGIN
  IF NEW.lead_employee_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.lead_employee_id IS DISTINCT FROM OLD.lead_employee_id)
     AND NOT hsdg.can_be_stream_lead(NEW.lead_employee_id) THEN
    RAISE EXCEPTION 'A stream lead must hold the Manager, Partner or Managing Partner role.'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER engagement_services_stream_lead
  BEFORE INSERT OR UPDATE OF lead_employee_id ON hsdg.engagement_services
  FOR EACH ROW EXECUTE FUNCTION hsdg.enforce_stream_lead();

-- ── 3b. The lead pickers carry roles ─────────────────────────────────────
CREATE FUNCTION hsdg.employee_role_slugs(p_user uuid) RETURNS text[]
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = hsdg, pg_temp AS $$
  SELECT COALESCE(array_agg(r.slug ORDER BY r.slug), ARRAY[]::text[])
    FROM hsdg.user_roles ur JOIN hsdg.roles r ON r.id = ur.role_id
   WHERE p_user IS NOT NULL AND ur.user_id = p_user AND r.slug <> 'system'
$$;
REVOKE ALL ON FUNCTION hsdg.employee_role_slugs(uuid) FROM PUBLIC;

DROP FUNCTION hsdg.engagement_lead_candidates();
CREATE FUNCTION hsdg.engagement_lead_candidates()
 RETURNS TABLE(id uuid, full_name text, grade_slug text, grade_name text, is_partner_grade boolean,
               office_code text, role_slugs text[], can_partner boolean, can_manager boolean,
               can_stream_lead boolean)
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'hsdg', 'pg_temp'
AS $function$
  SELECT e.id, e.full_name, g.slug, g.name, hsdg.can_be_engagement_partner(e.id), o.code,
         hsdg.employee_role_slugs(e.user_id),
         hsdg.can_be_engagement_partner(e.id),
         hsdg.can_be_engagement_manager(e.id),
         hsdg.can_be_stream_lead(e.id)
  FROM hsdg.employees e
  JOIN hsdg.grades g ON g.id = e.grade_id
  JOIN hsdg.offices o ON o.id = e.primary_office_id
  WHERE hsdg.ctx_role() IS NOT NULL
    AND e.employment_status = 'active'
    AND e.deleted_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM hsdg.users u WHERE u.id = e.user_id AND NOT u.is_active)
    AND (hsdg.can_be_engagement_manager(e.id) OR hsdg.can_be_engagement_partner(e.id)
         OR hsdg.can_be_stream_lead(e.id))
  ORDER BY e.full_name
$function$;
GRANT EXECUTE ON FUNCTION hsdg.engagement_lead_candidates() TO hsdg_app;

DROP FUNCTION hsdg.client_lead_people();
CREATE FUNCTION hsdg.client_lead_people()
RETURNS TABLE (id uuid, full_name text, grade_slug text, grade_name text,
               is_partner_grade boolean, office_code text, is_active boolean, main_role text,
               can_partner boolean, can_manager boolean, role_slugs text[])
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = hsdg, pg_temp AS $$
  SELECT e.id, e.full_name, g.slug, g.name,
         hsdg.can_be_engagement_partner(e.id),
         o.code,
         e.employment_status <> 'exited'
           AND e.deleted_at IS NULL
           AND NOT EXISTS (SELECT 1 FROM hsdg.users u WHERE u.id = e.user_id AND NOT u.is_active),
         hsdg.main_role(e.user_id),
         hsdg.can_be_engagement_partner(e.id),
         hsdg.can_be_engagement_manager(e.id),
         hsdg.employee_role_slugs(e.user_id)
    FROM hsdg.employees e
    JOIN hsdg.grades g ON g.id = e.grade_id
    JOIN hsdg.offices o ON o.id = e.primary_office_id
   WHERE hsdg.ctx_role() IS NOT NULL
   ORDER BY e.full_name
$$;
GRANT EXECUTE ON FUNCTION hsdg.client_lead_people() TO hsdg_app;

-- ── 3c. HR's ceiling: a partner is someone holding Partner / MP ───────────
CREATE OR REPLACE FUNCTION hsdg.employee_is_partner(p_employee_id uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = hsdg, pg_temp AS $$
  SELECT hsdg.can_be_engagement_partner(p_employee_id)
      OR EXISTS (SELECT 1 FROM hsdg.engagements e WHERE e.engagement_partner_id = p_employee_id);
$$;

-- ── 3d. Grade follows the highest role, up and down ──────────────────────
CREATE OR REPLACE FUNCTION hsdg.sync_employee_from_roles(p_user uuid)
RETURNS TABLE (employee_id uuid, action text)
LANGUAGE plpgsql
AS $$
#variable_conflict use_column
DECLARE
  u           hsdg.users%ROWTYPE;
  want_grade  hsdg.grades%ROWTYPE;
  emp_id      uuid;
  emp_grade   uuid;
  emp_rank    integer;
  match_id    uuid;
  match_count integer;
BEGIN
  -- Your own record is HR's to leave alone (the login-link guard says so too).
  IF p_user = hsdg.ctx_user_id() AND NOT hsdg.ctx_is_firmwide() THEN
    RETURN;
  END IF;

  SELECT * INTO u FROM hsdg.users WHERE id = p_user;
  IF NOT FOUND OR NOT u.is_active THEN
    RETURN;
  END IF;

  SELECT g.* INTO want_grade
  FROM hsdg.user_roles ur
  JOIN hsdg.roles r ON r.id = ur.role_id
  JOIN hsdg.grades g ON g.slug = CASE r.slug
         WHEN 'managing_partner' THEN 'partner'
         WHEN 'partner' THEN 'partner'
         WHEN 'manager' THEN 'manager'
         WHEN 'senior' THEN 'senior'
         WHEN 'article' THEN 'article'
         WHEN 'accountant' THEN 'staff'
         WHEN 'hr' THEN 'staff'
         WHEN 'admin' THEN 'staff'
       END
  WHERE ur.user_id = p_user
  ORDER BY g.rank DESC
  LIMIT 1;
  IF NOT FOUND THEN
    RETURN; -- no roles yet.
  END IF;

  SELECT e.id, e.grade_id, g.rank INTO emp_id, emp_grade, emp_rank
  FROM hsdg.employees e JOIN hsdg.grades g ON g.id = e.grade_id
  WHERE e.user_id = p_user;

  BEGIN
    IF emp_id IS NULL THEN
      SELECT count(*), min(e.id::text)::uuid INTO match_count, match_id
      FROM hsdg.employees e
      WHERE e.user_id IS NULL
        AND e.employment_status <> 'exited'
        AND lower(btrim(e.full_name)) = lower(btrim(u.display_name))
        AND NOT hsdg.employee_is_partner(e.id);

      IF match_count = 1 THEN
        UPDATE hsdg.employees e SET user_id = p_user WHERE e.id = match_id;
        emp_id := match_id;
        SELECT e.grade_id, g.rank INTO emp_grade, emp_rank
        FROM hsdg.employees e JOIN hsdg.grades g ON g.id = e.grade_id
        WHERE e.id = emp_id;
        action := 'linked';
      ELSE
        INSERT INTO hsdg.employees
          (employee_code, full_name, user_id, grade_id, primary_office_id,
           employment_status, date_of_joining)
        VALUES
          ('U' || upper(substr(replace(p_user::text, '-', ''), 1, 12)),
           u.display_name, p_user, want_grade.id, u.primary_office_id,
           'active', current_date)
        RETURNING id INTO emp_id;
        emp_grade := want_grade.id;
        emp_rank := want_grade.rank;
        action := 'created';
      END IF;
    END IF;

    IF emp_grade IS DISTINCT FROM want_grade.id THEN
      UPDATE hsdg.employees SET grade_id = want_grade.id, version = version + 1
      WHERE id = emp_id;
      action := COALESCE(action || '+', '')
                || CASE WHEN emp_rank < want_grade.rank THEN 'promoted' ELSE 'regraded' END;
    END IF;

    IF want_grade.is_partner_grade AND action IS NOT NULL THEN
      INSERT INTO hsdg.partner_profiles (employee_id) VALUES (emp_id)
      ON CONFLICT (employee_id) DO NOTHING;
    END IF;
  EXCEPTION WHEN insufficient_privilege THEN
    RETURN;
  END;

  IF action IS NOT NULL THEN
    employee_id := emp_id;
    RETURN NEXT;
  END IF;
END $$;

-- ── 2. One name for a login and its staff record ─────────────────────────
-- Each side may be renamed by someone who cannot write the other (HR renames
-- a staff record; an administrator renames a login), so the copy runs as the
-- owner, let through RLS by a transaction-local switch.
CREATE POLICY users_name_sync_read ON hsdg.users FOR SELECT TO hsdg_migrator
  USING (current_setting('hsdg.name_sync', true) = 'on');
CREATE POLICY users_name_sync ON hsdg.users FOR UPDATE TO hsdg_migrator
  USING (current_setting('hsdg.name_sync', true) = 'on')
  WITH CHECK (current_setting('hsdg.name_sync', true) = 'on');
CREATE POLICY employees_name_sync_read ON hsdg.employees FOR SELECT TO hsdg_migrator
  USING (current_setting('hsdg.name_sync', true) = 'on');
CREATE POLICY employees_name_sync ON hsdg.employees FOR UPDATE TO hsdg_migrator
  USING (current_setting('hsdg.name_sync', true) = 'on')
  WITH CHECK (current_setting('hsdg.name_sync', true) = 'on');

CREATE FUNCTION hsdg.copy_user_name_to_employee() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = hsdg, pg_temp AS $$
DECLARE
  was text := current_setting('hsdg.name_sync', true);
BEGIN
  IF NEW.display_name IS DISTINCT FROM OLD.display_name THEN
    PERFORM set_config('hsdg.name_sync', 'on', true);
    UPDATE hsdg.employees
       SET full_name = NEW.display_name, version = version + 1
     WHERE user_id = NEW.id AND full_name IS DISTINCT FROM NEW.display_name;
    PERFORM set_config('hsdg.name_sync', COALESCE(was, ''), true);
  END IF;
  RETURN NULL;
END $$;

CREATE FUNCTION hsdg.copy_employee_name_to_user() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = hsdg, pg_temp AS $$
DECLARE
  was text := current_setting('hsdg.name_sync', true);
BEGIN
  IF NEW.user_id IS NOT NULL AND NEW.full_name IS DISTINCT FROM OLD.full_name THEN
    PERFORM set_config('hsdg.name_sync', 'on', true);
    UPDATE hsdg.users
       SET display_name = NEW.full_name
     WHERE id = NEW.user_id AND display_name IS DISTINCT FROM NEW.full_name;
    PERFORM set_config('hsdg.name_sync', COALESCE(was, ''), true);
  END IF;
  RETURN NULL;
END $$;

CREATE TRIGGER users_name_to_employee
  AFTER UPDATE OF display_name ON hsdg.users
  FOR EACH ROW EXECUTE FUNCTION hsdg.copy_user_name_to_employee();
CREATE TRIGGER employees_name_to_user
  AFTER UPDATE OF full_name ON hsdg.employees
  FOR EACH ROW EXECUTE FUNCTION hsdg.copy_employee_name_to_user();

-- ── One-time: names, then grades ─────────────────────────────────────────
DO $$
DECLARE
  emp_forced  boolean;
  user_forced boolean;
  renamed     integer;
  regraded    integer;
BEGIN
  SELECT relforcerowsecurity INTO emp_forced  FROM pg_class WHERE oid = 'hsdg.employees'::regclass;
  SELECT relforcerowsecurity INTO user_forced FROM pg_class WHERE oid = 'hsdg.users'::regclass;
  ALTER TABLE hsdg.employees NO FORCE ROW LEVEL SECURITY;
  ALTER TABLE hsdg.users     NO FORCE ROW LEVEL SECURITY;
  PERFORM set_config('hsdg.role', 'system', true);

  -- The login's name wins (it is what Administration → Users shows).
  UPDATE hsdg.employees e
     SET full_name = u.display_name, version = e.version + 1
    FROM hsdg.users u
   WHERE e.user_id = u.id
     AND btrim(u.display_name) <> ''
     AND e.full_name IS DISTINCT FROM u.display_name;
  GET DIAGNOSTICS renamed = ROW_COUNT;

  SELECT count(*) INTO regraded
    FROM hsdg.users u, LATERAL hsdg.sync_employee_from_roles(u.id) s
   WHERE u.is_active;

  PERFORM set_config('hsdg.role', '', true);
  IF emp_forced  THEN ALTER TABLE hsdg.employees FORCE ROW LEVEL SECURITY; END IF;
  IF user_forced THEN ALTER TABLE hsdg.users     FORCE ROW LEVEL SECURITY; END IF;
  RAISE NOTICE 'change list 2/3: % staff record name(s) copied from logins; % staff record(s) linked, created or regraded from roles',
    renamed, regraded;
END $$;

-- ── One-time report: leads that no longer qualify ─────────────────────────
DO $$
DECLARE
  r record;
  n integer := 0;
BEGIN
  PERFORM set_config('hsdg.role', 'system', true);
  FOR r IN
    SELECT eng.engagement_code, emp.full_name
      FROM hsdg.engagements eng
      JOIN hsdg.employees emp ON emp.id = eng.engagement_manager_id
     WHERE eng.status NOT IN ('closed', 'cancelled', 'withdrawn', 'declined', 'completed')
       AND NOT hsdg.can_be_engagement_manager(emp.id)
     ORDER BY eng.engagement_code
  LOOP
    n := n + 1;
    RAISE NOTICE 'Manager no longer qualifies: % — %', r.engagement_code, r.full_name;
  END LOOP;
  RAISE NOTICE 'change list 1: % engagement(s) have a Manager without the Manager role', n;
  n := 0;
  FOR r IN
    SELECT eng.engagement_code, s.name AS service, emp.full_name
      FROM hsdg.engagement_services es
      JOIN hsdg.engagements eng ON eng.id = es.engagement_id
      JOIN hsdg.services s ON s.id = es.service_id
      JOIN hsdg.employees emp ON emp.id = es.lead_employee_id
     WHERE es.status <> 'cancelled' AND eng.status NOT IN ('closed', 'cancelled', 'withdrawn', 'declined', 'completed')
       AND NOT hsdg.can_be_stream_lead(emp.id)
     ORDER BY eng.engagement_code, s.name
  LOOP
    n := n + 1;
    RAISE NOTICE 'Stream lead no longer qualifies: % / % — %', r.engagement_code, r.service, r.full_name;
  END LOOP;
  RAISE NOTICE 'change list 3: % stream line(s) have a lead without Manager / Partner / Managing Partner', n;
  PERFORM set_config('hsdg.role', '', true);
END $$;

-- Down Migration

-- Names copied and grades recomputed stay as they are (data, not schema).
DROP TRIGGER IF EXISTS employees_name_to_user ON hsdg.employees;
DROP TRIGGER IF EXISTS users_name_to_employee ON hsdg.users;
DROP FUNCTION IF EXISTS hsdg.copy_employee_name_to_user();
DROP FUNCTION IF EXISTS hsdg.copy_user_name_to_employee();
DROP POLICY IF EXISTS employees_name_sync ON hsdg.employees;
DROP POLICY IF EXISTS employees_name_sync_read ON hsdg.employees;
DROP POLICY IF EXISTS users_name_sync ON hsdg.users;
DROP POLICY IF EXISTS users_name_sync_read ON hsdg.users;

CREATE OR REPLACE FUNCTION hsdg.sync_employee_from_roles(p_user uuid)
RETURNS TABLE (employee_id uuid, action text)
LANGUAGE plpgsql
AS $$
#variable_conflict use_column
DECLARE
  u        hsdg.users%ROWTYPE;
  want_grade  hsdg.grades%ROWTYPE;
  emp_id      uuid;
  emp_rank    integer;
  match_id    uuid;
  match_count integer;
BEGIN
  IF p_user = hsdg.ctx_user_id() AND NOT hsdg.ctx_is_firmwide() THEN
    RETURN;
  END IF;

  SELECT * INTO u FROM hsdg.users WHERE id = p_user;
  IF NOT FOUND OR NOT u.is_active THEN
    RETURN;
  END IF;

  SELECT g.* INTO want_grade
  FROM hsdg.user_roles ur
  JOIN hsdg.roles r ON r.id = ur.role_id
  JOIN hsdg.grades g ON g.slug = CASE r.slug
         WHEN 'managing_partner' THEN 'partner'
         WHEN 'partner' THEN 'partner'
         WHEN 'manager' THEN 'manager'
         WHEN 'senior' THEN 'senior'
         WHEN 'article' THEN 'article'
         WHEN 'accountant' THEN 'staff'
         WHEN 'hr' THEN 'staff'
         WHEN 'admin' THEN 'staff'
       END
  WHERE ur.user_id = p_user
  ORDER BY g.rank DESC
  LIMIT 1;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  SELECT e.id, g.rank INTO emp_id, emp_rank
  FROM hsdg.employees e JOIN hsdg.grades g ON g.id = e.grade_id
  WHERE e.user_id = p_user;

  BEGIN
    IF emp_id IS NULL THEN
      SELECT count(*), min(e.id::text)::uuid INTO match_count, match_id
      FROM hsdg.employees e
      WHERE e.user_id IS NULL
        AND e.employment_status <> 'exited'
        AND lower(btrim(e.full_name)) = lower(btrim(u.display_name))
        AND NOT hsdg.employee_is_partner(e.id);

      IF match_count = 1 THEN
        UPDATE hsdg.employees e SET user_id = p_user WHERE e.id = match_id;
        emp_id := match_id;
        SELECT g.rank INTO emp_rank
        FROM hsdg.employees e JOIN hsdg.grades g ON g.id = e.grade_id
        WHERE e.id = emp_id;
        action := 'linked';
      ELSE
        INSERT INTO hsdg.employees
          (employee_code, full_name, user_id, grade_id, primary_office_id,
           employment_status, date_of_joining)
        VALUES
          ('U' || upper(substr(replace(p_user::text, '-', ''), 1, 12)),
           u.display_name, p_user, want_grade.id, u.primary_office_id,
           'active', current_date)
        RETURNING id INTO emp_id;
        emp_rank := want_grade.rank;
        action := 'created';
      END IF;
    END IF;

    IF emp_rank < want_grade.rank THEN
      UPDATE hsdg.employees SET grade_id = want_grade.id, version = version + 1
      WHERE id = emp_id;
      action := COALESCE(action || '+', '') || 'promoted';
    END IF;

    IF want_grade.is_partner_grade AND action IS NOT NULL THEN
      INSERT INTO hsdg.partner_profiles (employee_id) VALUES (emp_id)
      ON CONFLICT (employee_id) DO NOTHING;
    END IF;
  EXCEPTION WHEN insufficient_privilege THEN
    RETURN;
  END;

  IF action IS NOT NULL THEN
    employee_id := emp_id;
    RETURN NEXT;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION hsdg.employee_is_partner(p_employee_id uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = hsdg, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM hsdg.partner_profiles pp WHERE pp.employee_id = p_employee_id)
      OR EXISTS (SELECT 1 FROM hsdg.engagements e WHERE e.engagement_partner_id = p_employee_id);
$$;

DROP FUNCTION hsdg.client_lead_people();
CREATE FUNCTION hsdg.client_lead_people()
RETURNS TABLE (id uuid, full_name text, grade_slug text, grade_name text,
               is_partner_grade boolean, office_code text, is_active boolean, main_role text,
               can_partner boolean, can_manager boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = hsdg, pg_temp AS $$
  SELECT e.id, e.full_name, g.slug, g.name,
         hsdg.can_be_engagement_partner(e.id),
         o.code,
         e.employment_status <> 'exited'
           AND e.deleted_at IS NULL
           AND NOT EXISTS (SELECT 1 FROM hsdg.users u WHERE u.id = e.user_id AND NOT u.is_active),
         hsdg.main_role(e.user_id),
         hsdg.can_be_engagement_partner(e.id),
         hsdg.can_be_engagement_manager(e.id)
    FROM hsdg.employees e
    JOIN hsdg.grades g ON g.id = e.grade_id
    JOIN hsdg.offices o ON o.id = e.primary_office_id
   WHERE hsdg.ctx_role() IS NOT NULL
   ORDER BY e.full_name
$$;
GRANT EXECUTE ON FUNCTION hsdg.client_lead_people() TO hsdg_app;

DROP FUNCTION hsdg.engagement_lead_candidates();
CREATE FUNCTION hsdg.engagement_lead_candidates()
 RETURNS TABLE(id uuid, full_name text, grade_slug text, grade_name text, is_partner_grade boolean, office_code text)
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'hsdg', 'pg_temp'
AS $function$
  SELECT e.id, e.full_name, g.slug, g.name, hsdg.can_be_engagement_partner(e.id), o.code
  FROM hsdg.employees e
  JOIN hsdg.grades g ON g.id = e.grade_id
  JOIN hsdg.offices o ON o.id = e.primary_office_id
  WHERE hsdg.ctx_role() IS NOT NULL
    AND e.employment_status = 'active'
    AND e.deleted_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM hsdg.users u WHERE u.id = e.user_id AND NOT u.is_active)
    AND (hsdg.can_be_engagement_manager(e.id) OR hsdg.can_be_engagement_partner(e.id))
  ORDER BY g.rank DESC, e.full_name
$function$;
GRANT EXECUTE ON FUNCTION hsdg.engagement_lead_candidates() TO hsdg_app;

DROP FUNCTION IF EXISTS hsdg.employee_role_slugs(uuid);

DROP TRIGGER IF EXISTS engagement_services_stream_lead ON hsdg.engagement_services;
DROP FUNCTION IF EXISTS hsdg.enforce_stream_lead();
DROP FUNCTION IF EXISTS hsdg.can_be_stream_lead(uuid);

CREATE OR REPLACE FUNCTION hsdg.enforce_engagement_grades() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = hsdg, pg_temp AS $$
BEGIN
  IF NEW.engagement_partner_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.engagement_partner_id IS DISTINCT FROM OLD.engagement_partner_id)
     AND NOT hsdg.can_be_engagement_partner(NEW.engagement_partner_id) THEN
    RAISE EXCEPTION 'Engagement Partner must hold the Partner or Managing Partner role.';
  END IF;

  IF NEW.engagement_manager_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.engagement_manager_id IS DISTINCT FROM OLD.engagement_manager_id)
     AND NOT hsdg.can_be_engagement_manager(NEW.engagement_manager_id) THEN
    RAISE EXCEPTION 'Engagement Manager must hold the Manager role or above.';
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION hsdg.can_be_engagement_manager(p_employee uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = hsdg, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM hsdg.employees e JOIN hsdg.grades g ON g.id = e.grade_id
     WHERE e.id = p_employee
       AND (hsdg.holds_any_role(e.user_id, ARRAY['manager', 'partner', 'managing_partner'])
            OR (NOT g.is_partner_grade
                AND g.rank >= (SELECT rank FROM hsdg.grades WHERE slug = 'manager'))
            OR (e.user_id IS NULL AND g.is_partner_grade)))
$$;
