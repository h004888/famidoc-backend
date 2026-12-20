-- Drop unique constraint on doctor_clinical_tiers.clinical_tier so multiple clinical tier catalog entries can share the same standard level.
DROP INDEX IF EXISTS "doctor_clinical_tiers_clinical_tier_key";
ALTER TABLE "doctor_clinical_tiers" DROP CONSTRAINT IF EXISTS "doctor_clinical_tiers_clinical_tier_key";
