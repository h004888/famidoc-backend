-- Add PENDING_DOCTOR_REVIEW status to MedicalContractStatus enum
ALTER TYPE "MedicalContractStatus" ADD VALUE IF NOT EXISTS 'PENDING_DOCTOR_REVIEW';

-- Add baseline medical history fields to patients
ALTER TABLE "patients"
  ADD COLUMN IF NOT EXISTS "current_medications" TEXT,
  ADD COLUMN IF NOT EXISTS "surgical_and_hospital_history" TEXT;

-- Add pre-contract clinical review fields and immutable initial health snapshot to medical_contracts
ALTER TABLE "medical_contracts"
  ADD COLUMN IF NOT EXISTS "initial_health_snapshot" JSONB,
  ADD COLUMN IF NOT EXISTS "doctor_reviewed_at" TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS "doctor_review_note" TEXT;
