import { ContractsServiceImpl } from '../services/impl/contracts.service.impl';
import { PricingPolicyService } from '../../pricing-policy/pricing-policy.service';
import { buildDocumensoContractFieldValues } from '../templates/build-documenso-contract-html';

/**
 * Luồng tạo hợp đồng ban đầu có phụ thu theo hạng CSYT + trình độ bác sĩ.
 * Dùng PricingPolicyService thật (Prisma giả lập) để kiểm tra cả quy tắc "hạng có hiệu lực".
 */

// Gói 3 tháng: 3 lượt tại nhà, 4 lượt video, gồm 3 người.
const mockPackage = {
  id: 'pkg-1',
  lineageCode: 'DONG_HANH',
  version: 1,
  packageName: 'Đồng hành',
  description: 'Chăm sóc gia đình',
  durationMonths: 3,
  basePrice: '2850000',
  includedMembers: 3,
  maxMembers: 6,
  additionalMemberMonthlyPrice: '75000',
  quotaPeriod: 'PER_TERM',
  periodicVisitsQuota: 3,
  telehealthQuota: 4,
  status: 'ACTIVE',
  deletedAt: null,
  createdAt: new Date(),
  updatedAt: new Date(),
  publishedAt: new Date(),
};
const mockFacility = {
  id: 'fac-1',
  userId: 'facility-user-1',
  facilityName: 'BV Tỉnh A',
  verificationStatus: 'ACTIVE',
};
const mockDoctor = {
  id: 'doc-1',
  userId: 'doctor-user-1',
  facilityId: 'fac-1',
  doctorName: 'BS. An',
  onboardingStatus: 'ACTIVE',
  activePanelCount: 1,
  maxPanelCapacity: 5,
  user: { id: 'doctor-user-1', email: 'doc@famidoc.vn', fullName: 'BS. An' },
  credentials: [],
};
const mockFamily = {
  id: 'fam-1',
  representativeUserId: 'user-rep-1',
  homeAddress: '12 Nguyễn Huệ, Quận 1, TP.HCM',
  emergencyPhone: '0901234567',
  status: 'ACTIVE',
  representativeUser: { id: 'user-rep-1', email: 'family@famidoc.vn', fullName: 'Nguyễn Văn A' },
};
const familyRep = { id: 'user-rep-1', role: 'FAMILY_REP', familyUnitId: 'fam-1' };

const rate = (homeVisitVnd: number, videoVnd: number) => ({ homeVisitVnd, videoVnd });
const POLICY_ROW = {
  version: 3,
  facilityTierSurcharges: {
    STANDARD_CLINIC: rate(0, 0),
    PREMIUM_PRIVATE: rate(150_000, 50_000),
    PROVINCIAL: rate(100_000, 30_000),
    CENTRAL: rate(200_000, 60_000),
  },
  doctorGroupSurcharges: {
    BASIC: rate(0, 0),
    GROUP_1: rate(50_000, 20_000),
    GROUP_2: rate(100_000, 40_000),
    GROUP_3: rate(200_000, 80_000),
  },
  note: null,
  createdAt: new Date('2026-12-01T00:00:00Z'),
};

interface DoctorProfileOpts {
  degree?: string | null;
  degreeApproved?: boolean;
  facilityTier?: string;
  facilityVerified?: boolean;
}

