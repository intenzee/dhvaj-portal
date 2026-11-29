-- ─────────────────────────────────────────────────────────────────────────
-- Timesheet: task templates by engagement type (ERP Timesheet design,
-- "Engagement task — template-driven per engagement type, editable by the
-- manager"; screen "Engagement setup with task templates and budgets").
--
--   · hsdg.timesheet_task_templates: a named list of tasks for a service
--     (Statutory Audit, GST, ROC / MCA…) — each with its usual activity, its
--     budget in minutes and when it falls due (days after the engagement
--     starts). HR, the Managing Partner and the administrator keep them;
--     everyone signed in reads them.
--   · The engagement's lead applies one: its tasks are added to the
--     engagement (the lead then edits them as any task).
--   · A few starting templates, for the services this firm has.
-- ─────────────────────────────────────────────────────────────────────────

-- Up Migration

CREATE TABLE hsdg.timesheet_task_templates (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  service_id              uuid REFERENCES hsdg.services (id) ON DELETE SET NULL,
  name                    text NOT NULL CHECK (length(btrim(name)) BETWEEN 3 AND 120),
  -- [{ "title", "activityCode", "budgetMinutes", "dueAfterDays" }], in order.
  items                   jsonb NOT NULL DEFAULT '[]'::jsonb
                            CHECK (jsonb_typeof(items) = 'array' AND jsonb_array_length(items) <= 100),
  active                  boolean NOT NULL DEFAULT true,
  updated_by_employee_id  uuid REFERENCES hsdg.employees (id) ON DELETE SET NULL,
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX timesheet_task_templates_name ON hsdg.timesheet_task_templates (lower(btrim(name)));
CREATE INDEX timesheet_task_templates_service_idx ON hsdg.timesheet_task_templates (service_id);
CREATE TRIGGER timesheet_task_templates_set_updated_at BEFORE UPDATE ON hsdg.timesheet_task_templates
  FOR EACH ROW EXECUTE FUNCTION hsdg.set_updated_at();

-- Starting templates (hours as minutes; due = days after the engagement starts),
-- before RLS is on; the services are read as the system.
SELECT set_config('hsdg.role', 'system', true);
INSERT INTO hsdg.timesheet_task_templates (service_id, name, items)
SELECT s.id, t.name, t.items::jsonb
  FROM (VALUES
    ('STAT_AUDIT', 'Statutory audit', '[
      {"title":"Planning and risk assessment","activityCode":"planning","budgetMinutes":960,"dueAfterDays":7},
      {"title":"Vouching and verification","activityCode":"fieldwork","budgetMinutes":2400,"dueAfterDays":30},
      {"title":"Audit documentation","activityCode":"documentation","budgetMinutes":720,"dueAfterDays":40},
      {"title":"Manager and partner review","activityCode":"review","budgetMinutes":600,"dueAfterDays":45},
      {"title":"Audit report and filing","activityCode":"filing","budgetMinutes":240,"dueAfterDays":50}
    ]'),
    ('STREAM_TAX_AUDIT', 'Tax audit (3CA / 3CB-3CD)', '[
      {"title":"Collect books and schedules","activityCode":"planning","budgetMinutes":240,"dueAfterDays":7},
      {"title":"Clause-wise verification","activityCode":"fieldwork","budgetMinutes":1200,"dueAfterDays":25},
      {"title":"Review of Form 3CD","activityCode":"review","budgetMinutes":360,"dueAfterDays":30},
      {"title":"Upload and UDIN","activityCode":"filing","budgetMinutes":120,"dueAfterDays":32}
    ]'),
    ('STREAM_GST', 'GST return month', '[
      {"title":"Collect sales and purchase data","activityCode":"fieldwork","budgetMinutes":120,"dueAfterDays":5},
      {"title":"GSTR-2B reconciliation","activityCode":"fieldwork","budgetMinutes":180,"dueAfterDays":9},
      {"title":"Prepare GSTR-1 and GSTR-3B","activityCode":"documentation","budgetMinutes":120,"dueAfterDays":10},
      {"title":"Review and file","activityCode":"filing","budgetMinutes":60,"dueAfterDays":19}
    ]'),
    ('STREAM_ROC', 'ROC annual filing', '[
      {"title":"Board and AGM documents","activityCode":"documentation","budgetMinutes":240,"dueAfterDays":10},
      {"title":"AOC-4","activityCode":"filing","budgetMinutes":180,"dueAfterDays":30},
      {"title":"MGT-7 / MGT-7A","activityCode":"filing","budgetMinutes":180,"dueAfterDays":60}
    ]'),
    ('STREAM_INCOME_TAX', 'Income tax return', '[
      {"title":"Collect documents and AIS / 26AS","activityCode":"fieldwork","budgetMinutes":120,"dueAfterDays":7},
      {"title":"Compute income and tax","activityCode":"documentation","budgetMinutes":240,"dueAfterDays":14},
      {"title":"Review","activityCode":"review","budgetMinutes":60,"dueAfterDays":16},
      {"title":"File and e-verify","activityCode":"filing","budgetMinutes":60,"dueAfterDays":18}
    ]'),
    ('INT_AUDIT', 'Internal audit cycle', '[
      {"title":"Scope and audit programme","activityCode":"planning","budgetMinutes":480,"dueAfterDays":5},
      {"title":"Process walkthroughs and testing","activityCode":"fieldwork","budgetMinutes":2400,"dueAfterDays":25},
      {"title":"Draft observations","activityCode":"documentation","budgetMinutes":480,"dueAfterDays":30},
      {"title":"Closing meeting and final report","activityCode":"client_meeting","budgetMinutes":240,"dueAfterDays":35}
    ]')
  ) AS t(code, name, items)
  JOIN hsdg.services s ON s.code = t.code;
SELECT set_config('hsdg.role', '', true);

REVOKE ALL ON hsdg.timesheet_task_templates FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON hsdg.timesheet_task_templates TO hsdg_app;
ALTER TABLE hsdg.timesheet_task_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE hsdg.timesheet_task_templates FORCE ROW LEVEL SECURITY;
CREATE POLICY timesheet_task_templates_select ON hsdg.timesheet_task_templates FOR SELECT TO hsdg_app
  USING (hsdg.ctx_role() IS NOT NULL);
CREATE POLICY timesheet_task_templates_insert ON hsdg.timesheet_task_templates FOR INSERT TO hsdg_app
  WITH CHECK (hsdg.ctx_reads_people());
CREATE POLICY timesheet_task_templates_update ON hsdg.timesheet_task_templates FOR UPDATE TO hsdg_app
  USING (hsdg.ctx_reads_people()) WITH CHECK (hsdg.ctx_reads_people());

-- Down Migration

DROP TABLE IF EXISTS hsdg.timesheet_task_templates;
