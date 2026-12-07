-- ─────────────────────────────────────────────────────────────────────────
-- Change list 13: "Team work" — the Managing Partner, partners and managers
-- look up their people's work.
--
-- Who: the Managing Partner sees everyone. A partner or a manager sees the
-- people below them (reports_to, all the way down) and anyone working on the
-- engagements they lead (Engagement Partner or Manager).
--
-- What: work on the caller's own engagements (all of it, for the MP) is read
-- in full by the API through ordinary RLS. Everything else a person does
-- reaches the caller only through these two functions, and only as counts,
-- hours and dates: no client, engagement or task names.
-- ─────────────────────────────────────────────────────────────────────────

-- Up Migration

-- The owner reads what these functions need while hsdg.team_work is on.
CREATE POLICY timesheet_days_team_work ON hsdg.timesheet_days
  FOR SELECT TO hsdg_migrator USING (current_setting('hsdg.team_work', true) = 'on');
CREATE POLICY task_events_team_work ON hsdg.task_events
  FOR SELECT TO hsdg_migrator USING (current_setting('hsdg.team_work', true) = 'on');
CREATE POLICY firm_holidays_team_work ON hsdg.firm_holidays
  FOR SELECT TO hsdg_migrator USING (current_setting('hsdg.team_work', true) = 'on');
CREATE POLICY offices_team_work ON hsdg.offices
  FOR SELECT TO hsdg_migrator USING (current_setting('hsdg.team_work', true) = 'on');

-- 'all' (the Managing Partner), 'lead' (a partner or a manager), else NULL.
CREATE FUNCTION hsdg.team_work_kind() RETURNS text
LANGUAGE sql STABLE SET search_path = hsdg, pg_temp AS $$
  SELECT CASE
           WHEN hsdg.ctx_employee_id() IS NULL THEN NULL
           WHEN hsdg.ctx_has_role('managing_partner') THEN 'all'
           WHEN hsdg.ctx_has_role('partner') OR hsdg.ctx_has_role('manager') THEN 'lead'
         END
$$;
REVOKE ALL ON FUNCTION hsdg.team_work_kind() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION hsdg.team_work_kind() TO hsdg_app;

-- The engagements the caller leads (their work is read in full). Callers set
-- hsdg.people_read first; the MP's list is every engagement.
CREATE FUNCTION hsdg.team_work_lead_ids(p_kind text, p_me uuid) RETURNS uuid[]
LANGUAGE sql STABLE SET search_path = hsdg, pg_temp AS $$
  SELECT COALESCE(array_agg(g.id), '{}') FROM hsdg.engagements g
   WHERE p_kind = 'all' OR g.engagement_partner_id = p_me OR g.engagement_manager_id = p_me
$$;
REVOKE ALL ON FUNCTION hsdg.team_work_lead_ids(text, uuid) FROM PUBLIC;

-- The people the caller may look up, and whether each reports to them.
CREATE FUNCTION hsdg.team_work_people_ids(p_kind text, p_me uuid, p_lead uuid[])
RETURNS TABLE (employee_id uuid, reportee boolean)
LANGUAGE sql STABLE SET search_path = hsdg, pg_temp AS $$
  WITH tree AS (SELECT unnest(hsdg.subtree_of(p_me)) AS id),
  cand AS (
    SELECT e.id FROM hsdg.employees e WHERE p_kind = 'all'
    UNION SELECT id FROM tree
    UNION SELECT a.employee_id FROM hsdg.engagement_access a
           WHERE a.engagement_id = ANY (p_lead) AND a.source <> 'creator'
    UNION SELECT t.assigned_to_employee_id FROM hsdg.tasks t
           WHERE t.engagement_id = ANY (p_lead) AND t.assigned_to_employee_id IS NOT NULL
             AND t.status NOT IN ('done', 'cancelled')
  )
  SELECT c.id, (c.id IN (SELECT id FROM tree))
    FROM cand c JOIN hsdg.employees e ON e.id = c.id
   WHERE c.id <> p_me AND e.employment_status <> 'exited'
$$;
REVOKE ALL ON FUNCTION hsdg.team_work_people_ids(text, uuid, uuid[]) FROM PUBLIC;