function buildService(opts: {
  policy?: typeof POLICY_ROW | null;
  doctor?: DoctorProfileOpts;
  matchingSession?: Record<string, unknown> | null;
}) {
  const d = opts.doctor ?? {};
  const prisma = {
    pricingPolicy: {
      findFirst: jest.fn().mockResolvedValue(opts.policy === undefined ? POLICY_ROW : opts.policy),
    },
    doctor: {
      findUnique: jest.fn().mockResolvedValue({
        id: 'doc-1',
        facilityId: 'fac-1',
        doctorDegree: d.degree ?? null,
        facility: {
          facilityTier: d.facilityTier ?? 'STANDARD_CLINIC',
          facilityTierVerifiedAt: d.facilityVerified ? new Date() : null,
        },
        credentials: d.degreeApproved ? [{ id: 'cred-1' }] : [],
      }),
    },
    healthcareFacility: {
      findUnique: jest.fn().mockResolvedValue({
        facilityTier: d.facilityTier ?? 'STANDARD_CLINIC',
        facilityTierVerifiedAt: d.facilityVerified ? new Date() : null,
      }),
    },
  };
  const pricingPolicy = new PricingPolicyService(prisma as never);

  const makePatients = (count: number) =>
    Array.from({ length: count }, (_, idx) => ({
      id: `p-${idx + 1}`,
      familyId: 'fam-1',
      fullName: `Thành viên ${idx + 1}`,
      dateOfBirth: new Date('1990-01-01'),
      gender: 'MALE',
      relationshipToHead: idx === 0 ? 'SELF' : 'OTHER',
      status: 'ACTIVE',
      chronicDiseases: null,
      allergies: [],
      chronicConditions: [],
      documents: [],
    }));
  const allPatients = makePatients(6);
  const slotLedger = {
    listOccupied: jest.fn().mockResolvedValue([]),
    listFamilyBusyDates: jest.fn().mockResolvedValue([]),
    listContractBusyDates: jest.fn().mockResolvedValue([]),
    hold: jest.fn().mockResolvedValue(undefined),
  };
  const createMedicalContract = jest.fn().mockImplementation(async (data) => ({
    id: 'contract-1',
    ...data,
    familyUnit: mockFamily,
    facility: mockFacility,
    doctor: mockDoctor,
    servicePackage: mockPackage,
  }));
  const session = {
    getTx: () => ({}),
    findPackage: jest.fn().mockResolvedValue(mockPackage),
    lockDoctorAndCountActiveAndHeld: jest
      .fn()
      .mockResolvedValue({ doctor: mockDoctor, activeAndHeldCount: 1 }),
    findFacilityById: jest.fn().mockResolvedValue(mockFacility),
    findActiveStaffingContract: jest.fn().mockResolvedValue({ id: 'staff-1', status: 'ACTIVE' }),
    findFamilyById: jest.fn().mockResolvedValue(mockFamily),
    findPatientsByIdsAndFamilyId: jest
      .fn()
      .mockImplementation(async (ids: string[]) =>
        allPatients
          .filter((p) => ids.includes(p.id))
          .map((p) => ({
            id: p.id,
            fullName: p.fullName,
            relationshipToHead: p.relationshipToHead,
          })),
      ),
    findPatientsWithClinicalProfile: jest
      .fn()
      .mockImplementation(async (ids: string[]) =>
        allPatients.filter((p) => ids.includes(p.id)),
      ),
    findOpenContractsWithMembersForFamily: jest.fn().mockResolvedValue([]),
    getMaxOpenContractsPerFamily: jest.fn().mockResolvedValue(3),
    createContractMembers: jest.fn().mockResolvedValue(undefined),
    createMedicalContract,
    findOpenContractForFamily: jest.fn().mockResolvedValue(null),
    recordChange: jest.fn().mockResolvedValue(undefined),
    findMatchingSessionById: jest.fn().mockResolvedValue(opts.matchingSession ?? null),
    markMatchingSessionConfirmed: jest.fn().mockResolvedValue(undefined),
  };
  const service = new ContractsServiceImpl(
    { transaction: jest.fn().mockImplementation(async (cb) => cb(session as any)) } as any,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    slotLedger as any,
    pricingPolicy,
  );
  return { service, createMedicalContract };
}

const matchedSession = (tiers: { facilityTier: string | null; doctorGroup: string | null }) => ({
  id: 'sess-1',
  userId: 'user-rep-1',
  status: 'MATCHED',
  expiresAt: new Date(Date.now() + 3_600_000),
  packageId: 'pkg-1',
  matchedDoctorId: 'doc-1',
  inferredFacilityId: 'fac-1',
  memberCount: 3,
  requestedFacilityTier: tiers.facilityTier,
  requestedDoctorGroup: tiers.doctorGroup,
});

function snapshotPricing(createMedicalContract: jest.Mock) {
  expect(createMedicalContract).toHaveBeenCalledTimes(1);
  return createMedicalContract.mock.calls[0][0].billingSnapshot.pricing;
}

