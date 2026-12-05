-- Add DOCTOR_REPLACEMENT to AddendumType enum
ALTER TYPE "AddendumType" ADD VALUE IF NOT EXISTS 'DOCTOR_REPLACEMENT';

-- Create DoctorIncidentReason enum
DO $$ BEGIN
  CREATE TYPE "DoctorIncidentReason" AS ENUM (
    'ILLNESS',
    'ACCIDENT',
    'LONG_LEAVE',
    'SUSPENSION',
    'OTHER_FORCE_MAJEURE'
  );
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

-- Create DoctorContinuityIncidentStatus enum
DO $$ BEGIN
  CREATE TYPE "DoctorContinuityIncidentStatus" AS ENUM (
    'OPEN',
    'PENDING_DOCTOR_ACCEPT',
    'PENDING_FAMILY_CONSENT',
    'RESOLVED_REPLACED',
    'ESCALATED_NO_REPLACEMENT',
    'CANCELLED'
  );
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

-- Add availability tracking fields to doctors
ALTER TABLE "doctors"
  ADD COLUMN IF NOT EXISTS "accepting_new_contracts" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS "unavailable_reason" TEXT,
  ADD COLUMN IF NOT EXISTS "unavailable_since" TIMESTAMPTZ;

-- Add reschedule flag fields to encounters
ALTER TABLE "encounters"
  ADD COLUMN IF NOT EXISTS "needs_reschedule" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "reschedule_notice" TEXT;

-- Create doctor_continuity_incidents table
CREATE TABLE IF NOT EXISTS "doctor_continuity_incidents" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "incident_code" VARCHAR(50) NOT NULL,
  "contract_id" UUID NOT NULL,
  "facility_id" UUID NOT NULL,
  "original_doctor_id" UUID NOT NULL,
  "proposed_doctor_id" UUID,
  "replacement_doctor_id" UUID,
  "reported_by_user_id" UUID NOT NULL,
  "reported_by_role" "UserRole" NOT NULL,
  "reason_category" "DoctorIncidentReason" NOT NULL,
  "reason_detail" TEXT NOT NULL,
  "evidence_note" TEXT,
  "status" "DoctorContinuityIncidentStatus" NOT NULL DEFAULT 'OPEN',
  "sla_deadline_at" TIMESTAMPTZ NOT NULL,
  "proposed_by_user_id" UUID,
  "proposed_at" TIMESTAMPTZ,
  "doctor_accepted_at" TIMESTAMPTZ,
  "doctor_accept_note" TEXT,
  "family_terms_hash" VARCHAR(64),
  "family_decided_at" TIMESTAMPTZ,
  "family_decision_note" TEXT,
  "addendum_id" UUID,
  "proposal_history" JSONB NOT NULL DEFAULT '[]'::jsonb,
  "schedule_sync_summary" JSONB,
  "resolved_at" TIMESTAMPTZ,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "doctor_continuity_incidents_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "doctor_continuity_incidents_incident_code_key" UNIQUE ("incident_code"),
  CONSTRAINT "doctor_continuity_incidents_addendum_id_key" UNIQUE ("addendum_id"),
  CONSTRAINT "doctor_continuity_incidents_contract_id_fkey"
    FOREIGN KEY ("contract_id") REFERENCES "medical_contracts"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "doctor_continuity_incidents_facility_id_fkey"
    FOREIGN KEY ("facility_id") REFERENCES "healthcare_facilities"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "doctor_continuity_incidents_original_doctor_id_fkey"
    FOREIGN KEY ("original_doctor_id") REFERENCES "doctors"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "doctor_continuity_incidents_proposed_doctor_id_fkey"
    FOREIGN KEY ("proposed_doctor_id") REFERENCES "doctors"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "doctor_continuity_incidents_replacement_doctor_id_fkey"
    FOREIGN KEY ("replacement_doctor_id") REFERENCES "doctors"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "doctor_continuity_incidents_reported_by_user_id_fkey"
    FOREIGN KEY ("reported_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "doctor_continuity_incidents_proposed_by_user_id_fkey"
    FOREIGN KEY ("proposed_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "doctor_continuity_incidents_addendum_id_fkey"
    FOREIGN KEY ("addendum_id") REFERENCES "contract_addenda"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- Indexes for role-scoped queries and SLA tracking
CREATE INDEX IF NOT EXISTS "idx_doctor_continuity_incidents_contract_status"
  ON "doctor_continuity_incidents"("contract_id", "status");
CREATE INDEX IF NOT EXISTS "idx_doctor_continuity_incidents_facility_status"
  ON "doctor_continuity_incidents"("facility_id", "status");
CREATE INDEX IF NOT EXISTS "idx_doctor_continuity_incidents_orig_doc_status"
  ON "doctor_continuity_incidents"("original_doctor_id", "status");
CREATE INDEX IF NOT EXISTS "idx_doctor_continuity_incidents_prop_doc_status"
  ON "doctor_continuity_incidents"("proposed_doctor_id", "status");
CREATE INDEX IF NOT EXISTS "idx_doctor_continuity_incidents_status_sla"
  ON "doctor_continuity_incidents"("status", "sla_deadline_at");

-- Partial unique index: at most one open incident per contract
CREATE UNIQUE INDEX IF NOT EXISTS "idx_unique_open_incident_per_contract"
  ON "doctor_continuity_incidents"("contract_id")
  WHERE "status" IN ('OPEN', 'PENDING_DOCTOR_ACCEPT', 'PENDING_FAMILY_CONSENT', 'ESCALATED_NO_REPLACEMENT');
