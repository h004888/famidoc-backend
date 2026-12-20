-- Add family choice tracking columns and reject counter to doctor_continuity_incidents
ALTER TABLE "doctor_continuity_incidents"
  ALTER COLUMN "status" SET DEFAULT 'AWAITING_FAMILY_CHOICE',
  ADD COLUMN IF NOT EXISTS "family_choice_deadline_at" TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS "family_choice_reminded_at" TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS "family_chosen_at" TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS "family_choice" VARCHAR(30),
  ADD COLUMN IF NOT EXISTS "family_reject_count" INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS "idx_doctor_continuity_incidents_family_choice_dl"
  ON "doctor_continuity_incidents"("status", "family_choice_deadline_at");

-- Recreate partial unique index to include AWAITING_FAMILY_CHOICE
DROP INDEX IF EXISTS "idx_unique_open_incident_per_contract";
CREATE UNIQUE INDEX "idx_unique_open_incident_per_contract"
  ON "doctor_continuity_incidents"("contract_id")
  WHERE "status" IN ('AWAITING_FAMILY_CHOICE', 'OPEN', 'PENDING_DOCTOR_ACCEPT', 'PENDING_FAMILY_CONSENT', 'ESCALATED_NO_REPLACEMENT');

-- Split care conversations per (contract_id, doctor_id) for doctor replacement isolation
ALTER TABLE "care_conversations"
  ADD COLUMN IF NOT EXISTS "doctor_id" UUID,
  ADD COLUMN IF NOT EXISTS "is_read_only" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "closed_at" TIMESTAMPTZ;

-- Backfill existing conversations with the contract's current doctor_id
UPDATE "care_conversations" cc
SET "doctor_id" = mc."doctor_id"
FROM "medical_contracts" mc
WHERE cc."contract_id" = mc."id"
  AND cc."doctor_id" IS NULL;

-- Drop old single-column unique constraint/index on contract_id
ALTER TABLE "care_conversations" DROP CONSTRAINT IF EXISTS "care_conversations_contract_id_key";
DROP INDEX IF EXISTS "care_conversations_contract_id_key";

-- Add foreign key for doctor_id if missing
DO $$ BEGIN
  ALTER TABLE "care_conversations"
    ADD CONSTRAINT "care_conversations_doctor_id_fkey"
    FOREIGN KEY ("doctor_id") REFERENCES "doctors"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS "uq_care_conversations_contract_doctor"
  ON "care_conversations"("contract_id", "doctor_id");

CREATE INDEX IF NOT EXISTS "idx_care_conversations_contract_id"
  ON "care_conversations"("contract_id");

CREATE INDEX IF NOT EXISTS "idx_care_conversations_doctor_last_msg"
  ON "care_conversations"("doctor_id", "last_message_at" DESC);
