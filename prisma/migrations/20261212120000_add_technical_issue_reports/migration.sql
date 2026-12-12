-- CreateEnum
CREATE TYPE "TechnicalIssueArea" AS ENUM ('VIDEO_CALL', 'CHAT', 'MEDICAL_RECORD', 'OTHER');

-- CreateEnum
CREATE TYPE "TechnicalIssueStatus" AS ENUM ('OPEN', 'IN_REVIEW', 'RESOLVED', 'CLOSED');

-- CreateTable
CREATE TABLE "technical_issue_reports" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "report_code" VARCHAR(30) NOT NULL,
    "reporter_user_id" UUID NOT NULL,
    "reporter_role" VARCHAR(30) NOT NULL,
    "encounter_id" UUID,
    "area" "TechnicalIssueArea" NOT NULL,
    "issue_type" VARCHAR(40) NOT NULL,
    "description" TEXT NOT NULL,
    "context" JSONB NOT NULL DEFAULT '{}',
    "status" "TechnicalIssueStatus" NOT NULL DEFAULT 'OPEN',
    "resolution_note" TEXT,
    "resolved_by_user_id" UUID,
    "resolved_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "technical_issue_reports_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "technical_issue_reports_report_code_key" ON "technical_issue_reports"("report_code");

-- CreateIndex
CREATE INDEX "idx_technical_issues_status_created" ON "technical_issue_reports"("status", "created_at" DESC);

-- CreateIndex
CREATE INDEX "idx_technical_issues_reporter_created" ON "technical_issue_reports"("reporter_user_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "idx_technical_issues_encounter" ON "technical_issue_reports"("encounter_id");

-- AddForeignKey
ALTER TABLE "technical_issue_reports" ADD CONSTRAINT "technical_issue_reports_reporter_user_id_fkey" FOREIGN KEY ("reporter_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "technical_issue_reports" ADD CONSTRAINT "technical_issue_reports_resolved_by_user_id_fkey" FOREIGN KEY ("resolved_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "technical_issue_reports" ADD CONSTRAINT "technical_issue_reports_encounter_id_fkey" FOREIGN KEY ("encounter_id") REFERENCES "encounters"("id") ON DELETE SET NULL ON UPDATE CASCADE;

