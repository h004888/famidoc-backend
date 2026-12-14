-- Cho phép kỳ hạn gói dịch vụ là số nguyên dương bất kỳ (>= 1), đồng bộ với DTO và service_packages_schedule_cap_chk.
ALTER TABLE "service_packages"
  DROP CONSTRAINT IF EXISTS "package_terms_valid";

ALTER TABLE "service_packages"
  ADD CONSTRAINT "package_terms_valid" CHECK (
    "duration_months" >= 1
    AND "base_price" > 0 AND "base_price" = trunc("base_price")
    AND "included_members" > 0 AND "max_members" BETWEEN "included_members" AND 10
    AND "additional_member_monthly_price" >= 0 AND "additional_member_monthly_price" = trunc("additional_member_monthly_price")
    AND "periodic_visits_quota" >= 0 AND "telehealth_quota" >= 0 AND "periodic_visits_quota" + "telehealth_quota" > 0
    AND "quota_period" IN ('PER_TERM', 'PER_MONTH')
    AND "video_quota_policy" IN ('FIXED', 'CONTRACT')
    AND ("home_visit_unit_price" IS NULL OR ("home_visit_unit_price" > 0 AND "home_visit_unit_price" = trunc("home_visit_unit_price")))
  );

-- Dọn các bản nháp (DRAFT) mồ côi chưa từng được tham chiếu để tránh chặn thao tác sửa gói ACTIVE.
UPDATE "service_packages" AS d
SET "deleted_at" = COALESCE(d."deleted_at", NOW())
WHERE d."status" = 'DRAFT'
  AND d."deleted_at" IS NULL
  AND NOT EXISTS (SELECT 1 FROM "medical_contracts" mc WHERE mc."package_id" = d."id")
  AND NOT EXISTS (SELECT 1 FROM "matching_sessions" ms WHERE ms."package_id" = d."id")
  AND NOT EXISTS (SELECT 1 FROM "matching_queue_requests" mqr WHERE mqr."package_id" = d."id");
