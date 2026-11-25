-- IC5: invoice send attempts own their Gmail claim; legacy SendGrid log stays unused.
ALTER TABLE invoice_sends ADD COLUMN IF NOT EXISTS communication_id varchar;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'invoice_sends'::regclass
    AND conname = 'invoice_sends_communication_id_fkey') THEN
    ALTER TABLE invoice_sends ADD CONSTRAINT invoice_sends_communication_id_fkey
      FOREIGN KEY (communication_id) REFERENCES communications(id) ON DELETE SET NULL;
  END IF;
END $$;
ALTER TABLE invoice_sends DROP CONSTRAINT IF EXISTS invoice_sends_status_check;
ALTER TABLE invoice_sends DROP CONSTRAINT IF EXISTS invoice_sends_check;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'invoice_sends'::regclass
    AND conname = 'invoice_sends_status_v2_check') THEN
    ALTER TABLE invoice_sends ADD CONSTRAINT invoice_sends_status_v2_check
      CHECK (status IN ('pending','uncertain','sent','failed'));
  END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS invoice_sends_pending_idx ON invoice_sends(company_id, invoice_id)
  WHERE status IN ('pending','uncertain');
ALTER TABLE company_email_wording DROP CONSTRAINT IF EXISTS company_email_wording_email_key_check;
ALTER TABLE company_email_wording DROP CONSTRAINT IF EXISTS company_email_wording_check;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'company_email_wording'::regclass
    AND conname = 'company_email_wording_email_key_v2_check') THEN
    ALTER TABLE company_email_wording ADD CONSTRAINT company_email_wording_email_key_v2_check CHECK (email_key IN (
      'estimate','estimate_revised','invoice_contract','invoice_project','invoice_snow','invoice_revised','statement',
      'reminder_friendly','reminder_past_due','reminder_final','chemical_upcoming','chemical_completed',
      'work_completed','documents','general_message','contract_renewal','contract_welcome'
    ));
  END IF;
END $$;
