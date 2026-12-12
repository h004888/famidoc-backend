ALTER TYPE "SupportCaseType" ADD VALUE IF NOT EXISTS 'FACILITY_REQUEST';

ALTER TABLE "support_cases" ALTER COLUMN "contract_id" DROP NOT NULL;

ALTER TABLE "support_cases" ADD COLUMN IF NOT EXISTS "facility_id" UUID;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'support_cases_facility_id_fkey'
  ) THEN
    ALTER TABLE "support_cases"
      ADD CONSTRAINT "support_cases_facility_id_fkey"
      FOREIGN KEY ("facility_id") REFERENCES "healthcare_facilities"("id")
      ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS "idx_support_cases_facility_created"
  ON "support_cases"("facility_id", "created_at");
