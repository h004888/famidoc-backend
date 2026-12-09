-- Enforce doctor max_panel_capacity range: min 1, max 5 (default 5)
UPDATE "doctors"
SET
  "max_panel_capacity" = LEAST(5, GREATEST(1, "max_panel_capacity")),
  "active_panel_count" = LEAST(
    LEAST(5, GREATEST(1, "max_panel_capacity")),
    GREATEST(0, "active_panel_count")
  )
WHERE "max_panel_capacity" < 1 OR "max_panel_capacity" > 5;

ALTER TABLE "doctors"
  ALTER COLUMN "max_panel_capacity" SET DEFAULT 5;

ALTER TABLE "doctors"
  DROP CONSTRAINT IF EXISTS "chk_doctors_max_panel_capacity_range";

ALTER TABLE "doctors"
  ADD CONSTRAINT "chk_doctors_max_panel_capacity_range"
  CHECK ("max_panel_capacity" >= 1 AND "max_panel_capacity" <= 5);
