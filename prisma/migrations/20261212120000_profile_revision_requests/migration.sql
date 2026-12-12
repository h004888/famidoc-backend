-- CreateEnum
CREATE TYPE "ProfileRevisionSubjectType" AS ENUM ('DOCTOR', 'FACILITY');

-- CreateEnum
CREATE TYPE "ProfileRevisionStatus" AS ENUM ('PENDING_FACILITY_REVIEW', 'PENDING_ADMIN_REVIEW', 'APPROVED', 'REJECTED', 'CANCELLED');

-- CreateTable
CREATE TABLE "profile_revision_requests" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "subject_type" "ProfileRevisionSubjectType" NOT NULL,
    "doctor_id" UUID,
    "facility_id" UUID,
    "status" "ProfileRevisionStatus" NOT NULL,
    "proposed_changes" JSONB NOT NULL,
    "previous_values" JSONB NOT NULL,
    "proposed_files" JSONB NOT NULL DEFAULT '[]',
    "rejection_reason" TEXT,
    "cancel_reason" TEXT,
    "submitted_by" UUID NOT NULL,
    "facility_reviewed_by" UUID,
    "facility_reviewed_at" TIMESTAMPTZ,
    "admin_reviewed_by" UUID,
    "admin_reviewed_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "profile_revision_requests_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "profile_revision_requests_doctor_id_created_at_idx" ON "profile_revision_requests"("doctor_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "profile_revision_requests_facility_id_created_at_idx" ON "profile_revision_requests"("facility_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "profile_revision_requests_status_subject_type_idx" ON "profile_revision_requests"("status", "subject_type");

-- AddForeignKey
ALTER TABLE "profile_revision_requests" ADD CONSTRAINT "profile_revision_requests_doctor_id_fkey" FOREIGN KEY ("doctor_id") REFERENCES "doctors"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "profile_revision_requests" ADD CONSTRAINT "profile_revision_requests_facility_id_fkey" FOREIGN KEY ("facility_id") REFERENCES "healthcare_facilities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Mỗi hồ sơ chỉ có tối đa một bản chỉnh sửa đang chờ (Prisma không khai báo được partial index).
CREATE UNIQUE INDEX "profile_revision_requests_pending_doctor_key"
    ON "profile_revision_requests"("doctor_id")
    WHERE "status" IN ('PENDING_FACILITY_REVIEW', 'PENDING_ADMIN_REVIEW');

CREATE UNIQUE INDEX "profile_revision_requests_pending_facility_key"
    ON "profile_revision_requests"("facility_id")
    WHERE "status" IN ('PENDING_FACILITY_REVIEW', 'PENDING_ADMIN_REVIEW');

-- Đúng một trong hai chủ thể.
ALTER TABLE "profile_revision_requests" ADD CONSTRAINT "profile_revision_requests_subject_check"
    CHECK (
        ("subject_type" = 'DOCTOR' AND "doctor_id" IS NOT NULL AND "facility_id" IS NULL)
        OR ("subject_type" = 'FACILITY' AND "facility_id" IS NOT NULL AND "doctor_id" IS NULL)
    );
