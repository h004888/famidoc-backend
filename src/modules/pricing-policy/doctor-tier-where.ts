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
  options?: { includeCatalog?: boolean },
): Prisma.DoctorWhereInput[] {
  const and: Prisma.DoctorWhereInput[] = [];
  if (facilityTier) {
    if (options?.includeCatalog) {
      const tierOr: Prisma.HealthcareFacilityWhereInput[] = [
        { facilityTierCatalog: { is: { pricingTier: facilityTier } } },
        { facilityTier },
      ];
      and.push({
        facility:
          facilityTier === FacilityTier.STANDARD_CLINIC
            ? {
                OR: [...tierOr, { facilityTierVerifiedAt: null }],
              }
            : {
                facilityTierVerifiedAt: { not: null },
                OR: tierOr,
              },
      });
    } else {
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

/**
 * Helper dùng chung giữa Matching và Public Directory để lọc theo specialtyId (bảng nối)
 * hoặc từ khóa chuyên khoa tự do (tương thích ngược).
 */
export function buildSpecialtyWhere(
  specialtyId?: string | null,
  keyword?: string | null,
): Prisma.DoctorWhereInput | undefined {
  if (specialtyId) {
    return { doctorSpecialties: { some: { specialtyId } } };
  }
  const trimmed = keyword?.trim();
  if (!trimmed) return undefined;
  return {
    OR: [
      { specialty: { contains: trimmed, mode: 'insensitive' } },
      {
        doctorSpecialties: {
          some: {
            specialty: { nameVi: { contains: trimmed, mode: 'insensitive' } },
          },
        },
      },
    ],
  };
}
