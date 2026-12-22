-- ─────────────────────────────────────────────────────────────────────────
-- Sign-in by approval · no password: a person asks to sign in, and an
-- administrator lets them in with one click.
--
-- approval_sign_in  — who may use it. No row, or enabled = false: they may
--                     not. An administrator switches it on per person; nobody
--                     has it to begin with. version goes up on every switch,
--                     and a session carries the version it was issued under, so
--                     switching it off ends their approved sessions for good
--                     (the row is kept: a deleted one would start again at 1
--                     and let an old session back in).
-- sign_in_requests  — one row per request. Only a SHA-256 of the 256-bit
--                     secret the asking browser holds is stored. device and ip
--                     are what the administrator judges the request by.
--                     'replaced': the person asked again; it can no longer be
--                     approved. At most one live request per person.
--
-- As with user_passwords, only the sign-in path (the reserved 'system'
-- context) reads or writes either table. A request that is no longer pending
-- clears its notifications.
-- ─────────────────────────────────────────────────────────────────────────

-- Up Migration

CREATE TABLE hsdg.approval_sign_in (
  user_id             uuid PRIMARY KEY REFERENCES hsdg.users (id) ON DELETE CASCADE,
  enabled             boolean NOT NULL,
  version             integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  changed_by_user_id  uuid REFERENCES hsdg.users (id) ON DELETE SET NULL,
  changed_at          timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE hsdg.sign_in_requests (
  id                  uuid PRIMARY KEY,
  user_id             uuid NOT NULL REFERENCES hsdg.users (id) ON DELETE CASCADE,
  approval_version    integer NOT NULL,
  secret_hash         text NOT NULL CHECK (secret_hash ~ '^[0-9a-f]{64}$'),
  status              text NOT NULL DEFAULT 'pending'
                      CHECK (status IN ('pending', 'approved', 'denied', 'expired', 'used', 'replaced')),
  device              text,
  ip                  text,
  requested_at        timestamptz NOT NULL DEFAULT now(),
  expires_at          timestamptz NOT NULL,
  decided_by_user_id  uuid REFERENCES hsdg.users (id) ON DELETE SET NULL,
  decided_at          timestamptz,
  used_at             timestamptz,
  CONSTRAINT sign_in_requests_decided_has_time
    CHECK (status NOT IN ('approved', 'denied', 'used') OR decided_at IS NOT NULL),
  CONSTRAINT sign_in_requests_used_has_time CHECK ((status = 'used') = (used_at IS NOT NULL))
);
CREATE UNIQUE INDEX one_live_sign_in_request_per_user
  ON hsdg.sign_in_requests (user_id) WHERE status IN ('pending', 'approved');
CREATE INDEX sign_in_requests_user_idx ON hsdg.sign_in_requests (user_id, requested_at);

ALTER TABLE hsdg.approval_sign_in ENABLE ROW LEVEL SECURITY;
ALTER TABLE hsdg.approval_sign_in FORCE  ROW LEVEL SECURITY;
CREATE POLICY approval_sign_in_system ON hsdg.approval_sign_in
  TO hsdg_app
  USING (hsdg.ctx_role() = 'system') WITH CHECK (hsdg.ctx_role() = 'system');
CREATE POLICY approval_sign_in_owner ON hsdg.approval_sign_in
  TO hsdg_migrator USING (true) WITH CHECK (true);
GRANT SELECT, INSERT, UPDATE ON hsdg.approval_sign_in TO hsdg_app;

ALTER TABLE hsdg.sign_in_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE hsdg.sign_in_requests FORCE  ROW LEVEL SECURITY;
CREATE POLICY sign_in_requests_system ON hsdg.sign_in_requests
  TO hsdg_app
  USING (hsdg.ctx_role() = 'system') WITH CHECK (hsdg.ctx_role() = 'system');
CREATE POLICY sign_in_requests_owner ON hsdg.sign_in_requests
  TO hsdg_migrator USING (true) WITH CHECK (true);
GRANT SELECT, INSERT, UPDATE, DELETE ON hsdg.sign_in_requests TO hsdg_app;

-- Answered, replaced or run out: the prompt in everyone's bell has nothing left to ask.
CREATE FUNCTION hsdg.sign_in_request_resolve_notifications() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = hsdg, pg_temp AS $$
BEGIN
  PERFORM hsdg.resolve_notifications('sign_in_request', ARRAY[NEW.id], ARRAY['sign_in_request']);
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION hsdg.sign_in_request_resolve_notifications() FROM PUBLIC;
CREATE TRIGGER sign_in_requests_resolve_notifications
  AFTER UPDATE OF status ON hsdg.sign_in_requests
  FOR EACH ROW WHEN (OLD.status = 'pending' AND NEW.status <> 'pending')
  EXECUTE FUNCTION hsdg.sign_in_request_resolve_notifications();

DO $$
DECLARE
  types text[] := hsdg.notification_types_now();
BEGIN
  IF coalesce(array_length(types, 1), 0) < 10 THEN
    RAISE EXCEPTION 'could not read the notification type list: %', types;
  END IF;
  types := array_remove(types, 'sign_in_request') || ARRAY['sign_in_request'];
  ALTER TABLE hsdg.notifications DROP CONSTRAINT notifications_type_check;
  EXECUTE format('ALTER TABLE hsdg.notifications ADD CONSTRAINT notifications_type_check CHECK (type = ANY (%L::text[]))', types);
END;
$$;

-- Down Migration

-- The table does not force row-level security, so its owner deletes these as is.
DELETE FROM hsdg.notifications WHERE type = 'sign_in_request';
DO $$
DECLARE
  types text[] := array_remove(hsdg.notification_types_now(), 'sign_in_request');
BEGIN
  IF coalesce(array_length(types, 1), 0) < 10 THEN
    RAISE EXCEPTION 'could not read the notification type list: %', types;
  END IF;
  ALTER TABLE hsdg.notifications DROP CONSTRAINT notifications_type_check;
  EXECUTE format('ALTER TABLE hsdg.notifications ADD CONSTRAINT notifications_type_check CHECK (type = ANY (%L::text[]))', types);
END;
$$;

DROP TABLE IF EXISTS hsdg.sign_in_requests;
DROP TABLE IF EXISTS hsdg.approval_sign_in;
DROP FUNCTION IF EXISTS hsdg.sign_in_request_resolve_notifications();
