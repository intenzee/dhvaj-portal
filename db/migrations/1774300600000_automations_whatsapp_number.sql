-- Up Migration
-- AU-04 — the client's WhatsApp number from a reminder's "no number" pop-up.
-- Whoever is on the client's team (or may already edit the client) can fill
-- an EMPTY or unusable contact phone, or add a contact when there is none.
-- A usable number is never overwritten here, and the firm's
-- assigned-clients-only check still applies.

CREATE POLICY entity_contacts_whatsapp_number ON hsdg.entity_contacts
  FOR ALL TO hsdg_migrator
  USING (current_setting('hsdg.whatsapp_number', true) = 'on')
  WITH CHECK (current_setting('hsdg.whatsapp_number', true) = 'on');

CREATE POLICY entities_whatsapp_number ON hsdg.entities
  FOR SELECT TO hsdg_migrator
  USING (current_setting('hsdg.whatsapp_number', true) = 'on');

CREATE FUNCTION hsdg.set_client_whatsapp(
  p_entity uuid, p_contact uuid, p_phone text, p_name text, p_primary boolean
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = hsdg, pg_temp AS $$
DECLARE
  v_home uuid;
  v_n int;
BEGIN
  PERFORM set_config('hsdg.whatsapp_number', 'on', true);
  SELECT home_office_id INTO v_home FROM hsdg.entities WHERE id = p_entity;
  IF NOT FOUND THEN
    PERFORM set_config('hsdg.whatsapp_number', 'off', true);
    RAISE EXCEPTION 'client not found' USING ERRCODE = 'P0002';
  END IF;
  IF hsdg.ctx_is_desk_only()
     OR NOT hsdg.ctx_may_edit_entity(p_entity)
     OR NOT (hsdg.ctx_on_entity_team(p_entity)
             OR hsdg.ctx_is_business_firmwide()
             OR v_home = hsdg.ctx_office_id()) THEN
    PERFORM set_config('hsdg.whatsapp_number', 'off', true);
    RAISE EXCEPTION 'may not edit this client' USING ERRCODE = '42501';
  END IF;
  IF p_contact IS NOT NULL THEN
    UPDATE hsdg.entity_contacts
       SET phone = p_phone
     WHERE id = p_contact AND entity_id = p_entity
       AND length(regexp_replace(coalesce(phone, ''), '\D', '', 'g')) < 10;
    GET DIAGNOSTICS v_n = ROW_COUNT;
  ELSE
    v_n := 0;
  END IF;
  IF v_n = 0 THEN
    INSERT INTO hsdg.entity_contacts (entity_id, full_name, phone, is_primary, is_signatory)
    VALUES (p_entity, p_name, p_phone, p_primary, false);
  END IF;
  PERFORM set_config('hsdg.whatsapp_number', 'off', true);
END $$;

REVOKE ALL ON FUNCTION hsdg.set_client_whatsapp(uuid, uuid, text, text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION hsdg.set_client_whatsapp(uuid, uuid, text, text, boolean) TO hsdg_app;

-- Down Migration
DROP FUNCTION IF EXISTS hsdg.set_client_whatsapp(uuid, uuid, text, text, boolean);
DROP POLICY IF EXISTS entities_whatsapp_number ON hsdg.entities;
DROP POLICY IF EXISTS entity_contacts_whatsapp_number ON hsdg.entity_contacts;
