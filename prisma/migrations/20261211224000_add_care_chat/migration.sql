-- CreateTable
CREATE TABLE IF NOT EXISTS "care_conversations" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "contract_id" UUID NOT NULL,
    "family_id" UUID NOT NULL,
    "last_message_at" TIMESTAMPTZ,
    "last_message_preview" VARCHAR(255),
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "care_conversations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "care_messages" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "conversation_id" UUID NOT NULL,
    "sender_user_id" UUID,
    "sender_role" VARCHAR(20) NOT NULL,
    "sender_name" VARCHAR(150) NOT NULL,
    "content" TEXT,
    "attachment_key" VARCHAR(500),
    "attachment_name" VARCHAR(255),
    "attachment_mime_type" VARCHAR(100),
    "attachment_size_bytes" INTEGER,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "care_messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "care_read_cursors" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "conversation_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "last_read_message_id" UUID,
    "last_read_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "care_read_cursors_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "care_conversations_contract_id_key" ON "care_conversations"("contract_id");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "idx_care_conversations_family_last_msg" ON "care_conversations"("family_id", "last_message_at" DESC);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "idx_care_messages_conv_created_id" ON "care_messages"("conversation_id", "created_at", "id");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "idx_care_read_cursors_user_id" ON "care_read_cursors"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "uq_care_read_cursors_conv_user" ON "care_read_cursors"("conversation_id", "user_id");

-- AddForeignKey
ALTER TABLE "care_conversations" DROP CONSTRAINT IF EXISTS "care_conversations_contract_id_fkey";
ALTER TABLE "care_conversations" ADD CONSTRAINT "care_conversations_contract_id_fkey" FOREIGN KEY ("contract_id") REFERENCES "medical_contracts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "care_conversations" DROP CONSTRAINT IF EXISTS "care_conversations_family_id_fkey";
ALTER TABLE "care_conversations" ADD CONSTRAINT "care_conversations_family_id_fkey" FOREIGN KEY ("family_id") REFERENCES "family_units"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "care_messages" DROP CONSTRAINT IF EXISTS "care_messages_conversation_id_fkey";
ALTER TABLE "care_messages" ADD CONSTRAINT "care_messages_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "care_conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "care_messages" DROP CONSTRAINT IF EXISTS "care_messages_sender_user_id_fkey";
ALTER TABLE "care_messages" ADD CONSTRAINT "care_messages_sender_user_id_fkey" FOREIGN KEY ("sender_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "care_read_cursors" DROP CONSTRAINT IF EXISTS "care_read_cursors_conversation_id_fkey";
ALTER TABLE "care_read_cursors" ADD CONSTRAINT "care_read_cursors_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "care_conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "care_read_cursors" DROP CONSTRAINT IF EXISTS "care_read_cursors_user_id_fkey";
ALTER TABLE "care_read_cursors" ADD CONSTRAINT "care_read_cursors_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
