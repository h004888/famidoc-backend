-- AlterTable
ALTER TABLE "encounters" ADD COLUMN IF NOT EXISTS "reminder_30m_overdue_sent_at" TIMESTAMPTZ;
