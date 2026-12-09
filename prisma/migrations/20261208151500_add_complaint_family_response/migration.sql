-- Add family explanation & evidence fields for doctor-filed complaints (reverse direction)
ALTER TABLE "complaints"
  ADD COLUMN IF NOT EXISTS "family_response" TEXT,
  ADD COLUMN IF NOT EXISTS "family_evidence_attachments" JSONB,
  ADD COLUMN IF NOT EXISTS "family_responded_at" TIMESTAMPTZ;
