-- Up Migration
-- Change list 8 — one document per filing. A document landing in a slot no
-- longer ticks the checklist step for it: those steps are ticked by hand. The
-- step still points at the newest document filed under its slot (the client
-- chase and the filing runs read document_id). Nothing is deleted or re-ticked:
-- steps already done stay done.
CREATE OR REPLACE FUNCTION hsdg.documents_tick_slot() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.compliance_instance_id IS NOT NULL AND NEW.slot_code IS NOT NULL THEN
    UPDATE hsdg.instance_checklist_items
       SET document_id = NEW.id, version = version + 1
     WHERE compliance_instance_id = NEW.compliance_instance_id
       AND slot_code = NEW.slot_code AND status <> 'not_applicable'
       AND document_id IS DISTINCT FROM NEW.id;
  END IF;
  RETURN NULL;
END $$;

-- Down Migration
CREATE OR REPLACE FUNCTION hsdg.documents_tick_slot() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.compliance_instance_id IS NOT NULL AND NEW.slot_code IS NOT NULL THEN
    UPDATE hsdg.instance_checklist_items
       SET status = 'done', done_at = now(), done_by_employee_id = NEW.created_by_employee_id,
           document_id = NEW.id, version = version + 1
     WHERE compliance_instance_id = NEW.compliance_instance_id
       AND slot_code = NEW.slot_code AND auto_tick = 'document' AND status = 'open';
    -- Keep the newest document on the item even when it was already ticked.
    UPDATE hsdg.instance_checklist_items
       SET document_id = NEW.id
     WHERE compliance_instance_id = NEW.compliance_instance_id
       AND slot_code = NEW.slot_code AND status = 'done' AND document_id IS DISTINCT FROM NEW.id;
  END IF;
  RETURN NULL;
END $$;
