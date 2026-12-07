-- Giá gói theo hạng CSYT và trình độ bác sĩ.
CREATE TYPE "FacilityTier" AS ENUM ('STANDARD_CLINIC', 'PREMIUM_PRIVATE', 'PROVINCIAL', 'CENTRAL');
CREATE TYPE "DoctorDegree" AS ENUM ('BS', 'BSNT', 'THS', 'CKI', 'CKII', 'TS', 'PGS', 'GS');
CREATE TYPE "DoctorPriceGroup" AS ENUM ('BASIC', 'GROUP_1', 'GROUP_2', 'GROUP_3');

ALTER TABLE "healthcare_facilities"
  ADD COLUMN "facility_tier" "FacilityTier" NOT NULL DEFAULT 'STANDARD_CLINIC',
  ADD COLUMN "facility_tier_verified_at" TIMESTAMPTZ,
  ADD COLUMN "facility_tier_verified_by" UUID;

ALTER TABLE "doctors" ADD COLUMN "doctor_degree" "DoctorDegree";

-- Chuyển học hàm/học vị tự do sang trình độ chuẩn (ưu tiên mức cao nhất xuất hiện trong chuỗi).
UPDATE "doctors" SET "doctor_degree" = CASE
  WHEN "academic_title" ~* '(^|[^A-Z])P\.?\s?GS|PHÓ GIÁO SƯ' THEN 'PGS'::"DoctorDegree"
  WHEN "academic_title" ~* '(^|[^A-Z])GS|GIÁO SƯ' THEN 'GS'::"DoctorDegree"
  WHEN "academic_title" ~* '(^|[^A-Z])TS|TIẾN SĨ' THEN 'TS'::"DoctorDegree"
  WHEN "academic_title" ~* 'CK\s?(II|2)|CHUYÊN KHOA (II|2)' THEN 'CKII'::"DoctorDegree"
  WHEN "academic_title" ~* 'CK\s?(I|1)|CHUYÊN KHOA (I|1)' THEN 'CKI'::"DoctorDegree"
  WHEN "academic_title" ~* 'THS|THẠC SĨ' THEN 'THS'::"DoctorDegree"
  WHEN "academic_title" ~* 'BSNT|NỘI TRÚ' THEN 'BSNT'::"DoctorDegree"
  WHEN "academic_title" IS NOT NULL AND btrim("academic_title") <> '' THEN 'BS'::"DoctorDegree"
  ELSE NULL
END;

ALTER TABLE "matching_sessions"
  ADD COLUMN "requested_facility_tier" "FacilityTier",
  ADD COLUMN "requested_doctor_group" "DoctorPriceGroup";
ALTER TABLE "matching_queue_requests"
  ADD COLUMN "requested_facility_tier" "FacilityTier",
  ADD COLUMN "requested_doctor_group" "DoctorPriceGroup";

CREATE TABLE "pricing_policies" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "version" INTEGER NOT NULL,
  "facility_tier_surcharges" JSONB NOT NULL,
  "doctor_group_surcharges" JSONB NOT NULL,
  "note" TEXT,
  "created_by_id" UUID,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "pricing_policies_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "pricing_policies_version_key" ON "pricing_policies" ("version");
