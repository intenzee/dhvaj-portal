-- ─────────────────────────────────────────────────────────────────────────
-- RBAC-2 · A person counts for every role they hold
--
-- The partner / manager pickers looked at one thing: the grade, or the one
-- "main" role (hsdg.main_role, the highest held). Someone holding two roles
-- was judged by only one of them — an administrator who is also a Manager was
-- never offered as a client's manager, a Manager-grade person also given the
-- Partner role was never offered as a partner.
--
-- Now whoever HOLDS the role counts, whatever else they hold:
--   can_be_engagement_partner(employee) — holds Partner or Managing Partner;
--     or, with no login at all, is partner-grade.
--   can_be_engagement_manager(employee) — holds Manager, Partner or Managing
--     Partner; or is manager-grade and not partner-grade (a Manager by grade
--     kept their place whatever their role); or, with no login, is
--     partner-grade.
-- Nobody the pickers offered before drops off. One rule serves:
--   * enforce_engagement_grades — the EP / EM trigger,
--   * engagement_lead_candidates — the Engagement Partner / Manager pickers,
--   * team_people — a client team's overseeing partner,
--   * client_lead_people — the client partner / manager pickers (RBAC-1),
--     which gains can_partner / can_manager.
-- ─────────────────────────────────────────────────────────────────────────

-- Up Migration

CREATE FUNCTION hsdg.holds_any_role(p_user uuid, p_slugs text[]) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = hsdg, pg_temp AS $$
  SELECT p_user IS NOT NULL AND EXISTS (
    SELECT 1 FROM hsdg.user_roles ur JOIN hsdg.roles r ON r.id = ur.role_id
     WHERE ur.user_id = p_user AND r.slug = ANY (p_slugs))
$$;
COMMENT ON FUNCTION hsdg.holds_any_role(uuid, text[]) IS
  'RBAC-2: the login holds at least one of these roles (any of them, not only the main one).';

CREATE FUNCTION hsdg.can_be_engagement_partner(p_employee uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = hsdg, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM hsdg.employees e JOIN hsdg.grades g ON g.id = e.grade_id
     WHERE e.id = p_employee
       AND (hsdg.holds_any_role(e.user_id, ARRAY['partner', 'managing_partner'])
            OR (e.user_id IS NULL AND g.is_partner_grade)))
$$;
COMMENT ON FUNCTION hsdg.can_be_engagement_partner(uuid) IS
  'RBAC-2: may be an Engagement Partner or a client''s partner — holds Partner / Managing Partner (or, with no login, is partner-grade).';

CREATE FUNCTION hsdg.can_be_engagement_manager(p_employee uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = hsdg, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM hsdg.employees e JOIN hsdg.grades g ON g.id = e.grade_id
     WHERE e.id = p_employee
       AND (hsdg.holds_any_role(e.user_id, ARRAY['manager', 'partner', 'managing_partner'])
            OR (NOT g.is_partner_grade
                AND g.rank >= (SELECT rank FROM hsdg.grades WHERE slug = 'manager'))
            OR (e.user_id IS NULL AND g.is_partner_grade)))
$$;
COMMENT ON FUNCTION hsdg.can_be_engagement_manager(uuid) IS
  'RBAC-2: may be an Engagement Manager or a client''s manager — holds Manager / Partner / Managing Partner, or is manager-grade.';

GRANT EXECUTE ON FUNCTION hsdg.holds_any_role(uuid, text[]) TO hsdg_app;
GRANT EXECUTE ON FUNCTION hsdg.can_be_engagement_partner(uuid) TO hsdg_app;
GRANT EXECUTE ON FUNCTION hsdg.can_be_engagement_manager(uuid) TO hsdg_app;

-- ── The EP / EM trigger ───────────────────────────────────────────────────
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

-- ── The Engagement Partner / Manager pickers ──────────────────────────────
-- is_partner_grade now means "may be the Engagement Partner".
CREATE OR REPLACE FUNCTION hsdg.engagement_lead_candidates()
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

