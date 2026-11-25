-- ─────────────────────────────────────────────────────────────────────────
-- Timesheet (ERP Timesheet Module Design): one sheet a person a working day,
-- lines approved one by one, weeks that lock, reminders, budgets, reports.
--
--   · hsdg.timesheet_settings: one row — standard day, limits, lock day,
--     Saturday, back-dating, approvals for one-time tasks, reminder times
--     and the scorecard's weights and targets (jsonb, defaults in the API).
--   · hsdg.timesheet_activity_codes: the activity master (planning,
--     fieldwork, review, filing…) with its billing default.
--   · hsdg.one_time_tasks: work that is not an engagement task — internal,
--     admin, training, business development, firm work, client ad hoc.
--   · engagements.budget_minutes, tasks.budget_minutes / activity_code:
--     budgets and the task's usual activity.
--   · hsdg.timesheet_days: the day's header — status, the reason for a short
--     or long day, submitted / approved / locked / reopened.
--   · hsdg.timesheet_lines: the day's lines. Each holds its hours in quarter
--     hours, activity, place, note, billing class (derived; a write-off by
--     the approver keeps the reason) and its own review. Its hours live on
--     in the time the rest of the portal reads: an engagement line has its
--     engagement_time_entries row, a one-time line its internal_time_entries
--     row (so attendance, the engagement's time and billing are unchanged).
--     Billable time only becomes billable on that row once approved.
--   · hsdg.timesheet_reopen_requests: a late change to a locked or old day,
--     approved by a partner.
--   · hsdg.timesheet_reminders: what was sent to whom for which period (and
--     so is not sent twice).
--   · hsdg.timesheet_ratings: the manager's optional rating (scorecard).
-- ─────────────────────────────────────────────────────────────────────────

-- Up Migration

CREATE TABLE hsdg.timesheet_settings (
  id                       boolean PRIMARY KEY DEFAULT true CHECK (id),
  standard_minutes         integer NOT NULL DEFAULT 480 CHECK (standard_minutes BETWEEN 60 AND 720),
  max_day_minutes          integer NOT NULL DEFAULT 960 CHECK (max_day_minutes BETWEEN 240 AND 1440),
  long_day_minutes         integer NOT NULL DEFAULT 720 CHECK (long_day_minutes BETWEEN 240 AND 1440),
  min_note_chars           integer NOT NULL DEFAULT 10 CHECK (min_note_chars BETWEEN 0 AND 100),
  back_date_days           integer NOT NULL DEFAULT 7 CHECK (back_date_days BETWEEN 0 AND 60),
  saturday_working         boolean NOT NULL DEFAULT true,
  -- ISO weekday the last week locks on (3 = Wednesday), at 23:59 IST.
  lock_weekday             smallint NOT NULL DEFAULT 3 CHECK (lock_weekday BETWEEN 1 AND 7),
  one_time_needs_approval  boolean NOT NULL DEFAULT true,
  bill_approved_only       boolean NOT NULL DEFAULT true,
  approval_sla_days        integer NOT NULL DEFAULT 2 CHECK (approval_sla_days BETWEEN 1 AND 14),
  budget_warn_pct          integer NOT NULL DEFAULT 80 CHECK (budget_warn_pct BETWEEN 10 AND 99),
  reminders                jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(reminders) = 'object'),
  kpi                      jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(kpi) = 'object'),
  -- Days before this are not asked for (the sheet starts here).
  go_live_on               date NOT NULL DEFAULT ((now() AT TIME ZONE 'Asia/Kolkata')::date),
  updated_by_employee_id   uuid REFERENCES hsdg.employees (id) ON DELETE SET NULL,
  updated_at               timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT timesheet_settings_long_under_max CHECK (long_day_minutes <= max_day_minutes)
);
INSERT INTO hsdg.timesheet_settings DEFAULT VALUES;

CREATE TABLE hsdg.timesheet_activity_codes (
  code              text PRIMARY KEY CHECK (code ~ '^[a-z][a-z0-9_]{1,30}$'),
  name              text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 60),
  -- follow: the engagement decides; non_chargeable: never counts as client time.
  billing_default   text NOT NULL DEFAULT 'follow' CHECK (billing_default IN ('follow', 'non_chargeable')),
  -- engagement / one_time / both: where it can be picked.
  applies_to        text NOT NULL DEFAULT 'both' CHECK (applies_to IN ('engagement', 'one_time', 'both')),
  sort_order        integer NOT NULL DEFAULT 100,
  active            boolean NOT NULL DEFAULT true,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER timesheet_activity_codes_set_updated_at BEFORE UPDATE ON hsdg.timesheet_activity_codes
  FOR EACH ROW EXECUTE FUNCTION hsdg.set_updated_at();
INSERT INTO hsdg.timesheet_activity_codes (code, name, billing_default, applies_to, sort_order) VALUES
  ('planning',       'Planning',               'follow',         'engagement', 10),
  ('fieldwork',      'Fieldwork / execution',  'follow',         'both',       20),
  ('review',         'Review',                 'follow',         'both',       30),
  ('filing',         'Filing',                 'follow',         'engagement', 40),
  ('documentation',  'Documentation',          'follow',         'both',       50),
  ('research',       'Research',               'follow',         'both',       60),
  ('client_meeting', 'Client meeting / call',  'follow',         'both',       70),
  ('travel',         'Travel',                 'follow',         'both',       80),
  ('rework',         'Rework',                 'non_chargeable', 'engagement', 90),
  ('training',       'Training',               'non_chargeable', 'both',       100),
  ('internal',       'Internal meeting',       'non_chargeable', 'one_time',   110),
  ('admin',          'Admin',                  'non_chargeable', 'one_time',   120),
  ('business_dev',   'Business development',   'non_chargeable', 'one_time',   130);

