-- ─────────────────────────────────────────────────────────────────────────
-- Team work: "Done" counts the filings a person lodged, not only their tasks
--
-- WHY: someone who mostly lodges returns showed "Done 0" while eleven of
-- their filings were listed further down the same page.
--
-- A filing is theirs when they filed it or its task is theirs (as in the
-- "Filings lodged" list). One whose own task they also finished in the same
-- period is left out here, because team_work_list / team_work_person already
-- count that task. Counts only, under the same rules as those two functions.
-- ─────────────────────────────────────────────────────────────────────────

-- Up Migration

CREATE POLICY filing_records_team_work ON hsdg.filing_records
  FOR SELECT TO hsdg_migrator USING (current_setting('hsdg.team_work', true) = 'on');

CREATE FUNCTION hsdg.team_work_filings_done(p_from date, p_to date)
RETURNS TABLE (
  employee_id uuid,
  /* On the engagements the caller leads (every one, for the Managing Partner and administrators). */
  on_led      integer,
  /* On anyone else's. */
  on_other    integer
)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = hsdg, pg_temp AS $$
DECLARE
  v_kind text := hsdg.team_work_kind();
  v_me uuid := hsdg.ctx_employee_id();
  v_lead uuid[];
BEGIN
  IF v_kind IS NULL THEN
    RAISE EXCEPTION 'Team work is for the Managing Partner, administrators, partners and managers.'
      USING ERRCODE = '42501';
  END IF;
  PERFORM set_config('hsdg.people_read', 'on', true);
  PERFORM set_config('hsdg.team_work', 'on', true);
  v_lead := hsdg.team_work_lead_ids(v_kind, v_me);

  RETURN QUERY
    WITH ppl AS (SELECT p.employee_id AS emp FROM hsdg.team_work_people_ids(v_kind, v_me, v_lead) p),
    lodged AS (
      SELECT DISTINCT fr.compliance_instance_id AS instance_id, fr.engagement_id, x.emp
        FROM hsdg.filing_records fr
       CROSS JOIN LATERAL (
              SELECT fr.filed_by_employee_id AS emp
               UNION
              SELECT t.assigned_to_employee_id FROM hsdg.tasks t
               WHERE t.source_compliance_instance_id = fr.compliance_instance_id) x
       WHERE fr.undone_at IS NULL AND fr.filed_on BETWEEN p_from AND p_to
         AND x.emp IN (SELECT ppl.emp FROM ppl)
    )
    SELECT l.emp,
           (count(*) FILTER (WHERE l.engagement_id = ANY (v_lead)))::int,
           (count(*) FILTER (WHERE NOT (l.engagement_id = ANY (v_lead))))::int
      FROM lodged l
     WHERE NOT EXISTS (
             SELECT 1 FROM hsdg.tasks t
              WHERE t.source_compliance_instance_id = l.instance_id
                AND t.assigned_to_employee_id = l.emp AND t.status = 'done'
                AND (t.completed_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN p_from AND p_to)
     GROUP BY l.emp;

  PERFORM set_config('hsdg.team_work', '', true);
  PERFORM set_config('hsdg.people_read', '', true);
END;
$$;
REVOKE ALL ON FUNCTION hsdg.team_work_filings_done(date, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION hsdg.team_work_filings_done(date, date) TO hsdg_app;

-- Down Migration

DROP FUNCTION IF EXISTS hsdg.team_work_filings_done(date, date);
DROP POLICY IF EXISTS filing_records_team_work ON hsdg.filing_records;