-- Working days from p_from to p_to: no Sundays, no firm holidays, Saturdays
-- only when the firm works them.
CREATE FUNCTION hsdg.team_work_days(p_from date, p_to date) RETURNS SETOF date
LANGUAGE sql STABLE SET search_path = hsdg, pg_temp AS $$
  SELECT d::date FROM generate_series(p_from, p_to, interval '1 day') d
   WHERE extract(isodow FROM d) <> 7
     AND (extract(isodow FROM d) <> 6
          OR COALESCE((SELECT saturday_working FROM hsdg.timesheet_settings LIMIT 1), true))
     AND NOT EXISTS (SELECT 1 FROM hsdg.firm_holidays h WHERE h.holiday_on = d::date)
$$;
REVOKE ALL ON FUNCTION hsdg.team_work_days(date, date) FROM PUBLIC;

/**
 * The Team work list: one row per person the caller may look up, as counts.
 * The running task's ids come back only when it is on an engagement the
 * caller leads.
 */
CREATE FUNCTION hsdg.team_work_list(p_today date)
RETURNS TABLE (
  employee_id           uuid,
  full_name             text,
  employee_code         text,
  office_id             uuid,
  office_name           text,
  grade_name            text,
  roles                 text[],
  reports_to_id         uuid,
  reports_to_name       text,
  team_ids              uuid[],
  team_names            text[],
  reportee              boolean,
  open_tasks            integer,
  overdue_tasks         integer,
  due_week              integer,
  done_month            integer,
  week_minutes          integer,
  expected_week_minutes integer,
  running_task_id       uuid,
  running_engagement_id uuid,
  running_elsewhere     boolean,
  on_leave_today        boolean,
  timesheet_day         date,
  timesheet_status      text,
  active_engagements    integer
)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = hsdg, pg_temp AS $$
DECLARE
  v_kind text := hsdg.team_work_kind();
  v_me uuid := hsdg.ctx_employee_id();
  v_lead uuid[];
  v_week date := p_today - (extract(isodow FROM p_today)::int - 1);
  v_month date := date_trunc('month', p_today)::date;
  v_std integer;
  v_last date;