-- ── A client team's overseeing partner ────────────────────────────────────
CREATE OR REPLACE FUNCTION hsdg.team_people()
RETURNS TABLE (
  id uuid,
  full_name text,
  grade_slug text,
  grade_name text,
  is_partner_grade boolean,
  office_code text,
  is_active boolean
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = hsdg, pg_temp AS $$
  SELECT e.id, e.full_name, g.slug, g.name,
         hsdg.can_be_engagement_partner(e.id),
         o.code,
         e.employment_status <> 'exited'
           AND e.deleted_at IS NULL
           AND NOT EXISTS (SELECT 1 FROM hsdg.users u WHERE u.id = e.user_id AND NOT u.is_active)
    FROM hsdg.employees e
    JOIN hsdg.grades g ON g.id = e.grade_id
    JOIN hsdg.offices o ON o.id = e.primary_office_id
   WHERE hsdg.ctx_role() IS NOT NULL
   ORDER BY g.rank DESC, e.full_name
$$;

-- ── The client partner / manager pickers ──────────────────────────────────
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

-- ── A team member's role, changed in place (Team tab) ─────────────────────
-- Leads already update through engagement_team_update; an administrator
-- changing people does it the way they add and remove (1773400000000).
CREATE POLICY engagement_team_update_admin ON hsdg.engagement_team FOR UPDATE
  USING ((SELECT hsdg.ctx_changing_people())) WITH CHECK ((SELECT hsdg.ctx_changing_people()));

-- ── The role catalogue, for the checks above ──────────────────────────────
-- holds_any_role runs as its owner and reads user_roles (owner policy) and
-- roles. roles is readable only inside a request (roles_read), so a seed, a job
-- or a data fix with no request context saw no roles and the EP / EM trigger
-- refused even a Partner. The catalogue is role names only; the owner may read it.
CREATE POLICY roles_owner_read ON hsdg.roles FOR SELECT TO hsdg_migrator USING (true);

-- Down Migration

DROP POLICY IF EXISTS roles_owner_read ON hsdg.roles;
DROP POLICY IF EXISTS engagement_team_update_admin ON hsdg.engagement_team;

DROP FUNCTION hsdg.client_lead_people();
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
GRANT EXECUTE ON FUNCTION hsdg.client_lead_people() TO hsdg_app;

CREATE OR REPLACE FUNCTION hsdg.team_people()
RETURNS TABLE (
  id uuid,
  full_name text,
  grade_slug text,
  grade_name text,
  is_partner_grade boolean,
  office_code text,
  is_active boolean
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = hsdg, pg_temp AS $$
  SELECT e.id, e.full_name, g.slug, g.name,
         g.is_partner_grade AND hsdg.main_role(e.user_id) IN ('partner', 'managing_partner'),
         o.code,
         e.employment_status <> 'exited'
           AND e.deleted_at IS NULL
           AND NOT EXISTS (SELECT 1 FROM hsdg.users u WHERE u.id = e.user_id AND NOT u.is_active)
    FROM hsdg.employees e
    JOIN hsdg.grades g ON g.id = e.grade_id
    JOIN hsdg.offices o ON o.id = e.primary_office_id
   WHERE hsdg.ctx_role() IS NOT NULL
   ORDER BY g.rank DESC, e.full_name
$$;

CREATE OR REPLACE FUNCTION hsdg.engagement_lead_candidates()
 RETURNS TABLE(id uuid, full_name text, grade_slug text, grade_name text, is_partner_grade boolean, office_code text)
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'hsdg', 'pg_temp'
AS $function$
  SELECT e.id, e.full_name, g.slug, g.name, g.is_partner_grade, o.code
  FROM hsdg.employees e
  JOIN hsdg.grades g ON g.id = e.grade_id
  JOIN hsdg.offices o ON o.id = e.primary_office_id
  WHERE hsdg.ctx_role() IS NOT NULL
    AND e.employment_status = 'active'
    AND e.deleted_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM hsdg.users u WHERE u.id = e.user_id AND NOT u.is_active)
    AND g.rank >= (SELECT rank FROM hsdg.grades WHERE slug = 'manager')
    AND (NOT g.is_partner_grade
         OR hsdg.main_role(e.user_id) IN ('partner', 'managing_partner'))
  ORDER BY g.rank DESC, e.full_name
$function$;

CREATE OR REPLACE FUNCTION hsdg.enforce_engagement_grades() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = hsdg, pg_temp AS $$
BEGIN
  IF NEW.engagement_partner_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.engagement_partner_id IS DISTINCT FROM OLD.engagement_partner_id)
     AND NOT EXISTS (
       SELECT 1 FROM hsdg.employees e JOIN hsdg.grades g ON g.id = e.grade_id
       WHERE e.id = NEW.engagement_partner_id AND g.is_partner_grade
     ) THEN
    RAISE EXCEPTION 'Engagement Partner must be a partner-grade employee.';
  END IF;

  IF NEW.engagement_manager_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.engagement_manager_id IS DISTINCT FROM OLD.engagement_manager_id)
     AND NOT EXISTS (
       SELECT 1 FROM hsdg.employees e JOIN hsdg.grades g ON g.id = e.grade_id
       WHERE e.id = NEW.engagement_manager_id
         AND g.rank >= (SELECT rank FROM hsdg.grades WHERE slug = 'manager')
     ) THEN
    RAISE EXCEPTION 'Engagement Manager must be a manager-grade (or more senior) employee.';
  END IF;

  RETURN NEW;
END;
$$;

DROP FUNCTION hsdg.can_be_engagement_manager(uuid);
DROP FUNCTION hsdg.can_be_engagement_partner(uuid);
DROP FUNCTION hsdg.holds_any_role(uuid, text[]);
