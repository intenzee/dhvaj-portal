-- ─────────────────────────────────────────────────────────────────────────
-- Administrators read Team work firm-wide
--
-- WHY: an administrator already sees every client, engagement and task, but
-- could not open one person and see what they are doing, have left and have
-- done. They now read it like the Managing Partner does. Fees stay out: the
-- API leaves the unbilled value out for someone who is only an administrator.
-- ─────────────────────────────────────────────────────────────────────────

-- Up Migration

-- 'all' (the Managing Partner, an administrator), 'lead' (a partner or a
-- manager), else NULL.
CREATE OR REPLACE FUNCTION hsdg.team_work_kind() RETURNS text
LANGUAGE sql STABLE SET search_path = hsdg, pg_temp AS $$
  SELECT CASE
           WHEN hsdg.ctx_employee_id() IS NULL THEN NULL
           WHEN hsdg.ctx_has_role('managing_partner') OR hsdg.ctx_has_role('admin') THEN 'all'
           WHEN hsdg.ctx_has_role('partner') OR hsdg.ctx_has_role('manager') THEN 'lead'
         END
$$;

-- Down Migration
CREATE OR REPLACE FUNCTION hsdg.team_work_kind() RETURNS text
LANGUAGE sql STABLE SET search_path = hsdg, pg_temp AS $$
  SELECT CASE
           WHEN hsdg.ctx_employee_id() IS NULL THEN NULL
           WHEN hsdg.ctx_has_role('managing_partner') THEN 'all'
           WHEN hsdg.ctx_has_role('partner') OR hsdg.ctx_has_role('manager') THEN 'lead'
         END
$$;