CREATE TABLE hsdg.one_time_tasks (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id             uuid NOT NULL REFERENCES hsdg.employees (id) ON DELETE CASCADE,
  title                   text NOT NULL CHECK (length(btrim(title)) BETWEEN 3 AND 200),
  category                text NOT NULL CHECK (category IN ('internal', 'admin', 'training',
                            'business_development', 'firm_work', 'client_ad_hoc')),
  entity_id               uuid REFERENCES hsdg.entities (id) ON DELETE SET NULL,
  -- Approves its lines; null: the person's reporting manager.
  approver_employee_id    uuid REFERENCES hsdg.employees (id) ON DELETE SET NULL,
  due_date                date,
  status                  text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  closed_at               timestamptz,
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT one_time_tasks_closed CHECK ((status = 'closed') = (closed_at IS NOT NULL))
);
CREATE INDEX one_time_tasks_employee_idx ON hsdg.one_time_tasks (employee_id, status);
CREATE TRIGGER one_time_tasks_set_updated_at BEFORE UPDATE ON hsdg.one_time_tasks
  FOR EACH ROW EXECUTE FUNCTION hsdg.set_updated_at();

ALTER TABLE hsdg.engagements
  ADD COLUMN budget_minutes integer CHECK (budget_minutes IS NULL OR budget_minutes BETWEEN 0 AND 6000000);
ALTER TABLE hsdg.tasks
  ADD COLUMN budget_minutes integer CHECK (budget_minutes IS NULL OR budget_minutes BETWEEN 0 AND 600000),
  ADD COLUMN activity_code text REFERENCES hsdg.timesheet_activity_codes (code) ON DELETE SET NULL;

CREATE TABLE hsdg.timesheet_days (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id        uuid NOT NULL REFERENCES hsdg.employees (id) ON DELETE CASCADE,
  work_day           date NOT NULL,
  status             text NOT NULL DEFAULT 'draft'
                       CHECK (status IN ('draft', 'submitted', 'approved', 'returned')),
  total_minutes      integer NOT NULL DEFAULT 0 CHECK (total_minutes >= 0),
  shortfall_reason   text CHECK (shortfall_reason IS NULL OR length(btrim(shortfall_reason)) BETWEEN 3 AND 500),
  long_day_note      text CHECK (long_day_note IS NULL OR length(btrim(long_day_note)) BETWEEN 3 AND 500),
  submitted_at       timestamptz,
  -- The first submission (filing timeliness reads it).
  first_submitted_at timestamptz,
  approved_at        timestamptz,
  returned_at        timestamptz,
  locked_at          timestamptz,
  -- Locked with nothing submitted: "Not filed".
  not_filed          boolean NOT NULL DEFAULT false,
  reopened_at        timestamptz,
  reopen_count       integer NOT NULL DEFAULT 0,
  version            integer NOT NULL DEFAULT 1,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT timesheet_days_one UNIQUE (employee_id, work_day),
  CONSTRAINT timesheet_days_submitted CHECK (status = 'draft' OR submitted_at IS NOT NULL)
);
CREATE INDEX timesheet_days_day_idx ON hsdg.timesheet_days (work_day);
CREATE TRIGGER timesheet_days_set_updated_at BEFORE UPDATE ON hsdg.timesheet_days
  FOR EACH ROW EXECUTE FUNCTION hsdg.set_updated_at();

