-- ─────────────────────────────────────────────────────────────────────────
-- task_opens: the owner's merge / erase policies
--
-- WHY: every hsdg table under row security gives the owner (hsdg_migrator)
-- the "<table>_client_merge" policy its SECURITY DEFINER jobs run under
-- (client merge, erasing a person). task_opens (1774300300000) was added
-- without them; the client-merge e2e guard ("every table under row security
-- …") caught it. Same shape as 1774300100000_timesheet_owner_policies.
-- ─────────────────────────────────────────────────────────────────────────

-- Up Migration

CREATE POLICY task_opens_client_merge ON hsdg.task_opens FOR ALL TO hsdg_migrator
  USING (hsdg.merging_clients()) WITH CHECK (hsdg.merging_clients());
CREATE POLICY erase_person ON hsdg.task_opens FOR ALL TO hsdg_migrator
  USING (current_setting('hsdg.erasing_person', true) = 'on')
  WITH CHECK (current_setting('hsdg.erasing_person', true) = 'on');

-- Down Migration

DROP POLICY IF EXISTS task_opens_client_merge ON hsdg.task_opens;
DROP POLICY IF EXISTS erase_person ON hsdg.task_opens;
