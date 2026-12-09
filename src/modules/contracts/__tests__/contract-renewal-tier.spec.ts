import type {
  ContractsSession,
  IContractsRepository,
} from '../repositories/interfaces/contracts.repository.interface';
import { ContractsServiceImpl } from '../services/impl/contracts.service.impl';
import { PricingPolicyService } from '../../pricing-policy/pricing-policy.service';

/**
 * BE-P06: gia hạn phải dùng hạng CSYT/trình độ CÓ HIỆU LỰC hiện tại của bác sĩ,
 * không dùng lại hạng đã chốt trong snapshot, và phải báo cờ `tierChanged`
 * để màn hình gia hạn cảnh báo thay đổi giá.
 */
describe('Gia hạn hợp đồng – hạng hiệu lực hiện tại + cờ thay đổi (BE-P06)', () => {
  const POLICY_ROW = {
    version: 3,
    facilityTierSurcharges: {
      STANDARD_CLINIC: { homeVisitVnd: 0, videoVnd: 0 },
      PREMIUM_PRIVATE: { homeVisitVnd: 150_000, videoVnd: 50_000 },
      PROVINCIAL: { homeVisitVnd: 100_000, videoVnd: 30_000 },
      CENTRAL: { homeVisitVnd: 200_000, videoVnd: 60_000 },
    },
    doctorGroupSurcharges: {
      BASIC: { homeVisitVnd: 0, videoVnd: 0 },
      GROUP_1: { homeVisitVnd: 50_000, videoVnd: 20_000 },
      GROUP_2: { homeVisitVnd: 100_000, videoVnd: 40_000 },
      GROUP_3: { homeVisitVnd: 200_000, videoVnd: 80_000 },
    },
    note: null,
    createdAt: new Date('2026-12-01T00:00:00Z'),
  };

  const activePkg = {
    id: 'pkg-1',
    lineageCode: 'DONG_HANH',
    version: 1,
    packageName: 'Đồng hành',
    description: 'Chăm sóc gia đình',
    durationMonths: 3,
    basePrice: 1_000_000,
    includedMembers: 2,
    maxMembers: 4,
    additionalMemberMonthlyPrice: 50_000,
    quotaPeriod: 'PER_TERM',
    videoQuotaPolicy: 'FIXED',
    telehealthQuota: 4,
    periodicVisitsQuota: 3,
    status: 'ACTIVE',
    deletedAt: null,
    publishedAt: new Date('2026-01-01T00:00:00.000Z'),
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
  };

  const activePatients = [
    {
      id: 'pat-1',
      fullName: 'Nguyễn Văn A',
      dateOfBirth: new Date('1985-05-10T00:00:00.000Z'),
      gender: 'MALE',
      relationshipToRep: 'SELF',
    },
    {
      id: 'pat-2',
      fullName: 'Trần Thị B',
      dateOfBirth: new Date('1988-08-20T00:00:00.000Z'),
      gender: 'FEMALE',
      relationshipToRep: 'SPOUSE',
    },
  ];

  const actor = {
    id: 'user-family-1',
    role: 'FAMILY_REP' as const,
    familyUnitId: 'family-1',
  };

  function makeOldContract(tiers: {
    facilityTier: string;
    doctorGroup: string;
  }) {
    return {
      id: 'old-ctr-1',
      contractNumber: 'MC-OLD-001',
      familyId: 'family-1',
      facilityId: 'facility-1',
      doctorId: 'doctor-1',
      packageId: 'pkg-old-v1',
      totalAmount: 2_300_000,
      remainingHomeVisits: 2,
      remainingTelehealth: 9,
      startDate: new Date('2026-09-11T00:00:00.000Z'),
      endDate: new Date('2026-12-10T00:00:00.000Z'),
      contractStatus: 'ACTIVE',
      upgradedFromId: null,
      memberCount: 2,
      isDemo: false,
      documensoEnvelopeId: 'env-old',
      documensoItemId: 'item-old',
      familyUnit: {
        id: 'family-1',
        representativeUserId: 'user-family-1',
        homeAddress: '123 Nguyễn Huệ, Q1',
        emergencyPhone: '0901234567',
      },
      facility: {
        id: 'facility-1',
        userId: 'user-fac-1',
        facilityName: 'Bệnh viện Trung ương',
        operationalStatus: 'ACTIVE',
      },
      doctor: {
        id: 'doctor-1',
        userId: 'user-doc-1',
        fullName: 'BS. Lê Văn C',
        onboardingStatus: 'ACTIVE',
        maxPanelCapacity: 5,
        user: { id: 'user-doc-1', fullName: 'BS. Lê Văn C' },
      },
      servicePackage: activePkg,
      billingSnapshot: {
        package: {
          id: 'pkg-old-v1',
          code: 'DONG_HANH',
          name: 'Đồng hành',
          durationMonths: 3,
        },
        members: { requestedCount: 2 },
        pricing: {
          facilityTier: tiers.facilityTier,
          doctorGroup: tiers.doctorGroup,
          totalPriceVnd: 2_300_000,
          basePriceVnd: 1_000_000,
          additionalMembersTotalVnd: 0,
          additionalMemberMonthlyPriceVnd: 50_000,
        },
        benefits: { quotas: { homeVisits: 3, videoConsultations: 4 } },
      },
    };
  }

  function makeSession() {
    const session: Record<string, jest.Mock> = {
      findContractForUpdate: jest.fn(),
      findOpenUpgrade: jest.fn().mockResolvedValue(null),
      hasOtherActiveContract: jest.fn().mockResolvedValue(false),
      findPackage: jest.fn().mockResolvedValue(activePkg),
      findActivePackageByLineage: jest.fn().mockResolvedValue(activePkg),
      countFamilyMembers: jest.fn().mockResolvedValue(2),
      findActivePatientsByFamilyId: jest.fn().mockResolvedValue(activePatients),
      findPendingTermination: jest.fn().mockResolvedValue(null),
      hasPendingMemberAddendum: jest.fn().mockResolvedValue(false),
      getRenewalGraceDays: jest.fn().mockResolvedValue(7),
      lockDoctorAndCountActiveAndHeld: jest.fn().mockResolvedValue({
        doctor: {
          id: 'doctor-1',
          onboardingStatus: 'ACTIVE',
          maxPanelCapacity: 5,
          user: { fullName: 'BS. Lê Văn C' },
        },
        activeAndHeldCount: 2,
      }),
      findContractMembers: jest.fn().mockResolvedValue([]),
    };
    return session;
  }

  function buildService(
    session: Record<string, jest.Mock>,
    opts: {
      doctorDegree?: string | null;
      degreeApproved?: boolean;
      facilityTier?: string;
      facilityVerified?: boolean;
    },
  ) {
    const prisma = {
      pricingPolicy: { findFirst: jest.fn().mockResolvedValue(POLICY_ROW) },
      doctor: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'doctor-1',
          facilityId: 'facility-1',
          doctorDegree: opts.doctorDegree ?? null,
          facility: {
            facilityTier: opts.facilityTier ?? 'CENTRAL',
            facilityTierVerifiedAt:
              opts.facilityVerified === false ? null : new Date(),
          },
          credentials: opts.degreeApproved ? [{ id: 'cred-1' }] : [],
        }),
      },
      healthcareFacility: {
        findUnique: jest.fn().mockResolvedValue({
          facilityTier: opts.facilityTier ?? 'CENTRAL',
          facilityTierVerifiedAt:
            opts.facilityVerified === false ? null : new Date(),
        }),
      },
    };
    const pricingPolicy = new PricingPolicyService(prisma as never);
    const repository: IContractsRepository = {
      transaction: (work) => work(session as unknown as ContractsSession),
    };
    const service = new ContractsServiceImpl(
      repository,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      pricingPolicy,
    );
    return service;
  }

  it('văn bằng bị thu hồi → dùng mức BS hiện tại, tierChanged=true kèm hạng yêu cầu/thực tế', async () => {
    const session = makeSession();
    session.findContractForUpdate.mockResolvedValue(
      makeOldContract({ facilityTier: 'CENTRAL', doctorGroup: 'GROUP_3' }),
    );
    const service = buildService(session, {
      doctorDegree: 'GS',
      degreeApproved: false,
      facilityTier: 'CENTRAL',
      facilityVerified: true,
    });

    const preview = await (service as any).getRenewalPreview(
      actor,
      'old-ctr-1',
    );

    expect(preview.pricing.tierChanged).toBe(true);
    expect(preview.pricing.requestedTiers).toEqual({
      facilityTier: 'CENTRAL',
      doctorGroup: 'GROUP_3',
    });
    expect(preview.pricing.actualTiers).toEqual({
      facilityTier: 'CENTRAL',
      doctorGroup: 'BASIC',
    });
    // CENTRAL + BASIC: 3 × 200k + 4 × 60k = 840k.
    expect(preview.pricing.totalPriceVnd).toBe(1_000_000 + 840_000);
  });

  it('CSYT bị bỏ xác nhận hạng → tính lại theo phòng khám thông thường, tierChanged=true', async () => {
    const session = makeSession();
    session.findContractForUpdate.mockResolvedValue(
      makeOldContract({ facilityTier: 'CENTRAL', doctorGroup: 'GROUP_3' }),
    );
    const service = buildService(session, {
      doctorDegree: 'GS',
      degreeApproved: true,
      facilityTier: 'CENTRAL',
      facilityVerified: false,
    });

    const preview = await (service as any).getRenewalPreview(
      actor,
      'old-ctr-1',
    );

    expect(preview.pricing.tierChanged).toBe(true);
    expect(preview.pricing.actualTiers).toEqual({
      facilityTier: 'STANDARD_CLINIC',
      doctorGroup: 'GROUP_3',
    });
    // STANDARD_CLINIC + GROUP_3: 3 × 200k + 4 × 80k = 920k.
    expect(preview.pricing.totalPriceVnd).toBe(1_000_000 + 920_000);
  });

  it('vẫn đủ điều kiện → tierChanged=false và giá theo chính sách hiện hành', async () => {
    const session = makeSession();
    session.findContractForUpdate.mockResolvedValue(
      makeOldContract({ facilityTier: 'CENTRAL', doctorGroup: 'GROUP_2' }),
    );
    const service = buildService(session, {
      doctorDegree: 'TS',
      degreeApproved: true,
      facilityTier: 'CENTRAL',
      facilityVerified: true,
    });

    const preview = await (service as any).getRenewalPreview(
      actor,
      'old-ctr-1',
    );

    expect(preview.pricing.tierChanged).toBe(false);
    expect(preview.pricing.actualTiers).toEqual({
      facilityTier: 'CENTRAL',
      doctorGroup: 'GROUP_2',
    });
    // CENTRAL + GROUP_2: 3 × 300k + 4 × 100k = 1.300k.
    expect(preview.pricing.totalPriceVnd).toBe(1_000_000 + 1_300_000);
  });
});
