-- Doctor consultation notes captured during/after a Telehealth video call (Item 3.2)
CREATE TABLE IF NOT EXISTS "telehealth_consult_notes" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "encounter_id" UUID NOT NULL,
  "patient_id" UUID NOT NULL,
  "author_user_id" UUID NOT NULL,
  "condition_summary" TEXT NOT NULL DEFAULT '',
  "medication_advice" TEXT,
  "diet_advice" TEXT,
  "exercise_advice" TEXT,
  "warning_signs" TEXT,
  "follow_up_advice" TEXT,
  "shared_at" TIMESTAMPTZ,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "telehealth_consult_notes_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "idx_telehealth_consult_note_encounter_patient"
  ON "telehealth_consult_notes" ("encounter_id", "patient_id");

CREATE INDEX IF NOT EXISTS "idx_telehealth_consult_note_patient_shared"
  ON "telehealth_consult_notes" ("patient_id", "shared_at" DESC);

ALTER TABLE "telehealth_consult_notes"
  ADD CONSTRAINT "telehealth_consult_notes_encounter_id_fkey"
  FOREIGN KEY ("encounter_id") REFERENCES "encounters"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "telehealth_consult_notes"
  ADD CONSTRAINT "telehealth_consult_notes_patient_id_fkey"
  FOREIGN KEY ("patient_id") REFERENCES "patients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
