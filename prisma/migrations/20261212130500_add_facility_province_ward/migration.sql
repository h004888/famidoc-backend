-- AlterTable
ALTER TABLE "healthcare_facilities"
ADD COLUMN IF NOT EXISTS "province_name" VARCHAR(120),
ADD COLUMN IF NOT EXISTS "ward_name" VARCHAR(120);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "healthcare_facilities_province_name_idx" ON "healthcare_facilities"("province_name");
