import { DoctorCredentialType, type Prisma } from '@prisma/client';
import {
  DEFAULT_BASE_DOCTOR_GROUP,
  DEFAULT_BASE_FACILITY_TIER,
  type DoctorPriceGroup,
  type FacilityTier,
  degreesAtLeast,
} from './pricing-tiers';

/**
 * Điều kiện Prisma: bác sĩ đúng hạng CSYT (có hiệu lực) và đạt tối thiểu nhóm trình độ (có hiệu lực).
 * Hỗ trợ lọc động theo bảng catalog (degreeCatalog / academicTitleCatalog) hoặc fallback enum doctorDegree.
 */
export function buildDoctorTierWhere(
  facilityTier?: FacilityTier | null,
  doctorGroup?: DoctorPriceGroup | null,
  options?: {
    includeCatalog?: boolean;
    baseFacilityTier?: string;
    baseDoctorGroup?: string;
    eligibleDoctorGroups?: string[];
    rankMap?: Record<string, number>;
  },
): Prisma.DoctorWhereInput[] {
  const and: Prisma.DoctorWhereInput[] = [];
  const baseFacility = options?.baseFacilityTier ?? DEFAULT_BASE_FACILITY_TIER;
  const baseDoctor = options?.baseDoctorGroup ?? DEFAULT_BASE_DOCTOR_GROUP;

  if (facilityTier) {
    if (options?.includeCatalog) {
      const tierOr: Prisma.HealthcareFacilityWhereInput[] = [
        { facilityTierCatalog: { is: { pricingTier: facilityTier } } },
        { facilityTier },
      ];
      and.push({
        facility:
          facilityTier === baseFacility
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
          facilityTier === baseFacility
            ? {
                OR: [
                  { facilityTier: baseFacility },
                  { facilityTierVerifiedAt: null },
                ],
              }
            : { facilityTier, facilityTierVerifiedAt: { not: null } },
      });
    }
  }

  if (doctorGroup && doctorGroup !== baseDoctor) {
    const fallbackDegrees = degreesAtLeast(doctorGroup, options?.rankMap);
    const credentials = {
      some: {
        credentialType: DoctorCredentialType.DEGREE,
        platformApproved: true,
      },
    };
    if (options?.eligibleDoctorGroups && options.eligibleDoctorGroups.length > 0) {
      const degreeConds: Prisma.DoctorWhereInput[] = [
        { degreeCatalog: { is: { priceGroup: { in: options.eligibleDoctorGroups } } } },
        {
          academicTitleCatalog: {
            is: { priceGroup: { in: options.eligibleDoctorGroups } },
          },
        },
      ];
      if (fallbackDegrees.length > 0) {
        degreeConds.push({ doctorDegree: { in: fallbackDegrees } });
      }
      and.push({ OR: degreeConds, credentials });
    } else if (fallbackDegrees.length > 0) {
      and.push({ doctorDegree: { in: fallbackDegrees }, credentials });
    }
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
