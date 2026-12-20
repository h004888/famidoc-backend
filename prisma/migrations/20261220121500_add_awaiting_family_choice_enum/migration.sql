-- Add AWAITING_FAMILY_CHOICE status to DoctorContinuityIncidentStatus enum
ALTER TYPE "DoctorContinuityIncidentStatus" ADD VALUE IF NOT EXISTS 'AWAITING_FAMILY_CHOICE';
