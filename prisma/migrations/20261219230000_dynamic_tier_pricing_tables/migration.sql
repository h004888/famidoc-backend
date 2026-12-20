-- Create dynamic master tables for facility pricing tiers and doctor pricing groups
CREATE TABLE IF NOT EXISTS "facility_pricing_tiers" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "code" VARCHAR(40) NOT NULL,
  "name_vi" VARCHAR(120) NOT NULL,
  "description" TEXT,
  "is_base" BOOLEAN NOT NULL DEFAULT false,
  "sort_order" SMALLINT NOT NULL DEFAULT 0,
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT "facility_pricing_tiers_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "facility_pricing_tiers_code_key" ON "facility_pricing_tiers"("code");
CREATE INDEX IF NOT EXISTS "facility_pricing_tiers_is_active_sort_order_idx" ON "facility_pricing_tiers"("is_active", "sort_order");

CREATE TABLE IF NOT EXISTS "doctor_pricing_groups" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "code" VARCHAR(40) NOT NULL,
  "name_vi" VARCHAR(120) NOT NULL,
  "description" TEXT,
  "rank_order" SMALLINT NOT NULL DEFAULT 0,
  "is_base" BOOLEAN NOT NULL DEFAULT false,
  "sort_order" SMALLINT NOT NULL DEFAULT 0,
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT "doctor_pricing_groups_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "doctor_pricing_groups_code_key" ON "doctor_pricing_groups"("code");
CREATE INDEX IF NOT EXISTS "doctor_pricing_groups_is_active_rank_order_idx" ON "doctor_pricing_groups"("is_active", "rank_order");

-- Seed default 4+4 rows matching historical enum values
INSERT INTO "facility_pricing_tiers" ("code", "name_vi", "description", "is_base", "sort_order", "is_active")
VALUES
  ('STANDARD_CLINIC', 'Phòng khám thông thường', 'Mức cơ bản mặc định', true, 1, true),
  ('PREMIUM_PRIVATE', 'Phòng khám tư nhân cao cấp', 'Phòng khám / bệnh viện tư nhân chất lượng cao', false, 2, true),
  ('PROVINCIAL', 'CSYT tuyến tỉnh/huyện', 'Cơ sở y tế tuyến tỉnh hoặc huyện', false, 3, true),
  ('CENTRAL', 'CSYT tuyến trung ương', 'Cơ sở y tế tuyến trung ương / hạng đặc biệt', false, 4, true)
ON CONFLICT ("code") DO NOTHING;

INSERT INTO "doctor_pricing_groups" ("code", "name_vi", "description", "rank_order", "is_base", "sort_order", "is_active")
VALUES
  ('BASIC', 'Bác sĩ đa khoa (BS)', 'Mức cơ bản mặc định', 1, true, 1, true),
  ('GROUP_1', 'ThS / CKI / BS nội trú', 'Bác sĩ nội trú, Thạc sĩ, Chuyên khoa I', 2, false, 2, true),
  ('GROUP_2', 'CKII / Tiến sĩ', 'Bác sĩ Chuyên khoa II, Tiến sĩ', 3, false, 3, true),
  ('GROUP_3', 'PGS / GS', 'Phó Giáo sư, Giáo sư', 4, false, 4, true)
ON CONFLICT ("code") DO NOTHING;

-- Safely cast enum columns to VARCHAR(40) without losing data
ALTER TABLE "healthcare_facilities" ALTER COLUMN "facility_tier" DROP DEFAULT;
ALTER TABLE "healthcare_facilities" ALTER COLUMN "facility_tier" TYPE VARCHAR(40) USING "facility_tier"::text;
ALTER TABLE "healthcare_facilities" ALTER COLUMN "facility_tier" SET DEFAULT 'STANDARD_CLINIC';

ALTER TABLE "facility_tiers" ALTER COLUMN "pricing_tier" DROP DEFAULT;
ALTER TABLE "facility_tiers" ALTER COLUMN "pricing_tier" TYPE VARCHAR(40) USING "pricing_tier"::text;
ALTER TABLE "facility_tiers" ALTER COLUMN "pricing_tier" SET DEFAULT 'STANDARD_CLINIC';

ALTER TABLE "doctor_degrees" ALTER COLUMN "price_group" DROP DEFAULT;
ALTER TABLE "doctor_degrees" ALTER COLUMN "price_group" TYPE VARCHAR(40) USING "price_group"::text;
ALTER TABLE "doctor_degrees" ALTER COLUMN "price_group" SET DEFAULT 'BASIC';

ALTER TABLE "doctor_academic_titles" ALTER COLUMN "price_group" DROP DEFAULT;
ALTER TABLE "doctor_academic_titles" ALTER COLUMN "price_group" TYPE VARCHAR(40) USING "price_group"::text;
ALTER TABLE "doctor_academic_titles" ALTER COLUMN "price_group" SET DEFAULT 'GROUP_3';

ALTER TABLE "matching_sessions" ALTER COLUMN "requested_facility_tier" TYPE VARCHAR(40) USING "requested_facility_tier"::text;
ALTER TABLE "matching_sessions" ALTER COLUMN "requested_doctor_group" TYPE VARCHAR(40) USING "requested_doctor_group"::text;

ALTER TABLE "matching_queue_requests" ALTER COLUMN "requested_facility_tier" TYPE VARCHAR(40) USING "requested_facility_tier"::text;
ALTER TABLE "matching_queue_requests" ALTER COLUMN "requested_doctor_group" TYPE VARCHAR(40) USING "requested_doctor_group"::text;

-- Drop obsolete enum types
DROP TYPE IF EXISTS "FacilityTier";
DROP TYPE IF EXISTS "DoctorPriceGroup";
