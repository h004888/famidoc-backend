-- Add member verification tracking columns on patients for contract care validation (Item 3.1)
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'PatientVerificationStatus') THEN
    CREATE TYPE "PatientVerificationStatus" AS ENUM ('UNVERIFIED', 'VERIFIED', 'NEEDS_CORRECTION');
  END IF;
END
$$;

ALTER TABLE "patients"
  ADD COLUMN IF NOT EXISTS "verification_status" "PatientVerificationStatus" NOT NULL DEFAULT 'UNVERIFIED',
  ADD COLUMN IF NOT EXISTS "verified_by_user_id" UUID,
  ADD COLUMN IF NOT EXISTS "verified_at" TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS "verification_note" VARCHAR(500);

CREATE INDEX IF NOT EXISTS "patients_family_verification_idx"
  ON "patients" ("family_id", "status", "verification_status");
