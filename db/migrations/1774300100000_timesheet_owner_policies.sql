-- ─────────────────────────────────────────────────────────────────────────
-- Timesheet tables: the owner's merge / erase policies
--
-- WHY: every hsdg table under row security gives the owner (hsdg_migrator)
-- the "<table>_client_merge" policy its SECURITY DEFINER jobs run under
-- (client merge, erasing a person). The timesheet tables (1774200000000 on)
-- were added without them, so those jobs would see none of their rows; the
-- client-merge e2e guard ("every table under row security …") caught it.
-- Same shape as 1774100160000_chat_attendance_owner_policies.
-- ─────────────────────────────────────────────────────────────────────────

-- Up Migration

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['one_time_tasks', 'timesheet_activity_codes', 'timesheet_days',
                           'timesheet_ratings', 'timesheet_reminders',
                           'timesheet_reopen_requests', 'timesheet_task_templates'] LOOP
    IF to_regclass('hsdg.' || t) IS NULL THEN
      CONTINUE;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies
                    WHERE schemaname = 'hsdg' AND tablename = t
                      AND policyname = t || '_client_merge') THEN
      EXECUTE format(
        'CREATE POLICY %I ON hsdg.%I FOR ALL TO hsdg_migrator
           USING (hsdg.merging_clients()) WITH CHECK (hsdg.merging_clients())',
        t || '_client_merge', t);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies
                    WHERE schemaname = 'hsdg' AND tablename = t
                      AND policyname = 'erase_person') THEN
      EXECUTE format(
        'CREATE POLICY erase_person ON hsdg.%I FOR ALL TO hsdg_migrator
           USING (current_setting(''hsdg.erasing_person'', true) = ''on'')
           WITH CHECK (current_setting(''hsdg.erasing_person'', true) = ''on'')', t);
    END IF;
  END LOOP;
END $$;

-- Down Migration

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['one_time_tasks', 'timesheet_activity_codes', 'timesheet_days',
                           'timesheet_ratings', 'timesheet_reminders',
                           'timesheet_reopen_requests', 'timesheet_task_templates'] LOOP
    IF to_regclass('hsdg.' || t) IS NULL THEN
      CONTINUE;
    END IF;
    EXECUTE format('DROP POLICY IF EXISTS %I ON hsdg.%I', t || '_client_merge', t);
    EXECUTE format('DROP POLICY IF EXISTS erase_person ON hsdg.%I', t);
  END LOOP;
END $$;
