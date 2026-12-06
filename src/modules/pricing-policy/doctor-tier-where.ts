import {
  DoctorCredentialType,
  DoctorPriceGroup,
  FacilityTier,
  type Prisma,
} from '@prisma/client';
import { degreesAtLeast } from './pricing-tiers';

/**
 * Điều kiện Prisma: bác sĩ đúng hạng CSYT (có hiệu lực) và đạt tối thiểu nhóm trình độ (có hiệu lực).
 * Khớp với effectiveFacilityTier / effectiveDoctorGroup trong pricing-tiers.ts.
 */
export function buildDoctorTierWhere(
  facilityTier?: FacilityTier | null,
  doctorGroup?: DoctorPriceGroup | null,
): Prisma.DoctorWhereInput[] {
  const and: Prisma.DoctorWhereInput[] = [];
  if (facilityTier) {
    and.push({
      facility:
        facilityTier === FacilityTier.STANDARD_CLINIC
          ? {
              OR: [
                { facilityTier: FacilityTier.STANDARD_CLINIC },
                { facilityTierVerifiedAt: null },
              ],
            }
          : { facilityTier, facilityTierVerifiedAt: { not: null } },
    });
  }
  if (doctorGroup && doctorGroup !== DoctorPriceGroup.BASIC) {
    and.push({
      doctorDegree: { in: degreesAtLeast(doctorGroup) },
      credentials: {
        some: {
          credentialType: DoctorCredentialType.DEGREE,
          platformApproved: true,
        },
      },
    });
  }
  return and;
}