const intakeFor = (count: number) => {
  const patientIds = Array.from({ length: count }, (_, idx) => `p-${idx + 1}`);
  return {
    memberCount: count,
    patientIds,
    memberHealthDeclarations: patientIds.map((patientId) => ({
      patientId,
      noKnownChronicConditions: true,
      noKnownAllergies: true,
    })),
    homeVisitAddress: '12 Nguyễn Huệ, Quận 1, TP.HCM',
  };
};

describe('Hợp đồng ban đầu – phụ thu theo hạng CSYT + trình độ bác sĩ', () => {
  beforeAll(() => {
    jest.useFakeTimers().setSystemTime(new Date('2026-12-01T03:00:00.000Z'));
  });
  afterAll(() => jest.useRealTimers());

  it('chọn thẳng bác sĩ TS (đã duyệt văn bằng) ở CSYT tỉnh đã xác nhận → cộng phụ thu theo hạng thật', async () => {
    const { service, createMedicalContract } = buildService({
      doctor: { degree: 'TS', degreeApproved: true, facilityTier: 'PROVINCIAL', facilityVerified: true },
    });
    await service.createInitialMedicalContract(familyRep as any, {
      packageId: 'pkg-1',
      doctorId: 'doc-1',
      ...intakeFor(4),
    } as any);

    const pricing = snapshotPricing(createMedicalContract);
    // 3 lượt × (100k + 100k) + 4 video × (30k + 40k) = 880k; thêm 1 người × 75k × 3 tháng = 225k
    expect(pricing).toMatchObject({
      facilityTier: 'PROVINCIAL',
      doctorGroup: 'GROUP_2',
      pricingPolicyVersion: 3,
      doctorSurchargePerVisitVnd: 200_000,
      tierSurchargePerVideoVnd: 70_000,
      doctorSurchargeTotalVnd: 880_000,
      additionalMembersTotalVnd: 225_000,
      totalPriceVnd: 2_850_000 + 225_000 + 880_000,
    });
  });

  it('văn bằng chưa duyệt và hạng CSYT chưa xác nhận → tính mức cơ bản', async () => {
    const { service, createMedicalContract } = buildService({
      doctor: { degree: 'PGS', degreeApproved: false, facilityTier: 'CENTRAL', facilityVerified: false },
    });
    await service.createInitialMedicalContract(familyRep as any, {
      packageId: 'pkg-1',
      doctorId: 'doc-1',
      ...intakeFor(3),
    } as any);

    expect(snapshotPricing(createMedicalContract)).toMatchObject({
      facilityTier: 'STANDARD_CLINIC',
      doctorGroup: 'BASIC',
      doctorSurchargeTotalVnd: 0,
      totalPriceVnd: 2_850_000,
    });
  });

  it('qua phiên ghép có chọn hạng → tính theo hạng gia đình chọn (bác sĩ cao hơn yêu cầu vẫn hợp lệ)', async () => {
    const { service, createMedicalContract } = buildService({
      doctor: { degree: 'TS', degreeApproved: true, facilityTier: 'PROVINCIAL', facilityVerified: true },
      matchingSession: matchedSession({ facilityTier: 'PROVINCIAL', doctorGroup: 'GROUP_1' }),
    });
    await service.createInitialMedicalContract(familyRep as any, {
      matchingSessionId: 'sess-1',
      ...intakeFor(3),
    } as any);

    // Gia đình chọn nhóm 1: 3 × (100k + 50k) + 4 × (30k + 20k) = 650k
    expect(snapshotPricing(createMedicalContract)).toMatchObject({
      facilityTier: 'PROVINCIAL',
      doctorGroup: 'GROUP_1',
      doctorSurchargeTotalVnd: 650_000,
      totalPriceVnd: 2_850_000 + 650_000,
    });
  });

  it('bác sĩ không đạt hạng gia đình đã chọn → 409 PRICING_TIER_NOT_MET, không tạo hợp đồng', async () => {
    const { service, createMedicalContract } = buildService({
      doctor: { degree: 'CKI', degreeApproved: true, facilityTier: 'PROVINCIAL', facilityVerified: true },
      matchingSession: matchedSession({ facilityTier: 'CENTRAL', doctorGroup: 'GROUP_2' }),
    });
    await expect(
      service.createInitialMedicalContract(familyRep as any, {
        matchingSessionId: 'sess-1',
        ...intakeFor(3),
      } as any),
    ).rejects.toMatchObject({
      errorCode: 'PRICING_TIER_NOT_MET',
      conditions: [
        expect.objectContaining({ code: 'TIER_FACILITY' }),
        expect.objectContaining({ code: 'TIER_DOCTOR' }),
      ],
    });
    expect(createMedicalContract).not.toHaveBeenCalled();
  });

  it('phiên ghép cũ không chọn hạng → tính theo hạng thật của bác sĩ (khớp báo giá)', async () => {
    const { service, createMedicalContract } = buildService({
      doctor: { degree: 'TS', degreeApproved: true, facilityTier: 'PROVINCIAL', facilityVerified: true },
      matchingSession: matchedSession({ facilityTier: null, doctorGroup: null }),
    });
    await service.createInitialMedicalContract(familyRep as any, {
      matchingSessionId: 'sess-1',
      ...intakeFor(3),
    } as any);

    expect(snapshotPricing(createMedicalContract)).toMatchObject({
      facilityTier: 'PROVINCIAL',
      doctorGroup: 'GROUP_2',
      doctorSurchargeTotalVnd: 880_000,
    });
  });

  it('chưa có chính sách giá → không phụ thu', async () => {
    const { service, createMedicalContract } = buildService({
      policy: null,
      doctor: { degree: 'GS', degreeApproved: true, facilityTier: 'CENTRAL', facilityVerified: true },
    });
    await service.createInitialMedicalContract(familyRep as any, {
      packageId: 'pkg-1',
      doctorId: 'doc-1',
      ...intakeFor(3),
    } as any);

    expect(snapshotPricing(createMedicalContract)).toMatchObject({
      doctorSurchargeTotalVnd: 0,
      totalPriceVnd: 2_850_000,
    });
  });
});

