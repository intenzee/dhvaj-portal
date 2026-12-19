-- Up Migration
-- AU-07 — an engagement letter's validity, so its renewal can be reminded at
-- 30 and 7 days like a DSC (KYC already carries next_review_on).
ALTER TABLE hsdg.engagements ADD COLUMN mandate_letter_valid_until date;
COMMENT ON COLUMN hsdg.engagements.mandate_letter_valid_until IS
  'AU-07: the engagement letter is valid until this day; reminders at 30 and 7 days.';

-- Down Migration
ALTER TABLE hsdg.engagements DROP COLUMN IF EXISTS mandate_letter_valid_until;
