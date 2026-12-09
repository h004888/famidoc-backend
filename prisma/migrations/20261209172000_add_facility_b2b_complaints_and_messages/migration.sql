-- AlterTable: allow B2B facility-to-platform complaints (nullable medical contract_id & target_user_id, add b2b_contract_id)
ALTER TABLE "complaints"
  ALTER COLUMN "contract_id" DROP NOT NULL,
  ALTER COLUMN "target_user_id" DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS "b2b_contract_id" UUID;

-- CreateTable: complaint_messages for 2-way negotiation between Facility and Platform Admin
CREATE TABLE IF NOT EXISTS "complaint_messages" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "complaint_id" UUID NOT NULL,
  "sender_user_id" UUID NOT NULL,
  "sender_role" VARCHAR(30) NOT NULL,
  "body" TEXT NOT NULL,
  "attachment_keys" JSONB,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "complaint_messages_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "idx_complaints_b2b_contract_id" ON "complaints"("b2b_contract_id");
CREATE INDEX IF NOT EXISTS "idx_complaint_messages_complaint_created" ON "complaint_messages"("complaint_id", "created_at");

-- AddForeignKey
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'complaints_b2b_contract_id_fkey'
  ) THEN
    ALTER TABLE "complaints"
      ADD CONSTRAINT "complaints_b2b_contract_id_fkey"
      FOREIGN KEY ("b2b_contract_id") REFERENCES "b2b_staffing_contracts"("id")
      ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'complaint_messages_complaint_id_fkey'
  ) THEN
    ALTER TABLE "complaint_messages"
      ADD CONSTRAINT "complaint_messages_complaint_id_fkey"
      FOREIGN KEY ("complaint_id") REFERENCES "complaints"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'complaint_messages_sender_user_id_fkey'
  ) THEN
    ALTER TABLE "complaint_messages"
      ADD CONSTRAINT "complaint_messages_sender_user_id_fkey"
      FOREIGN KEY ("sender_user_id") REFERENCES "users"("id")
      ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;
