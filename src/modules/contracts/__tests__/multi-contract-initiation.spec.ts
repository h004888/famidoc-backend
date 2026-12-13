import { BadRequestException, ConflictException } from '@nestjs/common';
import { ContractsServiceImpl } from '../services/impl/contracts.service.impl';

const familyRep = {
  id: 'u-rep',
  role: 'FAMILY_REP',
  familyUnitId: 'fam-1',
  email: 'rep@example.com',
  fullName: 'Nguyễn Minh',
};

const mockPackage = {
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
  periodicVisitsQuota: 12,
  telehealthQuota: 24,
  status: 'ACTIVE',
  deletedAt: null,
  createdAt: new Date('2026-01-01'),
  updatedAt: new Date('2026-01-01'),
  publishedAt: new Date('2026-01-01'),
};

const mockFacility = {
  id: 'fac-1',
  facilityName: 'Phòng khám Gia đình TP.HCM',
  licenseNumber: 'GP-001',
  address: '123 Lê Lợi, Q.1, TP.HCM',
  hotline: '02812345678',
  verificationStatus: 'ACTIVE',
  userId: 'u-fac',
};

const mockDoctor = {
  id: 'doc-1',
  facilityId: 'fac-1',
  doctorName: 'BS. Trần Lão Khoa',
  onboardingStatus: 'ACTIVE',
  acceptingNewContracts: true,
  maxPanelCapacity: 5,
  userId: 'u-doc',
  user: {
    id: 'u-doc',
    fullName: 'BS. Trần Lão Khoa',
    email: 'doc@example.com',
    phone: '0909111222',
  },
};

function makePatient(
  id: string,
  fullName: string,
  relationshipToHead: string,
) {
  return {
    id,
    familyId: 'fam-1',
    fullName,
    dateOfBirth: new Date('1960-05-01'),
    gender: 'MALE',
    relationshipToHead,
    status: 'ACTIVE',
    chronicDiseases: 'Tăng huyết áp',
    allergies: [],
    chronicConditions: [],
    documents: [],
  };
}

function createHarness(opts?: {
  familyHomeAddress?: string;
  openContracts?: Array<{
    id: string;
    contractNumber: string;
    contractStatus: string;
    careGroupName: string | null;
    upgradedFromId: string | null;
    members: Array<{ patientId: string; fullName?: string | null }>;
  }>;
  patients?: ReturnType<typeof makePatient>[];
}) {
  const patients = opts?.patients ?? [
    makePatient('p-self', 'Nguyễn Minh', 'SELF'),
    makePatient('p-father', 'Nguyễn Văn Bố', 'FATHER'),
    makePatient('p-mother', 'Trần Thị Mẹ', 'MOTHER'),
  ];
  const createMedicalContract = jest
    .fn()
    .mockImplementation(async (data: any) => ({
      id: 'ctr-new',
      ...data,
    }));
  const updateFamilyHomeAddress = jest.fn().mockResolvedValue(undefined);
  const createContractMembers = jest.fn().mockResolvedValue(undefined);
  const session = {
    findFamilyByRepresentativeUserId: jest.fn().mockResolvedValue({
      id: 'fam-1',
      status: 'ACTIVE',
      homeAddress: opts?.familyHomeAddress ?? '',
      emergencyPhone: '0901234567',
      representativeUser: {
        id: 'u-rep',
        fullName: 'Nguyễn Minh',
        email: 'rep@example.com',
        phone: '0901234567',
      },
    }),
    findFamilyById: jest.fn().mockResolvedValue({
      id: 'fam-1',
      status: 'ACTIVE',
      homeAddress: opts?.familyHomeAddress ?? '',
      emergencyPhone: '0901234567',
      representativeUser: {
        id: 'u-rep',
        fullName: 'Nguyễn Minh',
        email: 'rep@example.com',
        phone: '0901234567',
      },
    }),
    findPackage: jest.fn().mockResolvedValue(mockPackage),
    lockDoctorAndCountActiveAndHeld: jest
      .fn()
      .mockResolvedValue({ doctor: mockDoctor, activeAndHeldCount: 1 }),
    findFacilityById: jest.fn().mockResolvedValue(mockFacility),
    findActiveStaffingContract: jest
      .fn()
      .mockResolvedValue({ id: 'staff-1', status: 'ACTIVE' }),
    findPatientsByIdsAndFamilyId: jest
      .fn()
      .mockImplementation(async (ids: string[]) =>
        patients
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
        patients.filter((p) => ids.includes(p.id)),
      ),
    findOpenContractsWithMembersForFamily: jest
      .fn()
      .mockResolvedValue(opts?.openContracts ?? []),
    createMedicalContract,
    createContractMembers,
    updateFamilyHomeAddress,
    recordChange: jest.fn().mockResolvedValue(undefined),
  };

  const service = new ContractsServiceImpl({
    transaction: jest.fn().mockImplementation(async (cb) => cb(session as any)),
  } as any);

  return {
    service,
    session,
    createMedicalContract,
    createContractMembers,
    updateFamilyHomeAddress,
  };
}

