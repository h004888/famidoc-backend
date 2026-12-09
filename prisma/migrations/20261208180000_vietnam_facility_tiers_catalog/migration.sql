-- Danh mục Hạng & Cấp chuyên môn kỹ thuật Cơ sở Y tế tại Việt Nam
-- (Luật Khám bệnh, chữa bệnh 15/2023/QH15, Nghị định 96/2023/NĐ-CP & xếp hạng bệnh viện).
-- Giữ nguyên enum FacilityTier (4 mức phụ thu giá gói) để tương thích ngược với pricing-policy, contracts, matching.

CREATE TYPE "HospitalGrade" AS ENUM ('SPECIAL', 'GRADE_1', 'GRADE_2', 'GRADE_3', 'GRADE_4', 'UNRANKED');
CREATE TYPE "FacilityTechnicalLevel" AS ENUM ('INITIAL', 'BASIC', 'SPECIALIZED');
CREATE TYPE "FacilityCategory" AS ENUM ('HOSPITAL', 'POLYCLINIC', 'SPECIALTY_CLINIC', 'HEALTH_STATION');
CREATE TYPE "FacilityOwnershipType" AS ENUM ('PUBLIC', 'PRIVATE', 'ANY');

CREATE TABLE "facility_tiers" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "code" VARCHAR(40) NOT NULL,
  "name_vi" VARCHAR(120) NOT NULL,
  "hospital_grade" "HospitalGrade" NOT NULL,
  "technical_level" "FacilityTechnicalLevel" NOT NULL,
  "facility_category" "FacilityCategory" NOT NULL,
  "ownership_type" "FacilityOwnershipType" NOT NULL DEFAULT 'ANY',
  "pricing_tier" "FacilityTier" NOT NULL DEFAULT 'STANDARD_CLINIC',
  "sort_order" SMALLINT NOT NULL DEFAULT 0,
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "description" TEXT,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "facility_tiers_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "facility_tiers_code_key" ON "facility_tiers"("code");
CREATE INDEX "facility_tiers_is_active_sort_order_idx" ON "facility_tiers"("is_active", "sort_order");

ALTER TABLE "healthcare_facilities"
  ADD COLUMN "facility_tier_id" UUID,
  ADD COLUMN "technical_level" "FacilityTechnicalLevel",
  ADD COLUMN "tier_evidence_note" TEXT;

CREATE INDEX "healthcare_facilities_facility_tier_id_idx" ON "healthcare_facilities"("facility_tier_id");

ALTER TABLE "healthcare_facilities"
  ADD CONSTRAINT "healthcare_facilities_facility_tier_id_fkey"
  FOREIGN KEY ("facility_tier_id") REFERENCES "facility_tiers"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;
