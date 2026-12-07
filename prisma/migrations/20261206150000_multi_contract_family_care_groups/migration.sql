-- Drop single-active-contract-per-family partial unique index to support multi-contract care groups
DROP INDEX IF EXISTS "medical_contracts_one_active_family";
DROP INDEX IF EXISTS "idx_unique_active_contract_per_family";

-- Add care group identity, proxy registration flag, and optional on-site contact fields
ALTER TABLE "medical_contracts"
  ADD COLUMN IF NOT EXISTS "care_group_name" VARCHAR(120),
  ADD COLUMN IF NOT EXISTS "is_proxy_registration" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "on_site_contact_name" VARCHAR(100),
  ADD COLUMN IF NOT EXISTS "on_site_contact_phone" VARCHAR(15),
  ADD COLUMN IF NOT EXISTS "on_site_contact_relation" VARCHAR(50);

-- Safely backfill contract_members for legacy ACTIVE contracts that have no contract_members rows
INSERT INTO "contract_members" ("contract_id", "patient_id")
SELECT mc."id", p."id"
FROM "medical_contracts" mc
JOIN "patients" p
  ON p."family_id" = mc."family_id"
 AND p."status" = 'ACTIVE'
WHERE mc."contract_status" = 'ACTIVE'
  AND NOT EXISTS (
    SELECT 1
    FROM "contract_members" cm
    WHERE cm."contract_id" = mc."id"
  )
ON CONFLICT ("contract_id", "patient_id") DO NOTHING;

-- Seed default MAX_OPEN_CONTRACTS_PER_FAMILY = '3' if an ADMIN user exists
INSERT INTO "system_configurations" ("config_key", "config_value", "description", "updated_by")
SELECT
  'MAX_OPEN_CONTRACTS_PER_FAMILY',
  '3',
  'Số hợp đồng chăm sóc đang mở tối đa trên một tài khoản đại diện gia đình',
  u."id"
FROM "users" u
WHERE u."role" = 'ADMIN'
ORDER BY u."created_at" ASC
LIMIT 1
ON CONFLICT ("config_key") DO NOTHING;
