-- Migration: admin_facilities_rules (STEP-01)
-- Mục tiêu: Bổ sung cột legal_submitted_at, backfill hồ sơ đang chờ duyệt,
-- và tạo unique index chống trùng tên cơ sở y tế không phân biệt hoa/thường.

-- 1. Kiểm tra dữ liệu trùng LOWER(facility_name) trước khi tạo unique index (TDEC-01)
DO $$
DECLARE
  dup_name TEXT;
BEGIN
  SELECT LOWER(BTRIM(facility_name))
  INTO dup_name
  FROM healthcare_facilities
  GROUP BY LOWER(BTRIM(facility_name))
  HAVING COUNT(*) > 1
  LIMIT 1;

  IF dup_name IS NOT NULL THEN
    RAISE EXCEPTION 'Duplicate lowercase facility_name detected: "%". Vui lòng xử lý dữ liệu trùng trước khi chạy migration.', dup_name;
  END IF;
END $$;

-- 2. Thêm cột legal_submitted_at (nullable)
ALTER TABLE healthcare_facilities
  ADD COLUMN IF NOT EXISTS legal_submitted_at TIMESTAMPTZ NULL;

-- 3. Backfill legal_submitted_at = updated_at cho các hồ sơ đã nộp và đang chờ duyệt (TDEC-01)
UPDATE healthcare_facilities
SET legal_submitted_at = updated_at
WHERE legal_submitted_at IS NULL
  AND verification_status = 'PENDING'
  AND legal_rejection_reason IS NULL
  AND license_number NOT LIKE 'PENDING_%'
  AND tax_code NOT LIKE 'PENDING_%'
  AND bank_name <> 'CHƯA_CẬP_NHẬT';

-- 4. Unique index chống trùng tên CSYT không phân biệt hoa/thường (DEC-01, VAL-FACNAME-BE-02)
CREATE UNIQUE INDEX IF NOT EXISTS uq_healthcare_facilities_lower_name
  ON healthcare_facilities (LOWER(facility_name));

-- 5. Index hỗ trợ sắp xếp WAIT_LONGEST & tie-breaker id (DEC-07)
CREATE INDEX IF NOT EXISTS idx_healthcare_facilities_legal_submitted_at
  ON healthcare_facilities (legal_submitted_at ASC NULLS LAST, id ASC);

-- ============================================================================
-- ROLLBACK (DOWN) — dùng để kiểm chứng đảo ngược migration nếu cần:
-- DROP INDEX IF EXISTS idx_healthcare_facilities_legal_submitted_at;
-- DROP INDEX IF EXISTS uq_healthcare_facilities_lower_name;
-- ALTER TABLE healthcare_facilities DROP COLUMN IF EXISTS legal_submitted_at;
-- ============================================================================
