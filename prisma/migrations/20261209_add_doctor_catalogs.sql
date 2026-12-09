-- Additive-only migration for normalized doctor catalogs & FKs
-- Leaves all pre-existing unique constraints untouched.

CREATE TABLE IF NOT EXISTS "doctor_clinical_tiers" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "code" VARCHAR(30) NOT NULL,
  "clinical_tier" "DoctorClinicalTier" NOT NULL,
  "name_vi" VARCHAR(120) NOT NULL,
  "short_name" VARCHAR(40),
  "description" TEXT,
  "sort_order" SMALLINT NOT NULL DEFAULT 0,
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "doctor_clinical_tiers_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "doctor_clinical_tiers_code_key" ON "doctor_clinical_tiers"("code");
CREATE UNIQUE INDEX IF NOT EXISTS "doctor_clinical_tiers_clinical_tier_key" ON "doctor_clinical_tiers"("clinical_tier");
CREATE INDEX IF NOT EXISTS "doctor_clinical_tiers_is_active_sort_order_idx" ON "doctor_clinical_tiers"("is_active", "sort_order");

CREATE TABLE IF NOT EXISTS "doctor_degrees" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "code" VARCHAR(30) NOT NULL,
  "name_vi" VARCHAR(120) NOT NULL,
  "short_name" VARCHAR(40),
  "price_group" "DoctorPriceGroup" NOT NULL DEFAULT 'BASIC',
  "description" TEXT,
  "sort_order" SMALLINT NOT NULL DEFAULT 0,
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "doctor_degrees_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "doctor_degrees_code_key" ON "doctor_degrees"("code");
CREATE INDEX IF NOT EXISTS "doctor_degrees_is_active_sort_order_idx" ON "doctor_degrees"("is_active", "sort_order");

CREATE TABLE IF NOT EXISTS "doctor_academic_titles" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "code" VARCHAR(30) NOT NULL,
  "name_vi" VARCHAR(120) NOT NULL,
  "short_name" VARCHAR(40),
  "price_group" "DoctorPriceGroup" NOT NULL DEFAULT 'GROUP_3',
  "description" TEXT,
  "sort_order" SMALLINT NOT NULL DEFAULT 0,
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "doctor_academic_titles_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "doctor_academic_titles_code_key" ON "doctor_academic_titles"("code");
CREATE INDEX IF NOT EXISTS "doctor_academic_titles_is_active_sort_order_idx" ON "doctor_academic_titles"("is_active", "sort_order");

CREATE TABLE IF NOT EXISTS "medical_specialties" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "code" VARCHAR(50) NOT NULL,
  "name_vi" VARCHAR(120) NOT NULL,
  "short_name" VARCHAR(50),
  "category" VARCHAR(60),
  "description" TEXT,
  "sort_order" SMALLINT NOT NULL DEFAULT 0,
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "medical_specialties_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "medical_specialties_code_key" ON "medical_specialties"("code");
CREATE INDEX IF NOT EXISTS "medical_specialties_is_active_sort_order_idx" ON "medical_specialties"("is_active", "sort_order");

CREATE TABLE IF NOT EXISTS "doctor_specialties" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "doctor_id" UUID NOT NULL,
  "specialty_id" UUID NOT NULL,
  "is_primary" BOOLEAN NOT NULL DEFAULT false,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "doctor_specialties_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "doctor_specialties_doctor_id_specialty_id_key" ON "doctor_specialties"("doctor_id", "specialty_id");
CREATE INDEX IF NOT EXISTS "doctor_specialties_specialty_id_idx" ON "doctor_specialties"("specialty_id");
CREATE INDEX IF NOT EXISTS "doctor_specialties_doctor_id_is_primary_idx" ON "doctor_specialties"("doctor_id", "is_primary");

DO $$ BEGIN
  ALTER TABLE "doctor_specialties" ADD CONSTRAINT "doctor_specialties_doctor_id_fkey"
    FOREIGN KEY ("doctor_id") REFERENCES "doctors"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "doctor_specialties" ADD CONSTRAINT "doctor_specialties_specialty_id_fkey"
    FOREIGN KEY ("specialty_id") REFERENCES "medical_specialties"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

ALTER TABLE "doctors" ADD COLUMN IF NOT EXISTS "clinical_tier_id" UUID;
ALTER TABLE "doctors" ADD COLUMN IF NOT EXISTS "degree_id" UUID;
ALTER TABLE "doctors" ADD COLUMN IF NOT EXISTS "academic_title_id" UUID;

CREATE INDEX IF NOT EXISTS "doctors_clinical_tier_id_idx" ON "doctors"("clinical_tier_id");
CREATE INDEX IF NOT EXISTS "doctors_degree_id_idx" ON "doctors"("degree_id");
CREATE INDEX IF NOT EXISTS "doctors_academic_title_id_idx" ON "doctors"("academic_title_id");

DO $$ BEGIN
  ALTER TABLE "doctors" ADD CONSTRAINT "doctors_clinical_tier_id_fkey"
    FOREIGN KEY ("clinical_tier_id") REFERENCES "doctor_clinical_tiers"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "doctors" ADD CONSTRAINT "doctors_degree_id_fkey"
    FOREIGN KEY ("degree_id") REFERENCES "doctor_degrees"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "doctors" ADD CONSTRAINT "doctors_academic_title_id_fkey"
    FOREIGN KEY ("academic_title_id") REFERENCES "doctor_academic_titles"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

ALTER TABLE "healthcare_facilities" ALTER COLUMN "facility_tier_id" SET NOT NULL;
DO $$ BEGIN
  ALTER TABLE "healthcare_facilities" DROP CONSTRAINT IF EXISTS "healthcare_facilities_facility_tier_id_fkey";
  ALTER TABLE "healthcare_facilities" ADD CONSTRAINT "healthcare_facilities_facility_tier_id_fkey"
    FOREIGN KEY ("facility_tier_id") REFERENCES "facility_tiers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