BEGIN
  IF v_kind IS NULL THEN
    RAISE EXCEPTION 'Team work is for the Managing Partner, partners and managers.'
      USING ERRCODE = '42501';
  END IF;
  PERFORM set_config('hsdg.people_read', 'on', true);
  PERFORM set_config('hsdg.team_work', 'on', true);
  v_lead := hsdg.team_work_lead_ids(v_kind, v_me);
  v_std := COALESCE((SELECT standard_minutes FROM hsdg.timesheet_settings LIMIT 1), 480);
  SELECT max(d) INTO v_last FROM hsdg.team_work_days(p_today - 7, p_today - 1) d;

  RETURN QUERY
    WITH ppl AS (SELECT * FROM hsdg.team_work_people_ids(v_kind, v_me, v_lead)),
    tk AS (
      SELECT k.assigned_to_employee_id AS emp,
             count(*) FILTER (WHERE k.status NOT IN ('done', 'cancelled')) AS open,
             count(*) FILTER (WHERE k.status NOT IN ('done', 'cancelled')
                                AND k.due_date < p_today) AS overdue,
             count(*) FILTER (WHERE k.status NOT IN ('done', 'cancelled')
                                AND k.due_date BETWEEN p_today AND v_week + 6) AS due_week,
             count(*) FILTER (WHERE k.status = 'done'
                                AND (k.completed_at AT TIME ZONE 'Asia/Kolkata')::date >= v_month)
               AS done_month
        FROM hsdg.tasks k
       WHERE k.assigned_to_employee_id IN (SELECT ppl.employee_id FROM ppl)
       GROUP BY 1
    ), wk AS (
      SELECT l.employee_id AS emp, sum(l.minutes) AS m
        FROM hsdg.timesheet_lines l
       WHERE l.work_day BETWEEN v_week AND p_today
         AND l.employee_id IN (SELECT ppl.employee_id FROM ppl)
       GROUP BY 1
    ), lv AS (
      SELECT r.employee_id AS emp, d::date AS day
        FROM hsdg.leave_requests r,
             generate_series(GREATEST(r.from_day, v_week), LEAST(r.to_day, p_today), interval '1 day') d
       WHERE r.status = 'approved' AND r.to_day >= v_week AND r.from_day <= p_today
         AND r.employee_id IN (SELECT ppl.employee_id FROM ppl)
    ), run AS (
      SELECT DISTINCT ON (te.employee_id) te.employee_id AS emp, te.task_id, te.engagement_id
        FROM hsdg.engagement_time_entries te
       WHERE te.ended_at IS NULL AND te.employee_id IN (SELECT ppl.employee_id FROM ppl)
       ORDER BY te.employee_id, te.started_at DESC
    ), acc AS (
      SELECT a.employee_id AS emp, count(DISTINCT a.engagement_id) AS n
        FROM hsdg.engagement_access a
        JOIN hsdg.engagements g ON g.id = a.engagement_id AND g.status IN ('accepted', 'active', 'on_hold')
       WHERE a.source <> 'creator' AND a.employee_id IN (SELECT ppl.employee_id FROM ppl)
       GROUP BY 1
    ), days AS (SELECT d FROM hsdg.team_work_days(v_week, p_today) d)
    SELECT p.employee_id, e.full_name::text, e.employee_code::text, e.primary_office_id, o.name::text,
           gr.name::text,
           COALESCE((SELECT array_agg(DISTINCT rl.slug::text ORDER BY rl.slug::text)
                       FROM hsdg.user_roles ur JOIN hsdg.roles rl ON rl.id = ur.role_id
                      WHERE ur.user_id = e.user_id), '{}'),
           e.reports_to_id, boss.full_name::text,
           COALESCE((SELECT array_agg(tm.team_id ORDER BY tm.name) FROM (
                       SELECT DISTINCT m.team_id, t.name FROM hsdg.team_members m
                         JOIN hsdg.teams t ON t.id = m.team_id AND t.archived_at IS NULL
                        WHERE m.employee_id = p.employee_id) tm), '{}'),
           COALESCE((SELECT array_agg(tm.name::text ORDER BY tm.name) FROM (
                       SELECT DISTINCT m.team_id, t.name FROM hsdg.team_members m
                         JOIN hsdg.teams t ON t.id = m.team_id AND t.archived_at IS NULL
                        WHERE m.employee_id = p.employee_id) tm), '{}'),
           p.reportee,
           COALESCE(tk.open, 0)::int, COALESCE(tk.overdue, 0)::int,
           COALESCE(tk.due_week, 0)::int, COALESCE(tk.done_month, 0)::int,
           COALESCE(wk.m, 0)::int,
           (v_std * (SELECT count(*) FROM days
                      WHERE days.d NOT IN (SELECT lv.day FROM lv WHERE lv.emp = p.employee_id)))::int,
           CASE WHEN run.engagement_id = ANY (v_lead) THEN run.task_id END,
           CASE WHEN run.engagement_id = ANY (v_lead) THEN run.engagement_id END,
           (run.emp IS NOT NULL AND NOT (run.engagement_id = ANY (v_lead))),
           EXISTS (SELECT 1 FROM lv WHERE lv.emp = p.employee_id AND lv.day = p_today),
           v_last,
           CASE WHEN v_last IS NULL THEN NULL
                ELSE COALESCE((SELECT td.status FROM hsdg.timesheet_days td
                                WHERE td.employee_id = p.employee_id AND td.work_day = v_last),
                              'not_filed') END,
           COALESCE(acc.n, 0)::int
      FROM ppl p
      JOIN hsdg.employees e ON e.id = p.employee_id
      LEFT JOIN hsdg.offices o ON o.id = e.primary_office_id
      LEFT JOIN hsdg.grades gr ON gr.id = e.grade_id
      LEFT JOIN hsdg.employees boss ON boss.id = e.reports_to_id
      LEFT JOIN tk ON tk.emp = p.employee_id
      LEFT JOIN wk ON wk.emp = p.employee_id
      LEFT JOIN run ON run.emp = p.employee_id
      LEFT JOIN acc ON acc.emp = p.employee_id;

  PERFORM set_config('hsdg.team_work', '', true);
  PERFORM set_config('hsdg.people_read', '', true);
