-- AlterTable
ALTER TABLE "healthcare_facilities"
ADD COLUMN IF NOT EXISTS "legal_rejected_snapshot" JSONB;
