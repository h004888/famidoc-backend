-- AlterTable
ALTER TABLE "PaymentSettingsRevision"
ADD COLUMN "changeSummary" TEXT;

-- AddForeignKey
ALTER TABLE "PaymentSettingsRevision"
ADD CONSTRAINT "PaymentSettingsRevision_createdBy_fkey"
FOREIGN KEY ("createdBy") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- CreateIndex
CREATE INDEX "PaymentSettingsRevision_environment_createdAt_idx"
ON "PaymentSettingsRevision"("environment", "createdAt" DESC);

-- AddCheckConstraints (NOT VALID to avoid failing on legacy rows, then VALIDATE where safe)
ALTER TABLE "PaymentSettingsRevision"
ADD CONSTRAINT "PaymentSettingsRevision_environment_check"
CHECK ("environment" IN ('LIVE', 'TEST')) NOT VALID;

ALTER TABLE "PaymentSettingsRevision"
ADD CONSTRAINT "PaymentSettingsRevision_accountNumber_check"
CHECK ("accountNumber" ~ '^[0-9]{5,19}$') NOT VALID;

ALTER TABLE "PaymentSettingsRevision"
ADD CONSTRAINT "PaymentSettingsRevision_authMethod_check"
CHECK ("authMethod" IN ('hmac', 'apikey')) NOT VALID;

ALTER TABLE "PaymentSettingsRevision"
ADD CONSTRAINT "PaymentSettingsRevision_gateway_check"
CHECK (char_length(trim("gateway")) BETWEEN 1 AND 100) NOT VALID;

-- AlterTable
ALTER TABLE "PaymentConfigurationTestSession"
ADD COLUMN "confirmRealMoney" BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE "PaymentConfigurationTestSession"
ADD CONSTRAINT "PaymentConfigurationTestSession_amountVnd_check"
CHECK ("amountVnd" BETWEEN 1000 AND 100000) NOT VALID;
