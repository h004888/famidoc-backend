import { ConflictException } from '@nestjs/common';
import { activateAddendumRights } from '../activation/activate-addendum';
import { ContractsServiceImpl } from '../services/impl/contracts.service.impl';

const familyRep = {
  id: 'u-rep',
  role: 'FAMILY_REP',
  familyUnitId: 'fam-1',
  email: 'rep@example.com',
  fullName: 'Nguyễn Minh',
};

const basePackage = {
  id: 'pkg-1',
  packageCode: 'FAM-STD-12',
  packageName: 'Gói Chăm sóc Gia đình 12 tháng',
  lineageCode: 'FAM-STD',
  version: 1,
  description: 'Gói chuẩn',
  durationMonths: 12,
  basePrice: 12_000_000,
  includedMembers: 2,
  maxMembers: 6,
  additionalMemberMonthlyPrice: 200_000,
  quotaPeriod: 'PER_TERM',
  videoQuotaPolicy: 'FIXED',
  periodicVisitsQuota: 12,
  telehealthQuota: 24,
  homeVisitUnitPrice: 500_000,
  status: 'ACTIVE',
  deletedAt: null,
  createdAt: new Date('2026-01-01'),
  updatedAt: new Date('2026-01-01'),
  publishedAt: new Date('2026-01-01'),
};

const billingSnapshot = {
  package: {
    id: 'pkg-1',
    code: 'FAM-STD',
    version: 1,
    name: 'Gói Chăm sóc Gia đình 12 tháng',
    durationMonths: 12,
    priceVnd: 12_000_000,
  },
  members: {
    count: 2,
    includedCount: 2,
    additionalCount: 0,
    maxCount: 6,
    additionalMemberMonthlyPriceVnd: 200_000,
  },
  pricing: {
    basePriceVnd: 12_000_000,
    additionalMemberMonthlyPriceVnd: 200_000,
    additionalMembersTotalVnd: 0,
    totalPriceVnd: 12_000_000,
    currency: 'VND',
  },
  benefits: {
    quotaPeriod: 'PER_TERM',
    quotas: { homeVisits: 12, videoConsultations: 24 },
    homeVisitUnitPriceVnd: 500_000,
  },
};

function makeContract2(overrides: Record<string, unknown> = {}) {
  const now = new Date();
  return {
    id: 'ctr-2',
    contractNumber: 'MC-PARENTS-02',
    familyId: 'fam-1',
    facilityId: 'fac-1',
    doctorId: 'doc-2',
    packageId: 'pkg-1',
    totalAmount: 12_000_000,
    remainingHomeVisits: 8,
    remainingTelehealth: 16,
    startDate: new Date(now.getTime() - 30 * 86_400_000),
    endDate: new Date(now.getTime() + 335 * 86_400_000),
    contractStatus: 'ACTIVE',
    upgradedFromId: null,
    memberCount: 2,
    isDemo: false,
    billingSnapshot,
    homeVisitAddress: '45 Nguyễn Đình Chiểu, Q.3, TP.HCM',
    careGroupName: 'Bố mẹ Q.3',
    isProxyRegistration: true,
    onSiteContactName: 'Nguyễn Văn Bố',
    onSiteContactPhone: '0912345678',
    onSiteContactRelation: 'Bố',
    familyUnit: {
      id: 'fam-1',
      status: 'ACTIVE',
      representativeUserId: 'u-rep',
      homeAddress: '10 Nguyễn Thị Thập, Q.7, TP.HCM',
    },
    facility: {
      id: 'fac-1',
      facilityName: 'Phòng khám Lão khoa',
      verificationStatus: 'ACTIVE',
      userId: 'u-fac',
    },
    doctor: {
      id: 'doc-2',
      facilityId: 'fac-1',
      doctorName: 'BS. Lão Khoa',
      onboardingStatus: 'ACTIVE',
      acceptingNewContracts: true,
      maxPanelCapacity: 5,
      userId: 'u-doc-2',
      user: { id: 'u-doc-2', fullName: 'BS. Lão Khoa' },
    },
    servicePackage: basePackage,
    ...overrides,
  };
}