describe('Hợp đồng PDF – dòng phụ thu theo hạng', () => {
  const baseInput = {
    contractNumber: 'MC-1',
    createdAt: new Date('2026-12-01'),
    durationMonths: 3,
    pkg: {
      packageName: 'Đồng hành',
      lineageCode: 'DONG_HANH',
      includedMembers: 3,
      periodicVisitsQuota: 3,
      telehealthQuota: 4,
      description: '',
    },
    memberCount: 3,
    family: { representativeUser: { fullName: 'A' } },
    facility: { facilityName: 'BV Tỉnh A' },
    doctor: { doctorName: 'BS. An' },
  } as any;

  it('có phụ thu → ghi rõ hạng, số lượt × đơn giá và tổng', () => {
    const values = buildDocumensoContractFieldValues({
      ...baseInput,
      pricing: {
        basePriceVnd: 2_850_000,
        additionalMemberTotalVnd: 0,
        additionalMemberUnitPriceVnd: 225_000,
        totalPriceVnd: 3_730_000,
        tierSurcharge: {
          facilityTierLabel: 'CSYT tuyến tỉnh/huyện',
          doctorGroupLabel: 'CKII / Tiến sĩ',
          homeVisits: 3,
          homeVisitPerVisitVnd: 200_000,
          videoConsultations: 4,
          videoPerVisitVnd: 70_000,
          totalVnd: 880_000,
        },
      },
    });
    expect(values.tier_surcharge_summary).toContain('CSYT tuyến tỉnh/huyện · CKII / Tiến sĩ');
    expect(values.tier_surcharge_summary).toContain('3 lượt tại nhà x 200.000 VNĐ');
    expect(values.tier_surcharge_summary).toContain('4 lượt video x 70.000 VNĐ');
    expect(values.tier_surcharge_total_vnd).toBe('880.000');
    expect(values.total_price_vnd).toBe('3.730.000');
  });

  it('không phụ thu → ghi "Mức cơ bản"', () => {
    const values = buildDocumensoContractFieldValues({
      ...baseInput,
      pricing: {
        basePriceVnd: 2_850_000,
        additionalMemberTotalVnd: 0,
        additionalMemberUnitPriceVnd: 225_000,
        totalPriceVnd: 2_850_000,
      },
    });
    expect(values.tier_surcharge_summary).toBe('Mức cơ bản (không phụ thu)');
    expect(values.tier_surcharge_total_vnd).toBe('0');
  });
});
