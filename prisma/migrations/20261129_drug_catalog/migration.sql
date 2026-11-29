-- CreateEnum
CREATE TYPE "DrugCatalogStatus" AS ENUM ('ACTIVE', 'PENDING_REVIEW', 'REJECTED');

-- CreateTable
CREATE TABLE "drug_catalog_items" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "registration_number" VARCHAR(50),
    "brand_name" VARCHAR(255) NOT NULL,
    "active_ingredient" VARCHAR(500) NOT NULL,
    "strength" VARCHAR(255) NOT NULL,
    "dosage_form" VARCHAR(150) NOT NULL,
    "packaging" VARCHAR(255),
    "manufacturer" VARCHAR(255),
    "unit" VARCHAR(50) NOT NULL,
    "status" "DrugCatalogStatus" NOT NULL DEFAULT 'ACTIVE',
    "created_by_doctor_id" UUID,
    "facility_id" UUID,
    "merged_into_id" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "drug_catalog_items_pkey" PRIMARY KEY ("id")
);

-- AlterTable
ALTER TABLE "prescription_details" ADD COLUMN "drug_catalog_item_id" UUID;

-- CreateIndex
CREATE UNIQUE INDEX "drug_catalog_items_registration_number_key" ON "drug_catalog_items"("registration_number");
CREATE INDEX "drug_catalog_items_brand_name_idx" ON "drug_catalog_items"("brand_name");
CREATE INDEX "drug_catalog_items_active_ingredient_idx" ON "drug_catalog_items"("active_ingredient");
CREATE INDEX "prescription_details_drug_catalog_item_id_idx" ON "prescription_details"("drug_catalog_item_id");

-- AddForeignKey
ALTER TABLE "prescription_details" ADD CONSTRAINT "prescription_details_drug_catalog_item_id_fkey" FOREIGN KEY ("drug_catalog_item_id") REFERENCES "drug_catalog_items"("id") ON DELETE SET NULL ON UPDATE CASCADE;
