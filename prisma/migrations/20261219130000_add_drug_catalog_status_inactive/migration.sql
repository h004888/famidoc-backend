-- Add INACTIVE status for soft-deleting drug catalog items referenced by historical prescriptions
ALTER TYPE "DrugCatalogStatus" ADD VALUE IF NOT EXISTS 'INACTIVE';