describe('Multi-contract addenda & renewal', () => {
  it('createContractAddendum MEMBER_EXTENSION trên Gói 2 (2 người) thành công khi cả FamilyUnit có 6 hồ sơ và gắn thêm thành viên khả dụng', async () => {
    const createAddendum = jest
      .fn()
      .mockImplementation(async (data: any) => ({ id: 'add-1', ...data }));
    const session = {
      findContractForUpdate: jest.fn().mockResolvedValue(makeContract2()),
      findAddendumByKey: jest.fn().mockResolvedValue(null),
      hasPendingMemberAddendum: jest.fn().mockResolvedValue(false),
      findContractMembers: jest.fn().mockResolvedValue([
        {
          id: 'p-father',
          fullName: 'Bố',
          dateOfBirth: null,
          gender: 'MALE',
          relationshipToRep: 'FATHER',
        },
        {
          id: 'p-mother',
          fullName: 'Mẹ',
          dateOfBirth: null,
          gender: 'FEMALE',
          relationshipToRep: 'MOTHER',
        },
      ]),
      findPatientsByIdsAndFamilyId: jest
        .fn()
        .mockResolvedValue([{ id: 'p-grandma', fullName: 'Bà Ngoại' }]),
      findOpenContractsWithMembersForFamily: jest.fn().mockResolvedValue([
        {
          id: 'ctr-1',
          contractNumber: 'MC-SMALL-01',
          contractStatus: 'ACTIVE',
          careGroupName: 'Gia đình nhỏ Q.7',
          upgradedFromId: null,
          members: [
            { patientId: 'p-self', fullName: 'Minh' },
            { patientId: 'p-wife', fullName: 'Vợ' },
            { patientId: 'p-kid1', fullName: 'Con 1' },
            { patientId: 'p-kid2', fullName: 'Con 2' },
          ],
        },
      ]),
      getMaxOpenContractsPerFamily: jest.fn().mockResolvedValue(3),
      countFamilyMembers: jest.fn().mockResolvedValue(6),
      createAddendum,
      recordChange: jest.fn().mockResolvedValue(undefined),
    };
    const service = new ContractsServiceImpl({
      transaction: jest.fn().mockImplementation(async (cb) => cb(session as any)),
    } as any);

    await service.createContractAddendum(familyRep as any, 'ctr-2', {
      requestKey: '11111111-1111-4111-8111-111111111111',
      type: 'MEMBER_EXTENSION',
      additionalMembers: 1,
      patientIds: ['p-grandma'],
    });

    expect(createAddendum).toHaveBeenCalledWith(
      expect.objectContaining({
        contractId: 'ctr-2',
        addendumType: 'MEMBER_EXTENSION',
        termsSnapshot: expect.objectContaining({
          additionalMembers: 1,
          memberIds: ['p-grandma'],
          previousMemberCount: 2,
          newMemberCount: 3,
        }),
      }),
    );
  });

  it('createContractAddendum MEMBER_EXTENSION từ chối nếu patientId bổ sung đang thuộc Gói 1 ACTIVE', async () => {
    const session = {
      findContractForUpdate: jest.fn().mockResolvedValue(makeContract2()),
      findAddendumByKey: jest.fn().mockResolvedValue(null),
      hasPendingMemberAddendum: jest.fn().mockResolvedValue(false),
      findContractMembers: jest.fn().mockResolvedValue([
        {
          id: 'p-father',
          fullName: 'Bố',
          dateOfBirth: null,
          gender: 'MALE',
          relationshipToRep: 'FATHER',
        },
        {
          id: 'p-mother',
          fullName: 'Mẹ',
          dateOfBirth: null,
          gender: 'FEMALE',
          relationshipToRep: 'MOTHER',
        },
      ]),
      findPatientsByIdsAndFamilyId: jest
        .fn()
        .mockResolvedValue([{ id: 'p-self', fullName: 'Minh' }]),
      findOpenContractsWithMembersForFamily: jest.fn().mockResolvedValue([
        {
          id: 'ctr-1',
          contractNumber: 'MC-SMALL-01',
          contractStatus: 'ACTIVE',
          careGroupName: 'Gia đình nhỏ Q.7',
          upgradedFromId: null,
          members: [{ patientId: 'p-self', fullName: 'Minh' }],
        },
      ]),
      getMaxOpenContractsPerFamily: jest.fn().mockResolvedValue(3),
      countFamilyMembers: jest.fn().mockResolvedValue(6),
    };
    const service = new ContractsServiceImpl({
      transaction: jest.fn().mockImplementation(async (cb) => cb(session as any)),
    } as any);

    await expect(
      service.createContractAddendum(familyRep as any, 'ctr-2', {
        requestKey: '22222222-2222-4222-8222-222222222222',
        type: 'MEMBER_EXTENSION',
        additionalMembers: 1,
        patientIds: ['p-self'],
      }),
    ).rejects.toThrow(ConflictException);
  });

  it('activateAddendumRights kích hoạt phụ lục MEMBER_EXTENSION cho Gói 2 khi cả FamilyUnit có 6 người và gắn ContractMember mới', async () => {
    const createMany = jest.fn().mockResolvedValue({ count: 1 });
    const updateContract = jest.fn().mockResolvedValue({});
    const updateAddendum = jest
      .fn()
      .mockResolvedValue({ id: 'add-1', status: 'ACTIVE' });
    const parent = makeContract2();
    const tx: any = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: 'ctr-2' }]),
      medicalContract: {
        findUniqueOrThrow: jest.fn().mockResolvedValue(parent),
        update: updateContract,
      },
      contractAddendum: {
        findUniqueOrThrow: jest.fn().mockResolvedValue({
          id: 'add-1',
          contractId: 'ctr-2',
          addendumType: 'MEMBER_EXTENSION',
          status: 'PENDING_PAYMENT',
          additionalAmount: 0,
          extraHomeVisits: 0,
          extraTelehealth: 0,
          termsHash: 'h-1',
          termsSnapshot: {
            familyId: 'fam-1',
            facilityId: 'fac-1',
            doctorId: 'doc-2',
            additionalMembers: 1,
            previousMemberCount: 2,
            newMemberCount: 3,
            memberIds: ['p-grandma'],
          },
          signatures: [
            {
              signerRole: 'FAMILY_REP',
              signerUserId: 'u-rep',
              termsHash: 'h-1',
              signerUser: { role: 'FAMILY_REP', status: 'ACTIVE' },
            },
            {
              signerRole: 'ADMIN',
              signerUserId: 'u-adm',
              termsHash: 'h-1',
              signerUser: { role: 'ADMIN', status: 'ACTIVE' },
            },
            {
              signerRole: 'HEALTHCARE_FACILITY',
              signerUserId: 'u-fac',
              termsHash: 'h-1',
              signerUser: { role: 'HEALTHCARE_FACILITY', status: 'ACTIVE' },
            },
            {
              signerRole: 'ASSIGNED_DOCTOR',
              signerUserId: 'u-doc-2',
              termsHash: 'h-1',
              signerUser: { role: 'DOCTOR', status: 'ACTIVE' },
            },
          ],
          invoices: [],
        }),
        update: updateAddendum,
      },
      contractMember: {
        findMany: jest
          .fn()
          .mockResolvedValueOnce([]) // no conflicts in other open contracts
          .mockResolvedValueOnce([
            { patientId: 'p-father' },
            { patientId: 'p-mother' },
          ]),
        createMany,
      },
      patient: {
        count: jest.fn().mockResolvedValue(6),
      },
      notification: {
        createMany: jest.fn().mockResolvedValue({ count: 3 }),
      },
      auditLog: {
        create: jest.fn().mockResolvedValue({}),
      },
    };

    const result = await activateAddendumRights(tx, 'ctr-2', 'add-1');
    expect(result.status).toBe('ACTIVE');
    expect(updateContract).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'ctr-2' },
        data: expect.objectContaining({ memberCount: 3 }),
      }),
    );
    expect(createMany).toHaveBeenCalledWith({
      data: [
        {
          contractId: 'ctr-2',
          patientId: 'p-grandma',
          addedByAddendumId: 'add-1',
        },
      ],
      skipDuplicates: true,
    });
    expect(tx.patient.count).not.toHaveBeenCalled();
  });

  it('confirmContractRenewal trên Gói 2 chỉ kế thừa đúng 2 thành viên Gói 2 và sao chép careGroupName, isProxyRegistration, homeVisitAddress, onSiteContact*', async () => {
    const createUpgrade = jest
      .fn()
      .mockImplementation(async (data: any) => ({ id: 'ctr-2-renew', ...data }));
    const createContractMembers = jest.fn().mockResolvedValue(undefined);
    const session = {
      findContractForUpdate: jest.fn().mockResolvedValue(makeContract2()),
      getRenewalGraceDays: jest.fn().mockResolvedValue(7),
      findOpenUpgrade: jest.fn().mockResolvedValue(null),
      findPackage: jest.fn().mockResolvedValue(basePackage),
      findActivePackageByLineage: jest.fn().mockResolvedValue(basePackage),
      findDoctorById: jest.fn().mockResolvedValue(makeContract2().doctor),
      findPendingTermination: jest.fn().mockResolvedValue(null),
      hasPendingMemberAddendum: jest.fn().mockResolvedValue(false),
      findContractMembers: jest.fn().mockResolvedValue([
        {
          id: 'p-father',
          fullName: 'Nguyễn Văn Bố',
          dateOfBirth: null,
          gender: 'MALE',
          relationshipToRep: 'FATHER',
        },
        {
          id: 'p-mother',
          fullName: 'Trần Thị Mẹ',
          dateOfBirth: null,
          gender: 'FEMALE',
          relationshipToRep: 'MOTHER',
        },
      ]),
      findActivePatientsByFamilyId: jest.fn().mockResolvedValue([
        { id: 'p-self', fullName: 'Minh', relationshipToRep: 'SELF' },
        { id: 'p-wife', fullName: 'Vợ', relationshipToRep: 'SPOUSE' },
        { id: 'p-father', fullName: 'Bố', relationshipToRep: 'FATHER' },
        { id: 'p-mother', fullName: 'Mẹ', relationshipToRep: 'MOTHER' },
      ]),
      findOpenContractsWithMembersForFamily: jest.fn().mockResolvedValue([
        {
          id: 'ctr-1',
          contractNumber: 'MC-SMALL-01',
          contractStatus: 'ACTIVE',
          careGroupName: 'Gia đình nhỏ Q.7',
          upgradedFromId: null,
          members: [
            { patientId: 'p-self', fullName: 'Minh' },
            { patientId: 'p-wife', fullName: 'Vợ' },
          ],
        },
        {
          id: 'ctr-2',
          contractNumber: 'MC-PARENTS-02',
          contractStatus: 'ACTIVE',
          careGroupName: 'Bố mẹ Q.3',
          upgradedFromId: null,
          members: [
            { patientId: 'p-father', fullName: 'Nguyễn Văn Bố' },
            { patientId: 'p-mother', fullName: 'Trần Thị Mẹ' },
          ],
        },
      ]),
      getMaxOpenContractsPerFamily: jest.fn().mockResolvedValue(3),
      countFamilyMembers: jest.fn().mockResolvedValue(4),
      createUpgrade,
      createContractMembers,
      saveUpgradeSignature: jest.fn().mockResolvedValue({}),
      recordChange: jest.fn().mockResolvedValue(undefined),
    };
    const service = new ContractsServiceImpl({
      transaction: jest.fn().mockImplementation(async (cb) => cb(session as any)),
    } as any);

    const preview = await service.getRenewalPreview(familyRep as any, 'ctr-2');
    expect(preview.eligible).toBe(true);
    expect(preview.members).toHaveLength(2);
    expect(preview.members.map((m) => m.id)).toEqual(['p-father', 'p-mother']);

    await service.confirmContractRenewal(
      familyRep as any,
      'ctr-2',
      { acceptedTerms: true, termsHash: preview.termsHash! },
      '127.0.0.1',
    );

    expect(createUpgrade).toHaveBeenCalledWith(
      expect.objectContaining({
        memberCount: 2,
        upgradedFromId: 'ctr-2',
        homeVisitAddress: '45 Nguyễn Đình Chiểu, Q.3, TP.HCM',
        careGroupName: 'Bố mẹ Q.3',
        isProxyRegistration: true,
        onSiteContactName: 'Nguyễn Văn Bố',
        onSiteContactPhone: '0912345678',
        onSiteContactRelation: 'Bố',
      }),
    );
    expect(createContractMembers).toHaveBeenCalledWith('ctr-2-renew', [
      'p-father',
      'p-mother',
    ]);
  });
});
