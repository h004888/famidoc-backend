DO $$ BEGIN
  CREATE TYPE "ReferralOrderStatus" AS ENUM ('ISSUED', 'RESULT_SUBMITTED', 'REVIEWED');
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
  CREATE TYPE "ReferralPatientProgress" AS ENUM ('PENDING', 'COMPLETED', 'UNABLE_TO_ATTEND');
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
  CREATE TYPE "PatientAdherenceStatus" AS ENUM ('FULL', 'PARTIAL', 'NOT_FOLLOWED', 'SIDE_EFFECTS');
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

ALTER TABLE "patient_documents"
  ADD COLUMN IF NOT EXISTS "referral_order_id" UUID;

CREATE INDEX IF NOT EXISTS "patient_documents_referral_order_id_idx"
  ON "patient_documents"("referral_order_id");

DO $$ BEGIN
  ALTER TABLE "patient_documents"
    ADD CONSTRAINT "patient_documents_referral_order_id_fkey"
    FOREIGN KEY ("referral_order_id") REFERENCES "referral_orders"("id")
    ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

ALTER TABLE "clinical_emr"
  ADD COLUMN IF NOT EXISTS "patient_adherence_status" "PatientAdherenceStatus",
  ADD COLUMN IF NOT EXISTS "patient_adherence_note" TEXT,
  ADD COLUMN IF NOT EXISTS "patient_adherence_updated_at" TIMESTAMPTZ;

ALTER TABLE "referral_orders"
  ADD COLUMN IF NOT EXISTS "status" "ReferralOrderStatus" NOT NULL DEFAULT 'ISSUED',
  ADD COLUMN IF NOT EXISTS "patient_progress" "ReferralPatientProgress" NOT NULL DEFAULT 'PENDING',
  ADD COLUMN IF NOT EXISTS "patient_note" TEXT,
  ADD COLUMN IF NOT EXISTS "submitted_at" TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS "reviewed_at" TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS "reviewed_by_doctor_id" UUID;
