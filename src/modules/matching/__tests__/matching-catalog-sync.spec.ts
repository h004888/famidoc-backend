import { FacilityTier } from '../../pricing-policy/pricing-tiers';
import { buildDoctorTierWhere } from '../../pricing-policy/doctor-tier-where';
import { PricingPolicyService } from '../../pricing-policy/pricing-policy.service';
import { DoctorMatchingService } from '../services/doctor-matching.service';

describe('Matching & Public catalog sync', () => {
  describe('buildDoctorTierWhere with includeCatalog', () => {
    it('filters facility via facilityTierCatalog.pricingTier alongside legacy facilityTier', () => {
      const clauses = buildDoctorTierWhere(FacilityTier.CENTRAL, undefined, {
        includeCatalog: true,
      });

      expect(clauses).toEqual([
        {
          facility: {
            facilityTierVerifiedAt: { not: null },
            OR: [
              { facilityTierCatalog: { is: { pricingTier: 'CENTRAL' } } },
              { facilityTier: 'CENTRAL' },
            ],
          },
        },
      ]);
    });
  });

  describe('DoctorMatchingService.loadOpenMatchingCandidates', () => {
    let service: DoctorMatchingService;
    let prisma: any;

    beforeEach(async () => {
      prisma = {
        doctor: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: 'doc-1',
              userId: 'u-1',
              facilityId: 'fac-1',
              doctorName: 'BS. Nguyễn Văn A',
              specialty: 'Y học gia đình',
              academicTitle: 'BS. CKI',
              experienceYears: 8,
              clinicalTier: 'STANDARD',
              bio: 'Chuyên gia Y học gia đình',
              activePanelCount: 1,
              maxPanelCapacity: 5,
              ratingAvg: '4.90',
              totalReviews: 12,
              facility: {
                id: 'fac-1',
                facilityName: 'BV Famidoc',
                address: 'Hà Nội',
                hotline: '19001000',
              },
              user: { avatarUrl: null },
              treatedCases: [{ summary: 'Quản lý tăng huyết áp' }],
              doctorSpecialties: [
                {
                  isPrimary: true,
                  specialty: {
                    id: 'sp-1',
                    code: 'FAMILY_MEDICINE',
                    nameVi: 'Y học gia đình',
                  },
                },
              ],
            },
          ]),
        },
        medicalContract: {
          findMany: jest.fn().mockResolvedValue([]),
          groupBy: jest.fn().mockResolvedValue([]),
        },
      };

      service = new DoctorMatchingService(
        prisma,
        {} as any,
        {} as any,
        {} as any,
        new PricingPolicyService(prisma),
      );
    });

    it('filters by requestedSpecialtyId via doctorSpecialties.some and scores specialty keyword match', async () => {
      const result = await (service as any).loadOpenMatchingCandidates(
        {
          familyUnitId: 'fam-1',
          memberCount: 3,
          requestedSpecialtyId: 'sp-1',
        },
        null,
        'Hà Nội',
        ['Y học gia đình'],
      );

      expect(prisma.doctor.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            doctorSpecialties: { some: { specialtyId: 'sp-1' } },
          }),
          include: expect.objectContaining({
            doctorSpecialties: { include: { specialty: true } },
          }),
        }),
      );

      expect(result.openCandidates).toHaveLength(1);
      expect(result.openCandidates[0].specialtyKeywordMatch).toBeGreaterThan(0);
    });
  });
});