CREATE TABLE hsdg.timesheet_lines (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  day_id                   uuid NOT NULL REFERENCES hsdg.timesheet_days (id) ON DELETE CASCADE,
  employee_id              uuid NOT NULL REFERENCES hsdg.employees (id) ON DELETE CASCADE,
  work_day                 date NOT NULL,
  line_kind                text NOT NULL CHECK (line_kind IN ('engagement', 'one_time')),
  engagement_id            uuid REFERENCES hsdg.engagements (id) ON DELETE CASCADE,
  task_id                  uuid REFERENCES hsdg.tasks (id) ON DELETE SET NULL,
  one_time_task_id         uuid REFERENCES hsdg.one_time_tasks (id) ON DELETE RESTRICT,
  -- A firm-work row logged before the sheet (internal_time_entries.category).
  firm_category            text,
  activity_code            text NOT NULL REFERENCES hsdg.timesheet_activity_codes (code),
  minutes                  integer NOT NULL CHECK (minutes BETWEEN 15 AND 720 AND minutes % 15 = 0),
  location                 text NOT NULL CHECK (location IN ('office', 'home', 'client_office')),
  note                     text CHECK (note IS NULL OR length(note) <= 1000),
  derived_class            text NOT NULL CHECK (derived_class IN ('billable', 'chargeable', 'non_chargeable')),
  billing_class            text NOT NULL CHECK (billing_class IN ('billable', 'chargeable', 'non_chargeable')),
  written_off              boolean NOT NULL DEFAULT false,
  write_off_reason         text,
  status                   text NOT NULL DEFAULT 'draft'
                             CHECK (status IN ('draft', 'submitted', 'approved', 'returned')),
  approver_employee_id     uuid REFERENCES hsdg.employees (id) ON DELETE SET NULL,
  submitted_at             timestamptz,
  reviewed_by_employee_id  uuid REFERENCES hsdg.employees (id) ON DELETE SET NULL,
  reviewed_at              timestamptz,
  reviewer_comment         text CHECK (reviewer_comment IS NULL OR length(reviewer_comment) <= 1000),
  -- Times it came back (the scorecard's return rate).
  return_count             integer NOT NULL DEFAULT 0 CHECK (return_count >= 0),
  -- manual: typed; clock: a task clock's time taken in; adopted: logged before the sheet.
  source                   text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'clock', 'adopted')),
  time_entry_id            uuid UNIQUE REFERENCES hsdg.engagement_time_entries (id) ON DELETE CASCADE,
  internal_entry_id        uuid UNIQUE REFERENCES hsdg.internal_time_entries (id) ON DELETE CASCADE,
  -- Not on the team when logged (the manager was told).
  unplanned                boolean NOT NULL DEFAULT false,
  -- Work on a holiday or a leave day (compensatory off).
  comp_off                 boolean NOT NULL DEFAULT false,
  version                  integer NOT NULL DEFAULT 1,
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT timesheet_lines_engagement_shape CHECK (
    (line_kind = 'engagement' AND engagement_id IS NOT NULL AND one_time_task_id IS NULL
       AND time_entry_id IS NOT NULL AND internal_entry_id IS NULL)
    OR (line_kind = 'one_time' AND engagement_id IS NULL AND task_id IS NULL
       AND internal_entry_id IS NOT NULL AND time_entry_id IS NULL
       AND (one_time_task_id IS NOT NULL OR firm_category IS NOT NULL))),
  CONSTRAINT timesheet_lines_write_off CHECK (
    NOT written_off
    OR (billing_class = 'non_chargeable' AND length(btrim(coalesce(write_off_reason, ''))) >= 5)),
  CONSTRAINT timesheet_lines_returned_comment CHECK (
    status <> 'returned' OR length(btrim(coalesce(reviewer_comment, ''))) >= 3),
  CONSTRAINT timesheet_lines_reviewed CHECK (
    status NOT IN ('approved', 'returned') OR reviewed_at IS NOT NULL)
);
CREATE INDEX timesheet_lines_day_idx ON hsdg.timesheet_lines (day_id);
CREATE INDEX timesheet_lines_employee_idx ON hsdg.timesheet_lines (employee_id, work_day);
CREATE INDEX timesheet_lines_engagement_idx ON hsdg.timesheet_lines (engagement_id) WHERE engagement_id IS NOT NULL;
CREATE INDEX timesheet_lines_task_idx ON hsdg.timesheet_lines (task_id) WHERE task_id IS NOT NULL;
CREATE INDEX timesheet_lines_approver_idx ON hsdg.timesheet_lines (approver_employee_id)
  WHERE status = 'submitted';
CREATE TRIGGER timesheet_lines_set_updated_at BEFORE UPDATE ON hsdg.timesheet_lines
  FOR EACH ROW EXECUTE FUNCTION hsdg.set_updated_at();

CREATE TABLE hsdg.timesheet_reopen_requests (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id             uuid NOT NULL REFERENCES hsdg.employees (id) ON DELETE CASCADE,
  work_day                date NOT NULL,
  reason                  text NOT NULL CHECK (length(btrim(reason)) BETWEEN 10 AND 500),
  status                  text NOT NULL DEFAULT 'pending'
                            CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
  decided_by_employee_id  uuid REFERENCES hsdg.employees (id) ON DELETE SET NULL,
  decided_at              timestamptz,
  decision_note           text CHECK (decision_note IS NULL OR length(decision_note) <= 500),
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT timesheet_reopen_decided CHECK (
    status NOT IN ('approved', 'rejected') OR (decided_at IS NOT NULL AND decided_by_employee_id IS NOT NULL))
);
CREATE UNIQUE INDEX timesheet_reopen_one_pending ON hsdg.timesheet_reopen_requests (employee_id, work_day)
  WHERE status = 'pending';
CREATE TRIGGER timesheet_reopen_requests_set_updated_at BEFORE UPDATE ON hsdg.timesheet_reopen_requests
  FOR EACH ROW EXECUTE FUNCTION hsdg.set_updated_at();

CREATE TABLE hsdg.timesheet_reminders (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id  uuid NOT NULL REFERENCES hsdg.employees (id) ON DELETE CASCADE,
  kind         text NOT NULL CHECK (kind IN ('daily', 'next_day', 'weekly', 'manager_digest',
                 'escalation', 'partner_digest', 'approval_pending', 'budget', 'unplanned')),
  -- The day, week or object it was about (dedup key within the kind).
  period_key   text NOT NULL CHECK (length(period_key) BETWEEN 1 AND 200),
  channel      text NOT NULL,
  detail       jsonb,
  sent_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT timesheet_reminders_once UNIQUE (employee_id, kind, period_key)
);
CREATE INDEX timesheet_reminders_sent_idx ON hsdg.timesheet_reminders (sent_at DESC);