describe('ContractsServiceImpl — multi-contract care group initiation', () => {
  it('tạo thành công gói thứ 2 đăng ký hộ (không có SELF), lưu careGroupName + onSiteContact và KHÔNG ghi đè familyUnit.homeAddress', async () => {
    const {
      service,
      createMedicalContract,
      createContractMembers,
      updateFamilyHomeAddress,
    } = createHarness({
      familyHomeAddress: '',
      openContracts: [
        {
          id: 'ctr-1',
          contractNumber: 'MC-001',
          contractStatus: 'ACTIVE',
          careGroupName: 'Gia đình nhỏ Q.7',
          upgradedFromId: null,
          members: [{ patientId: 'p-self', fullName: 'Nguyễn Minh' }],
        },
      ],
    });

    const result = await service.createInitialMedicalContract(familyRep as any, {
      packageId: 'pkg-1',
      doctorId: 'doc-1',
      memberCount: 2,
      patientIds: ['p-father', 'p-mother'],
      memberHealthDeclarations: [
        { patientId: 'p-father', noKnownAllergies: true },
        { patientId: 'p-mother', noKnownAllergies: true },
      ],
      homeVisitAddress: '45 Nguyễn Đình Chiểu, Phường 6, Quận 3, TP.HCM',
      careGroupName: 'Bố mẹ Q.3',
      onSiteContactName: 'Nguyễn Văn Bố',
      onSiteContactPhone: '0912 345 678',
      onSiteContactRelation: 'Bố',
    });

    expect(createMedicalContract).toHaveBeenCalledWith(
      expect.objectContaining({
        careGroupName: 'Bố mẹ Q.3',
        isProxyRegistration: true,
        homeVisitAddress: '45 Nguyễn Đình Chiểu, Phường 6, Quận 3, TP.HCM',
        onSiteContactName: 'Nguyễn Văn Bố',
        onSiteContactPhone: '0912345678',
        onSiteContactRelation: 'Bố',
      }),
    );
    expect(createContractMembers).toHaveBeenCalledWith('ctr-new', [
      'p-father',
      'p-mother',
    ]);
    expect(updateFamilyHomeAddress).not.toHaveBeenCalled();
    expect(result.isProxyRegistration).toBe(true);
    expect(result.careGroupName).toBe('Bố mẹ Q.3');
  });

  describe('validate đầu vào khởi tạo hợp đồng', () => {
    const baseDto = {
      packageId: 'pkg-1',
      doctorId: 'doc-1',
      memberCount: 1,
      patientIds: ['p-self'],
      memberHealthDeclarations: [{ patientId: 'p-self', noKnownAllergies: true }],
      homeVisitAddress: '10 Nguyễn Thị Thập, Quận 7, TP.HCM',
    };

    it.each([
      ['09123456789', 'di động 11 số'],
      ['012345678', 'quá ngắn'],
      ['0123456789', 'đầu số 01 không còn sử dụng'],
      ['+8412345678', '+84 sai đầu số'],
    ])('từ chối số điện thoại người liên hệ %s (%s)', async (phone) => {
      const { service } = createHarness({ familyHomeAddress: '' });
      await expect(
        service.createInitialMedicalContract(familyRep as any, {
          ...baseDto,
          onSiteContactName: 'Nguyễn Văn Bố',
          onSiteContactPhone: phone,
        }),
      ).rejects.toThrow(/Số điện thoại người liên hệ/);
    });

    it.each(['0912345678', '+84912345678', '02838123456'])(
      'chấp nhận số điện thoại hợp lệ %s',
      async (phone) => {
        const { service, createMedicalContract } = createHarness({
          familyHomeAddress: '',
        });
        await service.createInitialMedicalContract(familyRep as any, {
          ...baseDto,
          onSiteContactName: 'Nguyễn Văn Bố',
          onSiteContactPhone: phone,
        });
        expect(createMedicalContract).toHaveBeenCalledWith(
          expect.objectContaining({ onSiteContactPhone: phone }),
        );
      },
    );

    it('từ chối họ tên người liên hệ chứa số hoặc ký tự đặc biệt', async () => {
      const { service } = createHarness({ familyHomeAddress: '' });
      await expect(
        service.createInitialMedicalContract(familyRep as any, {
          ...baseDto,
          onSiteContactName: 'Bố 123',
          onSiteContactPhone: '0912345678',
        }),
      ).rejects.toThrow(/Họ tên người liên hệ/);
    });

    it('từ chối địa chỉ khám tại nhà vô nghĩa', async () => {
      const { service } = createHarness({ familyHomeAddress: '' });
      await expect(
        service.createInitialMedicalContract(familyRep as any, {
          ...baseDto,
          homeVisitAddress: '...',
        }),
      ).rejects.toThrow(/địa chỉ Khám tại nhà/);
    });

    it('từ chối khi hình thức "Trực tiếp tham gia" nhưng không chọn Chủ hộ', async () => {
      const { service } = createHarness({ familyHomeAddress: '' });
      await expect(
        service.createInitialMedicalContract(familyRep as any, {
          ...baseDto,
          memberCount: 2,
          patientIds: ['p-father', 'p-mother'],
          memberHealthDeclarations: [
            { patientId: 'p-father', noKnownAllergies: true },
            { patientId: 'p-mother', noKnownAllergies: true },
          ],
          isProxyRegistration: false,
        }),
      ).rejects.toThrow(/bắt buộc chọn hồ sơ Chủ hộ/);
    });

    it('từ chối khi hình thức "Đăng ký hộ" nhưng lại chọn Chủ hộ', async () => {
      const { service } = createHarness({ familyHomeAddress: '' });
      await expect(
        service.createInitialMedicalContract(familyRep as any, {
          ...baseDto,
          isProxyRegistration: true,
        }),
      ).rejects.toThrow(/không được bao gồm hồ sơ Chủ hộ/);
    });
  });

  it('trực tiếp tham gia (có SELF) → isProxyRegistration=false, cho phép bỏ trống onSiteContact và backfill homeAddress khi rỗng', async () => {
    const { service, createMedicalContract, updateFamilyHomeAddress } =
      createHarness({ familyHomeAddress: '' });

    const result = await service.createInitialMedicalContract(familyRep as any, {
      packageId: 'pkg-1',
      doctorId: 'doc-1',
      memberCount: 1,
      patientIds: ['p-self'],
      memberHealthDeclarations: [
        { patientId: 'p-self', noKnownAllergies: true },
      ],
      homeVisitAddress: '10 Nguyễn Thị Thập, Quận 7, TP.HCM',
      careGroupName: 'Gia đình nhỏ Q.7',
    });

    expect(createMedicalContract).toHaveBeenCalledWith(
      expect.objectContaining({
        isProxyRegistration: false,
        onSiteContactName: null,
        onSiteContactPhone: null,
        onSiteContactRelation: null,
      }),
    );
    expect(updateFamilyHomeAddress).toHaveBeenCalledWith(
      'fam-1',
      '10 Nguyễn Thị Thập, Quận 7, TP.HCM',
    );
    expect(result.isProxyRegistration).toBe(false);
  });

  it('từ chối khi nhập thiếu tên hoặc SĐT không hợp lệ cho đầu mối tại điểm khám', async () => {
    const { service } = createHarness();

    await expect(
      service.createInitialMedicalContract(familyRep as any, {
        packageId: 'pkg-1',
        doctorId: 'doc-1',
        memberCount: 1,
        patientIds: ['p-father'],
        memberHealthDeclarations: [
          { patientId: 'p-father', noKnownAllergies: true },
        ],
        homeVisitAddress: '45 Nguyễn Đình Chiểu, Quận 3, TP.HCM',
        onSiteContactName: 'Bố',
        onSiteContactPhone: '12345',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('từ chối trùng patientId với hợp đồng đang mở khác (PATIENT_ALREADY_IN_OPEN_CONTRACT)', async () => {
    const { service, createMedicalContract } = createHarness({
      openContracts: [
        {
          id: 'ctr-1',
          contractNumber: 'MC-001',
          contractStatus: 'ACTIVE',
          careGroupName: 'Gia đình nhỏ Q.7',
          upgradedFromId: null,
          members: [{ patientId: 'p-father', fullName: 'Nguyễn Văn Bố' }],
        },
      ],
    });

    await expect(
      service.createInitialMedicalContract(familyRep as any, {
        packageId: 'pkg-1',
        doctorId: 'doc-1',
        memberCount: 2,
        patientIds: ['p-father', 'p-mother'],
        memberHealthDeclarations: [
          { patientId: 'p-father', noKnownAllergies: true },
          { patientId: 'p-mother', noKnownAllergies: true },
        ],
        homeVisitAddress: '45 Nguyễn Đình Chiểu, Quận 3, TP.HCM',
      }),
    ).rejects.toThrow(ConflictException);
    expect(createMedicalContract).not.toHaveBeenCalled();
  });

  it('không đếm trùng hợp đồng gia hạn tuần tự khi kiểm tra trần 3 hợp đồng đang mở', async () => {
    const { service, createMedicalContract } = createHarness({
      openContracts: [
        {
          id: 'ctr-1',
          contractNumber: 'MC-001',
          contractStatus: 'ACTIVE',
          careGroupName: 'Gói 1',
          upgradedFromId: null,
          members: [{ patientId: 'p-self', fullName: 'Nguyễn Minh' }],
        },
        {
          id: 'ctr-1-renew',
          contractNumber: 'MC-001-R',
          contractStatus: 'PENDING_PAYMENT',
          careGroupName: 'Gói 1',
          upgradedFromId: 'ctr-1',
          members: [{ patientId: 'p-self', fullName: 'Nguyễn Minh' }],
        },
        {
          id: 'ctr-2',
          contractNumber: 'MC-002',
          contractStatus: 'ACTIVE',
          careGroupName: 'Gói 2',
          upgradedFromId: null,
          members: [{ patientId: 'p-other', fullName: 'Khác' }],
        },
      ],
    });

    await service.createInitialMedicalContract(familyRep as any, {
      packageId: 'pkg-1',
      doctorId: 'doc-1',
      memberCount: 2,
      patientIds: ['p-father', 'p-mother'],
      memberHealthDeclarations: [
        { patientId: 'p-father', noKnownAllergies: true },
        { patientId: 'p-mother', noKnownAllergies: true },
      ],
      homeVisitAddress: '45 Nguyễn Đình Chiểu, Quận 3, TP.HCM',
    });

    expect(createMedicalContract).toHaveBeenCalledTimes(1);
  });
});
