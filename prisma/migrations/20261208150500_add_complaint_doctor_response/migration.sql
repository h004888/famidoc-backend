-- Add doctor explanation & evidence fields to complaints for parallel 3-step dispute resolution
ALTER TABLE "complaints"
  ADD COLUMN IF NOT EXISTS "doctor_response" TEXT,
  ADD COLUMN IF NOT EXISTS "doctor_evidence_attachments" JSONB,
  ADD COLUMN IF NOT EXISTS "doctor_responded_at" TIMESTAMPTZ;
