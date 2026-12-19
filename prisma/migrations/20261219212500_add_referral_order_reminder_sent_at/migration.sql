-- AlterTable
ALTER TABLE "referral_orders" ADD COLUMN "reminder_sent_at" TIMESTAMPTZ;

-- CreateIndex
CREATE INDEX "referral_orders_reminder_scan_idx" ON "referral_orders"("status", "issued_at", "reminder_sent_at");
