-- Xóa hẳn các bản nháp (DRAFT) chưa từng được tham chiếu (bao gồm bản đã soft-delete)
-- để giải phóng @@unique(lineage_code, version) và index service_packages_one_draft.
DELETE FROM "service_packages" AS d
WHERE d."status" = 'DRAFT'
  AND NOT EXISTS (SELECT 1 FROM "medical_contracts" mc WHERE mc."package_id" = d."id")
  AND NOT EXISTS (SELECT 1 FROM "matching_sessions" ms WHERE ms."package_id" = d."id")
  AND NOT EXISTS (SELECT 1 FROM "matching_queue_requests" mqr WHERE mqr."package_id" = d."id");