CREATE TABLE hsdg.timesheet_ratings (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id            uuid NOT NULL REFERENCES hsdg.employees (id) ON DELETE CASCADE,
  month                  text NOT NULL CHECK (month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  rating                 smallint NOT NULL CHECK (rating BETWEEN 1 AND 5),
  note                   text CHECK (note IS NULL OR length(note) <= 500),
  rated_by_employee_id   uuid REFERENCES hsdg.employees (id) ON DELETE SET NULL,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT timesheet_ratings_one UNIQUE (employee_id, month)
);
CREATE TRIGGER timesheet_ratings_set_updated_at BEFORE UPDATE ON hsdg.timesheet_ratings
  FOR EACH ROW EXECUTE FUNCTION hsdg.set_updated_at();

-- ── Who sees what ──────────────────────────────────────────────────────────

-- Partners, the Managing Partner and the administrator see every timesheet.
CREATE FUNCTION hsdg.ctx_reads_timesheets() RETURNS boolean
  LANGUAGE sql STABLE SET search_path = hsdg, pg_temp AS $$
  SELECT hsdg.ctx_reads_people() OR hsdg.ctx_role() IN ('system', 'partner', 'managing_partner', 'admin')
      OR hsdg.ctx_has_role('partner')
$$;
REVOKE ALL ON FUNCTION hsdg.ctx_reads_timesheets() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION hsdg.ctx_reads_timesheets() TO hsdg_app;

-- Approves at least one line of the day (read without RLS: lines' own policy reads days).
CREATE FUNCTION hsdg.ctx_approves_day(p_day_id uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = hsdg, pg_temp AS $$
  SELECT hsdg.ctx_employee_id() IS NOT NULL AND EXISTS (
    SELECT 1 FROM hsdg.timesheet_lines l
     WHERE l.day_id = p_day_id AND l.approver_employee_id = hsdg.ctx_employee_id())
$$;
REVOKE ALL ON FUNCTION hsdg.ctx_approves_day(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION hsdg.ctx_approves_day(uuid) TO hsdg_app;

REVOKE ALL ON hsdg.timesheet_settings, hsdg.timesheet_activity_codes, hsdg.one_time_tasks,
  hsdg.timesheet_days, hsdg.timesheet_lines, hsdg.timesheet_reopen_requests,
  hsdg.timesheet_reminders, hsdg.timesheet_ratings FROM PUBLIC;
GRANT SELECT, UPDATE ON hsdg.timesheet_settings TO hsdg_app;
GRANT SELECT, INSERT, UPDATE ON hsdg.timesheet_activity_codes TO hsdg_app;
GRANT SELECT, INSERT, UPDATE ON hsdg.one_time_tasks TO hsdg_app;
GRANT SELECT, INSERT, UPDATE ON hsdg.timesheet_days TO hsdg_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON hsdg.timesheet_lines TO hsdg_app;
GRANT SELECT, INSERT, UPDATE ON hsdg.timesheet_reopen_requests TO hsdg_app;
GRANT SELECT, INSERT ON hsdg.timesheet_reminders TO hsdg_app;
GRANT SELECT, INSERT, UPDATE ON hsdg.timesheet_ratings TO hsdg_app;

ALTER TABLE hsdg.timesheet_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE hsdg.timesheet_settings FORCE ROW LEVEL SECURITY;
ALTER TABLE hsdg.timesheet_activity_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE hsdg.timesheet_activity_codes FORCE ROW LEVEL SECURITY;
ALTER TABLE hsdg.one_time_tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE hsdg.one_time_tasks FORCE ROW LEVEL SECURITY;
ALTER TABLE hsdg.timesheet_days ENABLE ROW LEVEL SECURITY;
ALTER TABLE hsdg.timesheet_days FORCE ROW LEVEL SECURITY;
ALTER TABLE hsdg.timesheet_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE hsdg.timesheet_lines FORCE ROW LEVEL SECURITY;
ALTER TABLE hsdg.timesheet_reopen_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE hsdg.timesheet_reopen_requests FORCE ROW LEVEL SECURITY;
ALTER TABLE hsdg.timesheet_reminders ENABLE ROW LEVEL SECURITY;
ALTER TABLE hsdg.timesheet_reminders FORCE ROW LEVEL SECURITY;
ALTER TABLE hsdg.timesheet_ratings ENABLE ROW LEVEL SECURITY;
ALTER TABLE hsdg.timesheet_ratings FORCE ROW LEVEL SECURITY;

-- The definer functions below (owner, under FORCE) read lines and settings.
CREATE POLICY timesheet_lines_definer_read ON hsdg.timesheet_lines FOR SELECT TO hsdg_migrator
  USING (true);
CREATE POLICY timesheet_settings_definer_read ON hsdg.timesheet_settings FOR SELECT TO hsdg_migrator
  USING (true);

-- Settings and activities: everyone reads; HR, the Managing Partner and the administrator keep them.
CREATE POLICY timesheet_settings_select ON hsdg.timesheet_settings FOR SELECT TO hsdg_app
  USING (hsdg.ctx_role() IS NOT NULL);
CREATE POLICY timesheet_settings_update ON hsdg.timesheet_settings FOR UPDATE TO hsdg_app
  USING (hsdg.ctx_reads_people()) WITH CHECK (hsdg.ctx_reads_people());
CREATE POLICY timesheet_activity_codes_select ON hsdg.timesheet_activity_codes FOR SELECT TO hsdg_app
  USING (hsdg.ctx_role() IS NOT NULL);
CREATE POLICY timesheet_activity_codes_insert ON hsdg.timesheet_activity_codes FOR INSERT TO hsdg_app
  WITH CHECK (hsdg.ctx_reads_people());
CREATE POLICY timesheet_activity_codes_update ON hsdg.timesheet_activity_codes FOR UPDATE TO hsdg_app
  USING (hsdg.ctx_reads_people()) WITH CHECK (hsdg.ctx_reads_people());

-- One-time tasks: yours; your tree's; the ones you approve; partners / HR all.
CREATE POLICY one_time_tasks_select ON hsdg.one_time_tasks FOR SELECT TO hsdg_app
  USING (employee_id = ANY ((SELECT hsdg.ctx_subtree())::uuid[])
         OR approver_employee_id = hsdg.ctx_employee_id() OR hsdg.ctx_reads_timesheets());
CREATE POLICY one_time_tasks_insert ON hsdg.one_time_tasks FOR INSERT TO hsdg_app
  WITH CHECK (employee_id = hsdg.ctx_employee_id());
CREATE POLICY one_time_tasks_update ON hsdg.one_time_tasks FOR UPDATE TO hsdg_app
  USING (employee_id = hsdg.ctx_employee_id()) WITH CHECK (employee_id = hsdg.ctx_employee_id());

-- Days: yours, your tree's, a day you approve a line of, partners / HR all.
CREATE POLICY timesheet_days_select ON hsdg.timesheet_days FOR SELECT TO hsdg_app
  USING (employee_id = ANY ((SELECT hsdg.ctx_subtree())::uuid[])
         OR hsdg.ctx_reads_timesheets() OR hsdg.ctx_approves_day(id));
CREATE POLICY timesheet_days_insert ON hsdg.timesheet_days FOR INSERT TO hsdg_app
  WITH CHECK (employee_id = hsdg.ctx_employee_id() OR hsdg.ctx_is_firmwide()
              OR hsdg.ctx_reads_timesheets());
CREATE POLICY timesheet_days_update ON hsdg.timesheet_days FOR UPDATE TO hsdg_app
  USING (employee_id = hsdg.ctx_employee_id() OR hsdg.ctx_approves_day(id)
         OR hsdg.ctx_reads_timesheets())
  WITH CHECK (employee_id = hsdg.ctx_employee_id() OR hsdg.ctx_approves_day(id)
              OR hsdg.ctx_reads_timesheets());

-- Lines: yours; your tree's; the ones you approve; partners / HR all. You add,
-- change and take out your own; the approver (or a partner) reviews.
CREATE POLICY timesheet_lines_select ON hsdg.timesheet_lines FOR SELECT TO hsdg_app
  USING (employee_id = ANY ((SELECT hsdg.ctx_subtree())::uuid[])
         OR approver_employee_id = hsdg.ctx_employee_id() OR hsdg.ctx_reads_timesheets());
CREATE POLICY timesheet_lines_insert ON hsdg.timesheet_lines FOR INSERT TO hsdg_app
  WITH CHECK (employee_id = hsdg.ctx_employee_id());
CREATE POLICY timesheet_lines_update ON hsdg.timesheet_lines FOR UPDATE TO hsdg_app
  USING (employee_id = hsdg.ctx_employee_id() OR approver_employee_id = hsdg.ctx_employee_id()
         OR hsdg.ctx_reads_timesheets())
  WITH CHECK (employee_id = hsdg.ctx_employee_id() OR approver_employee_id = hsdg.ctx_employee_id()
              OR hsdg.ctx_reads_timesheets());
CREATE POLICY timesheet_lines_delete ON hsdg.timesheet_lines FOR DELETE TO hsdg_app
  USING (employee_id = hsdg.ctx_employee_id() AND status IN ('draft', 'returned'));

CREATE POLICY timesheet_reopen_select ON hsdg.timesheet_reopen_requests FOR SELECT TO hsdg_app
  USING (employee_id = ANY ((SELECT hsdg.ctx_subtree())::uuid[]) OR hsdg.ctx_reads_timesheets());
CREATE POLICY timesheet_reopen_insert ON hsdg.timesheet_reopen_requests FOR INSERT TO hsdg_app
  WITH CHECK (employee_id = hsdg.ctx_employee_id() AND status = 'pending' AND decided_at IS NULL);
CREATE POLICY timesheet_reopen_update ON hsdg.timesheet_reopen_requests FOR UPDATE TO hsdg_app
  USING (employee_id = hsdg.ctx_employee_id() OR hsdg.ctx_reads_timesheets())
  WITH CHECK ((employee_id = hsdg.ctx_employee_id() AND status IN ('pending', 'cancelled'))
              OR (employee_id <> hsdg.ctx_employee_id() AND hsdg.ctx_reads_timesheets()));

CREATE POLICY timesheet_reminders_select ON hsdg.timesheet_reminders FOR SELECT TO hsdg_app
  USING (employee_id = ANY ((SELECT hsdg.ctx_subtree())::uuid[]) OR hsdg.ctx_reads_timesheets());
-- A log: anyone signed in writes the row for what their action sent (a budget alert to the manager…).
CREATE POLICY timesheet_reminders_insert ON hsdg.timesheet_reminders FOR INSERT TO hsdg_app
  WITH CHECK (hsdg.ctx_role() IS NOT NULL);

CREATE POLICY timesheet_ratings_select ON hsdg.timesheet_ratings FOR SELECT TO hsdg_app
  USING (employee_id = ANY ((SELECT hsdg.ctx_subtree())::uuid[]) OR hsdg.ctx_reads_timesheets());
CREATE POLICY timesheet_ratings_insert ON hsdg.timesheet_ratings FOR INSERT TO hsdg_app
  WITH CHECK (employee_id <> hsdg.ctx_employee_id()
              AND (employee_id = ANY ((SELECT hsdg.ctx_subtree())::uuid[]) OR hsdg.ctx_reads_timesheets()));
CREATE POLICY timesheet_ratings_update ON hsdg.timesheet_ratings FOR UPDATE TO hsdg_app
  USING (employee_id <> hsdg.ctx_employee_id()
         AND (employee_id = ANY ((SELECT hsdg.ctx_subtree())::uuid[]) OR hsdg.ctx_reads_timesheets()))
  WITH CHECK (employee_id <> hsdg.ctx_employee_id());

-- ── Nobody reviews their own time ──────────────────────────────────────────
-- The policies let a person write their own lines and days (they keep them);
-- these say what they may change. Their own line moves draft/returned →
-- submitted, or straight to approved only when nobody else approves it; the
-- approver, a write-off and the review stay with someone else. Someone else
-- changes only the review of a line, never the work on it. Definer-run
-- writes (current_user is not the app) pass.
CREATE FUNCTION hsdg.timesheet_lines_guard() RETURNS trigger
  LANGUAGE plpgsql SET search_path = hsdg, pg_temp AS $$
DECLARE
  me uuid := hsdg.ctx_employee_id();
  needs_ot boolean;
BEGIN
  IF current_user <> 'hsdg_app' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'draft' AND NEW.source <> 'adopted' THEN
      RAISE EXCEPTION 'A new line starts as a draft.' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;
  IF me IS NOT NULL AND me = NEW.employee_id THEN
    IF NEW.approver_employee_id IS DISTINCT FROM OLD.approver_employee_id
       OR NEW.reviewed_by_employee_id IS DISTINCT FROM OLD.reviewed_by_employee_id
       OR NEW.return_count <> OLD.return_count
       OR (NEW.written_off AND NOT OLD.written_off)
       OR (NOT NEW.written_off AND NEW.billing_class <> NEW.derived_class) THEN
      RAISE EXCEPTION 'You cannot review your own timesheet.' USING ERRCODE = '42501';
    END IF;
    IF NEW.status IS DISTINCT FROM OLD.status THEN
      SELECT one_time_needs_approval INTO needs_ot FROM hsdg.timesheet_settings LIMIT 1;
      IF NOT (OLD.status IN ('draft', 'returned')
              AND (NEW.status = 'submitted'
                   OR (NEW.status = 'approved'
                       AND (NEW.approver_employee_id IS NULL
                            OR (NEW.line_kind = 'one_time' AND NOT coalesce(needs_ot, true)))))) THEN
        RAISE EXCEPTION 'You cannot review your own timesheet.' USING ERRCODE = '42501';
      END IF;
    END IF;
  ELSE
    IF NEW.minutes <> OLD.minutes OR NEW.note IS DISTINCT FROM OLD.note
       OR NEW.activity_code <> OLD.activity_code OR NEW.location <> OLD.location
       OR NEW.engagement_id IS DISTINCT FROM OLD.engagement_id
       OR NEW.task_id IS DISTINCT FROM OLD.task_id
       OR NEW.one_time_task_id IS DISTINCT FROM OLD.one_time_task_id
       OR NEW.derived_class <> OLD.derived_class
       OR NEW.approver_employee_id IS DISTINCT FROM OLD.approver_employee_id
       OR NEW.employee_id <> OLD.employee_id OR NEW.day_id <> OLD.day_id
       OR NEW.time_entry_id IS DISTINCT FROM OLD.time_entry_id
       OR NEW.internal_entry_id IS DISTINCT FROM OLD.internal_entry_id THEN
      RAISE EXCEPTION 'Only the person changes the work on their timesheet; you review it.'
        USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER timesheet_lines_guard BEFORE INSERT OR UPDATE ON hsdg.timesheet_lines
  FOR EACH ROW EXECUTE FUNCTION hsdg.timesheet_lines_guard();

-- A person's own day: the lock and the reopening are not theirs to change.
CREATE FUNCTION hsdg.timesheet_days_guard() RETURNS trigger
  LANGUAGE plpgsql SET search_path = hsdg, pg_temp AS $$
BEGIN
  IF current_user = 'hsdg_app' AND hsdg.ctx_employee_id() = NEW.employee_id
     AND (NEW.locked_at IS DISTINCT FROM OLD.locked_at
          OR NEW.reopened_at IS DISTINCT FROM OLD.reopened_at
          OR NEW.reopen_count <> OLD.reopen_count
          OR (OLD.not_filed AND OLD.locked_at IS NOT NULL AND NOT NEW.not_filed AND NEW.locked_at IS NOT NULL)) THEN
    RAISE EXCEPTION 'A locked day is reopened by a partner.' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER timesheet_days_guard BEFORE UPDATE ON hsdg.timesheet_days
  FOR EACH ROW EXECUTE FUNCTION hsdg.timesheet_days_guard();

-- ── The line's time row follows its review ─────────────────────────────────

-- The sync below writes another person's row (the approver approving).
CREATE POLICY engagement_time_entries_timesheet_sync ON hsdg.engagement_time_entries
  FOR ALL TO hsdg_migrator
  USING (current_setting('hsdg.timesheet_sync', true) = 'on')
  WITH CHECK (current_setting('hsdg.timesheet_sync', true) = 'on');

-- Billable only once approved (when the firm bills approved time only);
-- chargeable and non-chargeable time is never billable.
CREATE FUNCTION hsdg.timesheet_line_sync_entry() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = hsdg, pg_temp AS $$
DECLARE
  approved_only boolean;
  want boolean;
BEGIN
  IF NEW.time_entry_id IS NULL THEN
    RETURN NEW;
  END IF;
  SELECT bill_approved_only INTO approved_only FROM hsdg.timesheet_settings LIMIT 1;
  want := NEW.billing_class = 'billable'
          AND (NEW.status = 'approved' OR NOT coalesce(approved_only, true));
  PERFORM set_config('hsdg.timesheet_sync', 'on', true);
  UPDATE hsdg.engagement_time_entries SET is_billable = want
   WHERE id = NEW.time_entry_id AND is_billable IS DISTINCT FROM want;
  PERFORM set_config('hsdg.timesheet_sync', '', true);
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  PERFORM set_config('hsdg.timesheet_sync', '', true);
  RAISE;
END $$;
REVOKE ALL ON FUNCTION hsdg.timesheet_line_sync_entry() FROM PUBLIC;
CREATE TRIGGER timesheet_lines_sync_entry
  AFTER INSERT OR UPDATE OF status, billing_class, time_entry_id ON hsdg.timesheet_lines
  FOR EACH ROW EXECUTE FUNCTION hsdg.timesheet_line_sync_entry();

-- Your own manual row behind a draft or returned line comes out with it, any day.
CREATE POLICY time_entries_delete_timesheet_line ON hsdg.engagement_time_entries
  FOR DELETE TO hsdg_app
  USING (employee_id = hsdg.ctx_employee_id() AND source = 'manual' AND adjusts_entry_id IS NULL
         AND EXISTS (SELECT 1 FROM hsdg.timesheet_lines l
                      WHERE l.time_entry_id = engagement_time_entries.id
                        AND l.status IN ('draft', 'returned')));

-- ── Budgets: an engagement's leads set them ───────────────────────────────

CREATE FUNCTION hsdg.timesheet_set_budget(p_engagement_id uuid, p_task_id uuid, p_minutes integer,
                                          p_activity_code text, p_set_activity boolean)
  RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = hsdg, pg_temp AS $$
DECLARE
  eng uuid := p_engagement_id;
BEGIN
  IF p_task_id IS NOT NULL THEN
    SELECT t.engagement_id INTO eng FROM hsdg.tasks t WHERE t.id = p_task_id;
    IF eng IS NULL OR (p_engagement_id IS NOT NULL AND eng <> p_engagement_id) THEN
      RAISE EXCEPTION 'That task is not on this engagement.' USING ERRCODE = '22023';
    END IF;
  END IF;
  IF eng IS NULL OR NOT (hsdg.is_engagement_lead(eng) OR hsdg.ctx_reads_timesheets()) THEN
    RAISE EXCEPTION 'Only the engagement''s partner or manager sets its budgets.'
      USING ERRCODE = '42501';
  END IF;
  IF p_task_id IS NULL THEN
    UPDATE hsdg.engagements SET budget_minutes = p_minutes WHERE id = eng;
  ELSE
    UPDATE hsdg.tasks
       SET budget_minutes = p_minutes,
           activity_code = CASE WHEN p_set_activity THEN p_activity_code ELSE activity_code END
     WHERE id = p_task_id;
  END IF;
END $$;
REVOKE ALL ON FUNCTION hsdg.timesheet_set_budget(uuid, uuid, integer, text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION hsdg.timesheet_set_budget(uuid, uuid, integer, text, boolean) TO hsdg_app;

-- Everyone's hours on tasks and engagements the caller can see (budgets):
-- approved, and still in review or draft. Returned lines are not counted.
CREATE FUNCTION hsdg.timesheet_budget_use(p_task_ids uuid[], p_engagement_ids uuid[])
  RETURNS TABLE (kind text, id uuid, approved_minutes bigint, pending_minutes bigint)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = hsdg, pg_temp AS $$
  SELECT 'task', l.task_id,
         COALESCE(sum(l.minutes) FILTER (WHERE l.status = 'approved'), 0)::bigint,
         COALESCE(sum(l.minutes) FILTER (WHERE l.status IN ('draft', 'submitted')), 0)::bigint
    FROM hsdg.timesheet_lines l
   WHERE l.task_id = ANY (coalesce(p_task_ids, '{}')) AND hsdg.is_engagement_member(l.engagement_id)
   GROUP BY l.task_id
  UNION ALL
  SELECT 'engagement', l.engagement_id,
         COALESCE(sum(l.minutes) FILTER (WHERE l.status = 'approved'), 0)::bigint,
         COALESCE(sum(l.minutes) FILTER (WHERE l.status IN ('draft', 'submitted')), 0)::bigint
    FROM hsdg.timesheet_lines l
   WHERE l.engagement_id = ANY (coalesce(p_engagement_ids, '{}'))
     AND hsdg.is_engagement_member(l.engagement_id)
   GROUP BY l.engagement_id
$$;
REVOKE ALL ON FUNCTION hsdg.timesheet_budget_use(uuid[], uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION hsdg.timesheet_budget_use(uuid[], uuid[]) TO hsdg_app;

-- Staff names, for lines read across offices (the staff list is no secret).
CREATE FUNCTION hsdg.ts_name(p_id uuid) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = hsdg, pg_temp AS $$
  SELECT full_name FROM hsdg.employees WHERE id = p_id AND hsdg.ctx_role() IS NOT NULL
$$;
REVOKE ALL ON FUNCTION hsdg.ts_name(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION hsdg.ts_name(uuid) TO hsdg_app;

-- The people whose timesheets the caller reads: partners / HR everyone; else
-- their reporting tree and whoever's lines they approve. p_ids null: all of them.
CREATE FUNCTION hsdg.timesheet_people(p_ids uuid[])
  RETURNS TABLE (id uuid, full_name text, employee_code text, grade_id uuid, grade_slug text,
                 grade_name text, office_id uuid, office_code text, reports_to_id uuid,
                 reports_to_name text, date_of_joining date, date_of_exit date,
                 employment_status text, has_login boolean)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = hsdg, pg_temp AS $$
  SELECT e.id, e.full_name, e.employee_code, e.grade_id, g.slug, g.name, e.primary_office_id,
         o.code, e.reports_to_id, m.full_name, e.date_of_joining, e.date_of_exit,
         e.employment_status, e.user_id IS NOT NULL
    FROM hsdg.employees e
    LEFT JOIN hsdg.grades g ON g.id = e.grade_id
    LEFT JOIN hsdg.offices o ON o.id = e.primary_office_id
    LEFT JOIN hsdg.employees m ON m.id = e.reports_to_id
   WHERE e.deleted_at IS NULL
     AND (p_ids IS NULL OR e.id = ANY (p_ids))
     AND (hsdg.ctx_reads_timesheets()
          OR e.id = ANY (hsdg.ctx_subtree())
          OR (hsdg.ctx_employee_id() IS NOT NULL AND EXISTS (
                SELECT 1 FROM hsdg.timesheet_lines l
                 WHERE l.employee_id = e.id AND l.approver_employee_id = hsdg.ctx_employee_id())))
$$;
REVOKE ALL ON FUNCTION hsdg.timesheet_people(uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION hsdg.timesheet_people(uuid[]) TO hsdg_app;

-- Who decides reopen requests: the partners (partner grade, still with the firm).
CREATE FUNCTION hsdg.timesheet_partners()
  RETURNS TABLE (id uuid, full_name text, office_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = hsdg, pg_temp AS $$
  SELECT e.id, e.full_name, e.primary_office_id
    FROM hsdg.employees e
    JOIN hsdg.grades g ON g.id = e.grade_id AND g.is_partner_grade
   WHERE e.deleted_at IS NULL AND e.employment_status <> 'exited'
     AND hsdg.ctx_role() IS NOT NULL
$$;
REVOKE ALL ON FUNCTION hsdg.timesheet_partners() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION hsdg.timesheet_partners() TO hsdg_app;

-- ── Notifications ──────────────────────────────────────────────────────────

DO $$
DECLARE
  added text[] := ARRAY['timesheet_reminder', 'timesheet_to_approve', 'timesheet_returned',
                        'timesheet_reopen_requested', 'timesheet_reopen_decided',
                        'timesheet_budget_alert', 'timesheet_unplanned_member',
                        'timesheet_team_digest'];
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

DELETE FROM hsdg.notifications WHERE type LIKE 'timesheet\_%';
DO $$
DECLARE
  types text[] := hsdg.notification_types_now();
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['timesheet_reminder', 'timesheet_to_approve', 'timesheet_returned',
                           'timesheet_reopen_requested', 'timesheet_reopen_decided',
                           'timesheet_budget_alert', 'timesheet_unplanned_member',
                           'timesheet_team_digest'] LOOP
    types := array_remove(types, t);
  END LOOP;
  IF coalesce(array_length(types, 1), 0) < 10 THEN
    RAISE EXCEPTION 'could not read the notification type list: %', types;
  END IF;
  ALTER TABLE hsdg.notifications DROP CONSTRAINT notifications_type_check;
  EXECUTE format('ALTER TABLE hsdg.notifications ADD CONSTRAINT notifications_type_check CHECK (type = ANY (%L::text[]))', types);
END;
$$;

DROP FUNCTION IF EXISTS hsdg.timesheet_partners();
DROP FUNCTION IF EXISTS hsdg.timesheet_people(uuid[]);
DROP FUNCTION IF EXISTS hsdg.ts_name(uuid);
DROP FUNCTION IF EXISTS hsdg.timesheet_budget_use(uuid[], uuid[]);
DROP FUNCTION IF EXISTS hsdg.timesheet_set_budget(uuid, uuid, integer, text, boolean);
DROP POLICY IF EXISTS time_entries_delete_timesheet_line ON hsdg.engagement_time_entries;
DROP TRIGGER IF EXISTS timesheet_days_guard ON hsdg.timesheet_days;
DROP FUNCTION IF EXISTS hsdg.timesheet_days_guard();
DROP TRIGGER IF EXISTS timesheet_lines_guard ON hsdg.timesheet_lines;
DROP FUNCTION IF EXISTS hsdg.timesheet_lines_guard();
DROP TRIGGER IF EXISTS timesheet_lines_sync_entry ON hsdg.timesheet_lines;
DROP FUNCTION IF EXISTS hsdg.timesheet_line_sync_entry();
DROP POLICY IF EXISTS engagement_time_entries_timesheet_sync ON hsdg.engagement_time_entries;
DROP TABLE IF EXISTS hsdg.timesheet_ratings;
DROP TABLE IF EXISTS hsdg.timesheet_reminders;
DROP TABLE IF EXISTS hsdg.timesheet_reopen_requests;
DROP TABLE IF EXISTS hsdg.timesheet_lines;
DROP TABLE IF EXISTS hsdg.timesheet_days;
DROP TABLE IF EXISTS hsdg.one_time_tasks;
DROP FUNCTION IF EXISTS hsdg.ctx_approves_day(uuid);
DROP FUNCTION IF EXISTS hsdg.ctx_reads_timesheets();
ALTER TABLE hsdg.tasks DROP COLUMN IF EXISTS activity_code, DROP COLUMN IF EXISTS budget_minutes;
ALTER TABLE hsdg.engagements DROP COLUMN IF EXISTS budget_minutes;
DROP TABLE IF EXISTS hsdg.timesheet_activity_codes;
DROP TABLE IF EXISTS hsdg.timesheet_settings;
