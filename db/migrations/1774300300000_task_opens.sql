-- ─────────────────────────────────────────────────────────────────────────
-- Change list 12: a task given to someone shows "New" until they open it
--
-- One row per (task, person): when that person last opened the task. A task
-- is new for its holder while someone else gave it to them and they have not
-- opened it since it was given (tasks.assigned_at). Re-giving it makes it new
-- again with no trigger on hsdg.tasks. Each person reads and writes only
-- their own rows.
-- ─────────────────────────────────────────────────────────────────────────

-- Up Migration

CREATE TABLE hsdg.task_opens (
  task_id     uuid NOT NULL REFERENCES hsdg.tasks (id) ON DELETE CASCADE,
  employee_id uuid NOT NULL REFERENCES hsdg.employees (id) ON DELETE CASCADE,
  opened_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (task_id, employee_id)
);
CREATE INDEX task_opens_employee_idx ON hsdg.task_opens (employee_id);

REVOKE ALL ON hsdg.task_opens FROM hsdg_app;
GRANT SELECT, INSERT, UPDATE ON hsdg.task_opens TO hsdg_app;

ALTER TABLE hsdg.task_opens ENABLE ROW LEVEL SECURITY;
ALTER TABLE hsdg.task_opens FORCE ROW LEVEL SECURITY;

CREATE POLICY task_opens_own ON hsdg.task_opens
  FOR ALL USING (employee_id = hsdg.ctx_employee_id())
  WITH CHECK (employee_id = hsdg.ctx_employee_id());

-- Work already held counts as opened, so nobody starts with a wall of "New".
ALTER TABLE hsdg.tasks NO FORCE ROW LEVEL SECURITY;
ALTER TABLE hsdg.task_opens NO FORCE ROW LEVEL SECURITY;
INSERT INTO hsdg.task_opens (task_id, employee_id, opened_at)
SELECT t.id, t.assigned_to_employee_id, now()
  FROM hsdg.tasks t
 WHERE t.assigned_to_employee_id IS NOT NULL
   AND t.status NOT IN ('done', 'cancelled')
ON CONFLICT DO NOTHING;
ALTER TABLE hsdg.task_opens FORCE ROW LEVEL SECURITY;
ALTER TABLE hsdg.tasks FORCE ROW LEVEL SECURITY;

-- Down Migration

DROP TABLE IF EXISTS hsdg.task_opens;