END;
$$;
REVOKE ALL ON FUNCTION hsdg.team_work_list(date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION hsdg.team_work_list(date) TO hsdg_app;

/**
 * One person's numbers for p_from … p_to (the period picker): tasks, their
 * other work (outside the engagements the caller leads), quality, time,
 * timesheets, leave and unbilled time on the caller's engagements. Counts,
 * hours and dates only. Refuses anyone the caller may not look up.
 */
CREATE FUNCTION hsdg.team_work_person(p_employee uuid, p_from date, p_to date, p_today date)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = hsdg, pg_temp AS $$
DECLARE
  v_kind text := hsdg.team_work_kind();
  v_me uuid := hsdg.ctx_employee_id();
  v_lead uuid[];
  v_reportee boolean;
  v_std integer;
  v_live date;
  v_week date := p_today - (extract(isodow FROM p_today)::int - 1);
  v_out jsonb;
BEGIN
  IF v_kind IS NULL THEN
    RAISE EXCEPTION 'Team work is for the Managing Partner, partners and managers.'
      USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from > 400 THEN
    RAISE EXCEPTION 'Pick a period of at most a year.' USING ERRCODE = '22023';
  END IF;
  PERFORM set_config('hsdg.people_read', 'on', true);
  PERFORM set_config('hsdg.team_work', 'on', true);
  v_lead := hsdg.team_work_lead_ids(v_kind, v_me);
  SELECT p.reportee INTO v_reportee
    FROM hsdg.team_work_people_ids(v_kind, v_me, v_lead) p WHERE p.employee_id = p_employee;
  IF NOT FOUND THEN
    PERFORM set_config('hsdg.team_work', '', true);
    PERFORM set_config('hsdg.people_read', '', true);
    RAISE EXCEPTION 'That person is not in your team.' USING ERRCODE = 'P0002';
  END IF;
  v_std := COALESCE((SELECT standard_minutes FROM hsdg.timesheet_settings LIMIT 1), 480);
  v_live := GREATEST(
    COALESCE((SELECT go_live_on FROM hsdg.timesheet_settings LIMIT 1), p_from),
    (SELECT date_of_joining FROM hsdg.employees WHERE id = p_employee), p_from);

  WITH t AS (
    SELECT k.*, (k.engagement_id = ANY (v_lead)) AS mine,
           (k.completed_at AT TIME ZONE 'Asia/Kolkata')::date AS done_on
      FROM hsdg.tasks k WHERE k.assigned_to_employee_id = p_employee
  ), ev AS (
    SELECT e.* FROM hsdg.task_events e JOIN t ON t.id = e.task_id
  ), lines AS (
    SELECT l.* FROM hsdg.timesheet_lines l
     WHERE l.employee_id = p_employee AND l.work_day BETWEEN p_from AND p_to
  ), leave AS (
    SELECT r.* FROM hsdg.leave_requests r WHERE r.employee_id = p_employee
  ), leave_days AS (
    SELECT DISTINCT d::date AS day FROM leave r,
           generate_series(GREATEST(r.from_day, p_from), LEAST(r.to_day, p_to), interval '1 day') d
     WHERE r.status = 'approved' AND r.to_day >= p_from AND r.from_day <= p_to
  ), wdays AS (
    SELECT d AS day FROM hsdg.team_work_days(p_from, LEAST(p_to, p_today)) d
  ), tdays AS (
    SELECT td.* FROM hsdg.timesheet_days td
     WHERE td.employee_id = p_employee AND td.work_day BETWEEN p_from AND p_to
  ), unbilled AS (
    SELECT b.entry_id, b.duration_seconds, b.started_at
      FROM hsdg.billable_time_entry_rows b
     WHERE b.employee_id = p_employee AND b.is_billable AND b.engagement_id = ANY (v_lead)
       AND b.duration_seconds IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM hsdg.time_billings tb
                        WHERE tb.time_entry_id = b.entry_id AND tb.released_at IS NULL)
  )
  SELECT jsonb_build_object(
    'reportee', v_reportee,
    'tasks', (SELECT jsonb_build_object(
        'open', count(*) FILTER (WHERE status NOT IN ('done', 'cancelled')),
        'overdue', count(*) FILTER (WHERE status NOT IN ('done', 'cancelled') AND due_date < p_today),
        'dueWeek', count(*) FILTER (WHERE status NOT IN ('done', 'cancelled')
                                      AND due_date BETWEEN p_today AND v_week + 6),
        'doneInPeriod', count(*) FILTER (WHERE status = 'done' AND done_on BETWEEN p_from AND p_to))
      FROM t),
    'other', CASE WHEN v_kind = 'all' THEN NULL ELSE (SELECT jsonb_build_object(
        'open', count(*) FILTER (WHERE NOT mine AND status NOT IN ('done', 'cancelled')),
        'overdue', count(*) FILTER (WHERE NOT mine AND status NOT IN ('done', 'cancelled')
                                      AND due_date < p_today),
        'doneInPeriod', count(*) FILTER (WHERE NOT mine AND status = 'done'
                                           AND done_on BETWEEN p_from AND p_to),
        'engagements', (SELECT count(DISTINCT a.engagement_id) FROM hsdg.engagement_access a
                          JOIN hsdg.engagements g ON g.id = a.engagement_id AND g.status IN ('accepted', 'active', 'on_hold')
                         WHERE a.employee_id = p_employee AND a.source <> 'creator'
                           AND NOT (a.engagement_id = ANY (v_lead))),
        'minutes', (SELECT COALESCE(sum(minutes), 0) FROM lines
                     WHERE line_kind = 'engagement' AND NOT (engagement_id = ANY (v_lead))))
      FROM t) END,
    'quality', jsonb_build_object(
        'sentForReview', (SELECT count(DISTINCT task_id) FROM ev
                           WHERE to_status = 'in_review'
                             AND (created_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN p_from AND p_to),
        'returned', (SELECT count(*) FROM ev
                      WHERE from_status = 'in_review' AND to_status IN ('todo', 'in_progress')
                        AND (created_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN p_from AND p_to),
        'returnedWithPoints', (SELECT count(*) FROM ev
                      WHERE from_status = 'in_review' AND to_status IN ('todo', 'in_progress')
                        AND reason IS NOT NULL AND btrim(reason) <> ''
                        AND (created_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN p_from AND p_to),
        'approved', (SELECT count(DISTINCT task_id) FROM ev
                      WHERE from_status = 'in_review' AND to_status = 'done'
                        AND (created_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN p_from AND p_to),
        'passedFirstTime', (SELECT count(DISTINCT a.task_id) FROM ev a
                      WHERE a.from_status = 'in_review' AND a.to_status = 'done'
                        AND (a.created_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN p_from AND p_to
                        AND NOT EXISTS (SELECT 1 FROM ev b WHERE b.task_id = a.task_id
                                          AND b.from_status = 'in_review'
                                          AND b.to_status IN ('todo', 'in_progress')))),
    'time', jsonb_build_object(
        'days', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                    'day', work_day, 'minutes', m, 'chargeable', c) ORDER BY work_day), '[]')
                   FROM (SELECT work_day, sum(minutes) AS m,
                                sum(minutes) FILTER (WHERE billing_class <> 'non_chargeable') AS c
                           FROM lines GROUP BY work_day) x),
        'minutes', (SELECT COALESCE(sum(minutes), 0) FROM lines),
        'chargeableMinutes', (SELECT COALESCE(sum(minutes), 0) FROM lines
                               WHERE billing_class <> 'non_chargeable'),
        'expectedMinutes', v_std * (SELECT count(*) FROM wdays
                                     WHERE day >= v_live AND day NOT IN (SELECT day FROM leave_days)),
        'todayMinutes', (SELECT COALESCE(sum(l.minutes), 0) FROM hsdg.timesheet_lines l
                          WHERE l.employee_id = p_employee AND l.work_day = p_today),
        'missedDays', (SELECT COALESCE(jsonb_agg(day ORDER BY day), '[]') FROM wdays
                        WHERE day >= v_live AND day < p_today
                          AND day NOT IN (SELECT day FROM leave_days)
                          AND NOT EXISTS (SELECT 1 FROM tdays
                                           WHERE tdays.work_day = wdays.day
                                             AND tdays.status IN ('submitted', 'approved'))),
        'lateDays', (SELECT COALESCE(jsonb_agg(work_day ORDER BY work_day), '[]') FROM tdays
                      WHERE first_submitted_at IS NOT NULL
                        AND (first_submitted_at AT TIME ZONE 'Asia/Kolkata')::date > work_day + 1),
        'awaitingApproval', (SELECT count(*) FROM lines WHERE status = 'submitted'),
        'returnedLines', (SELECT count(*) FROM lines WHERE status = 'returned')),
    'leave', jsonb_build_object(
        'daysInPeriod', (SELECT count(*) FROM leave_days),
        'onLeaveToday', EXISTS (SELECT 1 FROM leave WHERE status = 'approved'
                                  AND p_today BETWEEN from_day AND to_day),
        'year', extract(year FROM p_today)::int,
        'byType', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                      'type', leave_type, 'taken', taken, 'pending', pending) ORDER BY leave_type), '[]')
                     FROM (SELECT leave_type,
                                  COALESCE(sum(days) FILTER (WHERE status = 'approved'), 0) AS taken,
                                  COALESCE(sum(days) FILTER (WHERE status = 'pending'), 0) AS pending
                             FROM leave
                            WHERE extract(year FROM from_day) = extract(year FROM p_today)
                            GROUP BY leave_type) y),
        'upcoming', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                        'from', from_day, 'to', to_day, 'days', days, 'type', leave_type,
                        'status', status) ORDER BY from_day), '[]')
                       FROM leave WHERE status IN ('pending', 'approved') AND to_day >= p_today
                        AND from_day <= p_today + 60)),
    'attendance', jsonb_build_object(
        'workingDays', (SELECT count(*) FROM wdays WHERE day >= v_live),
        'daysPresent', (SELECT count(DISTINCT work_day) FROM lines)),
    'unbilled', jsonb_build_object(
        'minutes', (SELECT COALESCE(sum(duration_seconds), 0) / 60 FROM unbilled),
        'value', (SELECT COALESCE(round(sum(u.duration_seconds / 3600.0 * COALESCE(
                     (SELECT r.charge_out_rate_per_hour FROM hsdg.employee_rates r
                       WHERE r.employee_id = p_employee
                         AND r.effective_from <= (u.started_at AT TIME ZONE 'Asia/Kolkata')::date
                       ORDER BY r.effective_from DESC LIMIT 1), 0)), 2), 0) FROM unbilled u)),
    'articleship', (SELECT jsonb_build_object(
                  'status', a.status, 'startDate', a.start_date,
                  'expectedCompletion', a.expected_completion, 'endedOn', a.ended_on,
                  'daysServed', GREATEST(0, LEAST(COALESCE(a.ended_on, p_today), a.expected_completion)
                                           - a.start_date),
                  'daysTotal', a.expected_completion - a.start_date,
                  'leaveAllowed', a.leave_entitlement_days,
                  'leaveUsed', (SELECT COALESCE(sum(l.days), 0) FROM hsdg.articleship_leaves l
                                 WHERE l.articleship_id = a.id))
                  FROM hsdg.articleships a WHERE a.employee_id = p_employee
                 ORDER BY (a.ended_on IS NULL) DESC, a.start_date DESC LIMIT 1),
    'running', (SELECT jsonb_build_object(
                  'taskId', CASE WHEN te.engagement_id = ANY (v_lead) THEN te.task_id END,
                  'engagementId', CASE WHEN te.engagement_id = ANY (v_lead) THEN te.engagement_id END,
                  'startedAt', te.started_at)
                  FROM hsdg.engagement_time_entries te
                 WHERE te.employee_id = p_employee AND te.ended_at IS NULL
                 ORDER BY te.started_at DESC LIMIT 1)
  ) INTO v_out;

  PERFORM set_config('hsdg.team_work', '', true);
  PERFORM set_config('hsdg.people_read', '', true);
  RETURN v_out;
END;
$$;
REVOKE ALL ON FUNCTION hsdg.team_work_person(uuid, date, date, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION hsdg.team_work_person(uuid, date, date, date) TO hsdg_app;

-- Down Migration

DROP FUNCTION IF EXISTS hsdg.team_work_person(uuid, date, date, date);
DROP FUNCTION IF EXISTS hsdg.team_work_list(date);
DROP FUNCTION IF EXISTS hsdg.team_work_days(date, date);
DROP FUNCTION IF EXISTS hsdg.team_work_people_ids(text, uuid, uuid[]);
DROP FUNCTION IF EXISTS hsdg.team_work_lead_ids(text, uuid);
DROP FUNCTION IF EXISTS hsdg.team_work_kind();
DROP POLICY IF EXISTS offices_team_work ON hsdg.offices;
DROP POLICY IF EXISTS firm_holidays_team_work ON hsdg.firm_holidays;
DROP POLICY IF EXISTS task_events_team_work ON hsdg.task_events;
DROP POLICY IF EXISTS timesheet_days_team_work ON hsdg.timesheet_days;
