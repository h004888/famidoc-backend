import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { ContractsServiceImpl } from '../services/impl/contracts.service.impl';
import { ContractHoldCleanupService } from '../services/contract-hold-cleanup.service';
import type { AuthenticatedUser } from '../../../core/auth/authenticated-request';
import { buildActiveAndHeldWhere } from '../pricing/doctor-quota.helper';

describe('Pre-contract Health Intake & Doctor Clinical Review (3.1 - 3.4)', () => {
  const familyRep: AuthenticatedUser = {
    id: 'rep-user-1',
    role: 'FAMILY_REP',
    familyUnitId: 'fam-1',
  };
  const assignedDoctor: AuthenticatedUser = {
    id: 'doc-user-1',
    role: 'DOCTOR',
    familyUnitId: null,
  };
  const otherDoctor: AuthenticatedUser = {
    id: 'doc-user-other',
    role: 'DOCTOR',
    familyUnitId: null,
  };
  const facilityUser: AuthenticatedUser = {
    id: 'fac-user-1',
    role: 'HEALTHCARE_FACILITY',
    familyUnitId: null,
  };
  const otherFacilityUser: AuthenticatedUser = {
    id: 'fac-user-other',
    role: 'HEALTHCARE_FACILITY',
    familyUnitId: null,
  };

  const pkg = {
    id: 'pkg-1',
    lineageCode: 'PKG-STD',
    version: 1,
    packageName: 'Gói Chăm Sóc Toàn Diện',
    description: 'Theo dõi sức khỏe gia đình',
    durationMonths: 12,
    basePrice: '12000000',
    includedMembers: 2,
    maxMembers: 6,
    additionalMemberMonthlyPrice: '100000',
    quotaPeriod: 'PER_TERM',
    periodicVisitsQuota: 4,
    telehealthQuota: 12,
    status: 'ACTIVE',
    deletedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    publishedAt: new Date(),
  };

  const doctorRecord = {
    id: 'doc-1',
    userId: 'doc-user-1',
    facilityId: 'fac-1',
    doctorName: 'BS. Nguyễn Văn An',
    specialty: 'Y học gia đình',
    onboardingStatus: 'ACTIVE',
    maxPanelCapacity: 5,
    user: { id: 'doc-user-1', email: 'doc@famidoc.vn', fullName: 'BS. Nguyễn Văn An' },
  };

  const facilityRecord = {
    id: 'fac-1',
    userId: 'fac-user-1',
    facilityName: 'Phòng khám Gia đình Hà Nội',
    verificationStatus: 'ACTIVE',
    user: { id: 'fac-user-1', email: 'fac@famidoc.vn', fullName: 'Đại diện CSYT' },
  };

  const familyRecord = {
    id: 'fam-1',
    representativeUserId: 'rep-user-1',
    homeAddress: '12 Phố Huế, Hai Bà Trưng, Hà Nội',
    status: 'ACTIVE',
    representativeUser: {
      id: 'rep-user-1',
      email: 'family@famidoc.vn',
      fullName: 'Nguyễn Văn Chủ Hộ',
      phone: '0909123456',
    },
  };

  const fullPatient1 = {
    id: 'pat-1',
    familyId: 'fam-1',
    fullName: 'Nguyễn Văn Chủ Hộ',
    dateOfBirth: new Date('1958-05-10'),
    gender: 'MALE',
    relationshipToHead: 'SELF',
    bloodType: 'O+',
    heightCm: '168.0',
    weightKg: '64.0',
    chronicDiseases: 'Tăng huyết áp, Tiểu đường type 2',
    currentMedications: 'Amlodipine 5mg, Metformin 500mg',
    surgicalAndHospitalHistory: 'Nhập viện theo dõi huyết áp năm 2024',
    status: 'ACTIVE',
    allergies: [
      {
        id: 'alg-1',
        allergenType: 'DRUG',
        allergenName: 'Penicillin',
        severity: 'LIFE_THREATENING_ANAPHYLAXIS',
        clinicalManifestation: 'Sốc phản vệ',
      },
    ],
    chronicConditions: [
      {
        id: 'cc-1',
        conditionName: 'Tăng huyết áp',
        icd10Code: 'I10',
        clinicalStatus: 'CONTROLLED',
        notes: 'Uống thuốc đều',
      },
      {
        id: 'cc-2',
        conditionName: 'Tiểu đường type 2',
        icd10Code: 'E11',
        clinicalStatus: 'ACTIVE',
        notes: null,
      },
    ],
    documents: [
      {
        id: 'doc-file-1',
        documentName: 'Xét nghiệm HbA1c',
        documentType: 'LAB_RESULT',
        fileUrl: 'patient-documents/pat-1/hba1c.pdf',
        mimeType: 'application/pdf',
        notes: 'Kết quả gần nhất',
        fileSizeKb: 310,
        recordedDate: new Date('2026-11-20'),
      },
    ],
  };

  const fullPatient2 = {
    id: 'pat-2',
    familyId: 'fam-1',
    fullName: 'Trần Thị Vợ',
    dateOfBirth: new Date('1986-08-22'),
    gender: 'FEMALE',
    relationshipToHead: 'SPOUSE',
    bloodType: 'A+',
    heightCm: '158.0',
    weightKg: '52.0',
    chronicDiseases: null,
    currentMedications: null,
    surgicalAndHospitalHistory: null,
    status: 'ACTIVE',
    allergies: [],
    chronicConditions: [],
    documents: [],
  };

  function makeSession(overrides: Record<string, any> = {}) {
    const tx = {
      notification: { create: jest.fn().mockResolvedValue({ id: 'notif-1' }) },
    };
    return {
      getTx: jest.fn(() => tx),
      findPackage: jest.fn().mockResolvedValue(pkg),
      findFacilityById: jest.fn().mockResolvedValue(facilityRecord),
      findDoctorById: jest.fn().mockResolvedValue(doctorRecord),
      lockDoctorAndCountActiveAndHeld: jest
        .fn()
        .mockResolvedValue({ doctor: doctorRecord, activeAndHeldCount: 1 }),
      findActiveStaffingContract: jest
        .fn()
        .mockResolvedValue({ id: 'b2b-1', status: 'ACTIVE' }),
      findFamilyById: jest.fn().mockResolvedValue(familyRecord),
      findOpenContractForFamily: jest.fn().mockResolvedValue(null),
      findPatientsByIdsAndFamilyId: jest
        .fn()
        .mockImplementation((ids: string[]) =>
          Promise.resolve(ids.map((id) => ({ id }))),
        ),
      findPatientsWithClinicalProfile: jest
        .fn()
        .mockResolvedValue([fullPatient1, fullPatient2]),
      findFirstActiveAdminUser: jest.fn().mockResolvedValue({
        id: 'admin-1',
        email: 'admin@famidoc.vn',
        fullName: 'Admin FamiDoc',
      }),
      createMedicalContract: jest.fn().mockImplementation((data: any) =>
        Promise.resolve({
          id: 'ctr-new-1',
          ...data,
          familyUnit: familyRecord,
          facility: facilityRecord,
          doctor: doctorRecord,
          servicePackage: pkg,
        }),
      ),
      createContractMembers: jest.fn().mockResolvedValue(undefined),
      recordChange: jest.fn().mockResolvedValue(undefined),
      saveDocumensoSigners: jest.fn().mockResolvedValue(undefined),
      ...overrides,
    };
  }

  it('3.1 tạo hợp đồng mới ở trạng thái PENDING_DOCTOR_REVIEW, chụp initialHealthSnapshot, KHÔNG gọi Documenso, và tính vào quota bác sĩ', async () => {
    const session = makeSession();
    const documensoClient = {
      isConfigured: jest.fn(() => true),
      createFourPartyEnvelope: jest.fn(),
      deleteEnvelope: jest.fn(),
    };
    const service = new ContractsServiceImpl(
      { transaction: (cb: any) => cb(session) } as any,
      undefined,
      undefined,
      documensoClient as any,
    );

    const created = await service.createInitialMedicalContract(familyRep, {
      packageId: 'pkg-1',
      doctorId: 'doc-1',
      memberCount: 2,
      patientIds: ['pat-1', 'pat-2'],
      memberHealthDeclarations: [
        {
          patientId: 'pat-2',
          noKnownChronicConditions: true,
          noKnownAllergies: true,
        },
      ],
      householdHealthScreening: {
        specialConditions: ['RECENT_SURGERY_RECOVERY'],
        careGoals: 'Theo dõi huyết áp và đường huyết định kỳ tại nhà',
      },
      homeVisitAddress: '12 Phố Huế, Hai Bà Trưng, Hà Nội',
    });

    expect(created.contractStatus).toBe('PENDING_DOCTOR_REVIEW');
    expect(documensoClient.createFourPartyEnvelope).not.toHaveBeenCalled();
    expect(session.createMedicalContract).toHaveBeenCalledWith(
      expect.objectContaining({
        contractStatus: 'PENDING_DOCTOR_REVIEW',
        documensoEnvelopeId: null,
        signingDeadlineAt: null,
        approvalDeadlineAt: expect.any(Date),
        initialHealthSnapshot: expect.objectContaining({
          memberCount: 2,
          clinicalAlerts: expect.arrayContaining([
            expect.stringContaining('Penicillin'),
            expect.stringContaining('Người cao tuổi có nhiều bệnh nền'),
          ]),
        }),
      }),
    );
    expect(session.createContractMembers).toHaveBeenCalledWith('ctr-new-1', [
      'pat-1',
      'pat-2',
    ]);

    const quotaWhere = buildActiveAndHeldWhere('doc-1');
    expect(JSON.stringify(quotaWhere)).toContain('PENDING_DOCTOR_REVIEW');
  });

  it('3.1 từ chối với 400 nếu thiếu patientIds hoặc thiếu xác nhận bệnh nền/dị ứng của thành viên', async () => {
    const session = makeSession();
    const service = new ContractsServiceImpl({
      transaction: (cb: any) => cb(session),
    } as any);

    await expect(
      service.createInitialMedicalContract(familyRep, {
        packageId: 'pkg-1',
        doctorId: 'doc-1',
        memberCount: 2,
        patientIds: [],
        homeVisitAddress: '12 Phố Huế, Hai Bà Trưng, Hà Nội',
      }),
    ).rejects.toThrow(BadRequestException);

    // pat-2 không có bệnh nền & dị ứng nhưng không tick xác nhận không có -> 400
    await expect(
      service.createInitialMedicalContract(familyRep, {
        packageId: 'pkg-1',
        doctorId: 'doc-1',
        memberCount: 2,
        patientIds: ['pat-1', 'pat-2'],
        homeVisitAddress: '12 Phố Huế, Hai Bà Trưng, Hà Nội',
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('3.2 bác sĩ phụ trách chấp nhận thẩm định -> sinh Documenso envelope, chuyển PENDING_APPROVAL, gia hạn slot; bác sĩ khác bị 403; chưa duyệt bị 409 khi mở ký', async () => {
    const pendingReviewContract: any = {
      id: 'ctr-rev-1',
      contractNumber: 'MC-REV-001',
      familyId: 'fam-1',
      facilityId: 'fac-1',
      doctorId: 'doc-1',
      packageId: 'pkg-1',
      totalAmount: '12000000',
      memberCount: 2,
      contractStatus: 'PENDING_DOCTOR_REVIEW',
      approvalDeadlineAt: new Date(Date.now() + 12 * 3600_000),
      billingSnapshot: {
        pricing: {
          basePriceVnd: 12000000,
          additionalMembersTotalVnd: 0,
          totalPriceVnd: 12000000,
        },
      },
      familyUnit: familyRecord,
      facility: facilityRecord,
      doctor: doctorRecord,
      servicePackage: pkg,
    };

    const session = makeSession({
      findContractForUpdate: jest.fn().mockResolvedValue(pendingReviewContract),
      acceptClinicalReviewUpdate: jest
        .fn()
        .mockImplementation((_id: string, data: any) =>
          Promise.resolve({
            ...pendingReviewContract,
            contractStatus: 'PENDING_APPROVAL',
            ...data,
          }),
        ),
    });

    const documensoClient = {
      isConfigured: jest.fn(() => true),
      createFourPartyEnvelope: jest.fn().mockResolvedValue({
        envelopeId: 'env-123',
        envelopeItemId: 'item-123',
        signers: [
          {
            role: 'FAMILY_REP',
            recipientId: 1,
            token: 'tok-fam',
            signingUrl: 'https://sign.famidoc.vn/tok-fam',
          },
        ],
      }),
      deleteEnvelope: jest.fn().mockResolvedValue(undefined),
    };
    const pdfRenderer = {
      renderPdf: jest.fn().mockResolvedValue(Buffer.from('%PDF-1.4')),
    };
    const slotLedger = {
      extendContractHolds: jest.fn().mockResolvedValue(undefined),
      releaseContractHolds: jest.fn().mockResolvedValue(undefined),
    };

    const service = new ContractsServiceImpl(
      { transaction: (cb: any) => cb(session) } as any,
      undefined,
      undefined,
      documensoClient as any,
      undefined,
      pdfRenderer as any,
      slotLedger as any,
    );

    // Chặn mở phiên ký khi còn PENDING_DOCTOR_REVIEW
    await expect(
      service.getSigningSession(familyRep, 'ctr-rev-1'),
    ).rejects.toThrow(ConflictException);

    // Bác sĩ khác không được chấp nhận -> 403
    await expect(
      service.acceptClinicalReview(otherDoctor, 'ctr-rev-1'),
    ).rejects.toThrow(ForbiddenException);

    // Đúng bác sĩ phụ trách chấp nhận -> tạo Documenso & chuyển PENDING_APPROVAL
    const accepted = await service.acceptClinicalReview(
      assignedDoctor,
      'ctr-rev-1',
      'Đủ điều kiện theo dõi Y học gia đình',
    );
    expect(accepted.contractStatus).toBe('PENDING_APPROVAL');
    expect(documensoClient.createFourPartyEnvelope).toHaveBeenCalledTimes(1);
    expect(slotLedger.extendContractHolds).toHaveBeenCalledTimes(1);
    expect((session as any).acceptClinicalReviewUpdate).toHaveBeenCalledWith(
      'ctr-rev-1',
      expect.objectContaining({
        doctorReviewNote: 'Đủ điều kiện theo dõi Y học gia đình',
        documensoEnvelopeId: 'env-123',
      }),
    );
  });

  it('3.3 bác sĩ hoặc CSYT từ chối PENDING_DOCTOR_REVIEW kèm lý do -> APPROVAL_REJECTED + nhả slot; sai quyền bị 403; quá hạn 24h -> APPROVAL_EXPIRED', async () => {
    const pendingReviewContract: any = {
      id: 'ctr-rev-2',
      contractNumber: 'MC-REV-002',
      familyId: 'fam-1',
      facilityId: 'fac-1',
      doctorId: 'doc-1',
      contractStatus: 'PENDING_DOCTOR_REVIEW',
      documensoEnvelopeId: null,
      familyUnit: familyRecord,
      facility: facilityRecord,
      doctor: doctorRecord,
      servicePackage: pkg,
    };
    const slotLedger = {
      releaseContractHolds: jest.fn().mockResolvedValue(undefined),
    };
    const session = makeSession({
      findContractForUpdate: jest.fn().mockResolvedValue(pendingReviewContract),
      rejectClinicalReviewUpdate: jest
        .fn()
        .mockImplementation((_id: string, reason: string) =>
          Promise.resolve({
            ...pendingReviewContract,
            contractStatus: 'APPROVAL_REJECTED',
            rejectionReason: reason,
          }),
        ),
    });

    const service = new ContractsServiceImpl(
      { transaction: (cb: any) => cb(session) } as any,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      slotLedger as any,
    );

    await expect(
      service.rejectEscrowContract(assignedDoctor, 'ctr-rev-2', '   '),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.rejectEscrowContract(otherDoctor, 'ctr-rev-2', 'Không phụ trách'),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      service.rejectEscrowContract(
        otherFacilityUser,
        'ctr-rev-2',
        'CSYT khác',
      ),
    ).rejects.toThrow(ForbiddenException);

    const rejected = await service.rejectEscrowContract(
      facilityUser,
      'ctr-rev-2',
      'Bệnh lý cần chuyên khoa Ung bướu chuyên sâu',
    );
    expect(rejected.contractStatus).toBe('APPROVAL_REJECTED');
    expect(slotLedger.releaseContractHolds).toHaveBeenCalledTimes(1);

    // Kiểm thử ContractHoldCleanupService tự hết hạn 24h -> APPROVAL_EXPIRED
    const txMock = {
      medicalContract: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      notification: { create: jest.fn().mockResolvedValue({ id: 'n-exp' }) },
    };
    const prismaMock = {
      medicalContract: {
        findMany: jest.fn().mockResolvedValueOnce([
          {
            id: 'ctr-overdue-1',
            contractNumber: 'MC-EXP-001',
            contractStatus: 'PENDING_DOCTOR_REVIEW',
            familyUnit: { representativeUserId: 'rep-user-1' },
          },
        ]),
      },
      $transaction: jest.fn((cb: any) => cb(txMock)),
    };
    const cleanup = new ContractHoldCleanupService(
      prismaMock as any,
      undefined,
      slotLedger as any,
    );
    const res = await cleanup.releaseExpiredHolds(new Date());
    expect(res.released).toBe(1);
    expect(txMock.medicalContract.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ contractStatus: 'APPROVAL_EXPIRED' }),
      }),
    );
    expect(slotLedger.releaseContractHolds).toHaveBeenCalledTimes(2);
  });

  it('3.4 getCareNeedsSummary trả đầy đủ initialHealthSnapshot, sàng lọc hộ, cảnh báo lâm sàng, thuốc/phẫu thuật và downloadPath tài liệu', async () => {
    const session = makeSession({
      findMedicalContractById: jest.fn().mockResolvedValue({
        id: 'ctr-sum-1',
        contractNumber: 'MC-SUM-001',
        familyId: 'fam-1',
        facilityId: 'fac-1',
        doctorId: 'doc-1',
        contractStatus: 'PENDING_DOCTOR_REVIEW',
        approvalDeadlineAt: new Date('2026-12-05T10:00:00Z'),
        doctorReviewedAt: null,
        doctorReviewNote: null,
        rejectionReason: null,
        servicePackage: pkg,
        doctor: doctorRecord,
        facility: facilityRecord,
        familyUnit: familyRecord,
        initialHealthSnapshot: {
          householdScreening: {
            specialConditions: ['RECENT_SURGERY_RECOVERY'],
            careGoals: 'Theo dõi huyết áp tại nhà',
            additionalNotes: 'Ưu tiên khám buổi sáng',
            ageGroups: ['Người cao tuổi (> 60 tuổi)'],
            careCategories: ['Tăng huyết áp / Tim mạch'],
          },
          clinicalAlerts: ['Dị ứng nặng / Nguy cơ sốc phản vệ: Nguyễn Văn Chủ Hộ (Penicillin)'],
          members: [
            {
              patientId: 'pat-1',
              noKnownChronicConditions: false,
              noKnownAllergies: false,
            },
          ],
        },
        members: [{ patientId: 'pat-1', patient: fullPatient1 }],
      }),
      findPatientsWithClinicalProfile: jest
        .fn()
        .mockResolvedValue([fullPatient1]),
    });

    const service = new ContractsServiceImpl({
      transaction: (cb: any) => cb(session),
    } as any);

    const summary = await service.getCareNeedsSummary(
      assignedDoctor,
      'ctr-sum-1',
    );
    expect(summary.contractStatus).toBe('PENDING_DOCTOR_REVIEW');
    expect(summary.householdScreening?.careGoals).toBe(
      'Theo dõi huyết áp tại nhà',
    );
    expect(summary.clinicalAlerts).toContain(
      'Dị ứng nặng / Nguy cơ sốc phản vệ: Nguyễn Văn Chủ Hộ (Penicillin)',
    );
    expect(summary.members[0]).toMatchObject({
      bloodType: 'O+',
      currentMedications: 'Amlodipine 5mg, Metformin 500mg',
      surgicalAndHospitalHistory: 'Nhập viện theo dõi huyết áp năm 2024',
      documents: [
        expect.objectContaining({
          id: 'doc-file-1',
          downloadPath: '/api/v1/patients/pat-1/documents/doc-file-1/file',
        }),
      ],
    });
  });

  it('3.4b initialHealthSnapshot bất biến trong getCareNeedsSummary ngay cả khi hồ sơ Patient bị sửa sau khi gửi', async () => {
    const mutatedPatientAfterSubmit = {
      ...fullPatient1,
      chronicDiseases: 'Đã xóa bệnh nền sau khi gửi',
      currentMedications: 'Không còn dùng thuốc',
      allergies: [],
      chronicConditions: [],
    };
    const session = makeSession({
      findMedicalContractById: jest.fn().mockResolvedValue({
        id: 'ctr-snap-1',
        contractNumber: 'MC-SNAP-001',
        familyId: 'fam-1',
        facilityId: 'fac-1',
        doctorId: 'doc-1',
        contractStatus: 'PENDING_DOCTOR_REVIEW',
        servicePackage: pkg,
        doctor: doctorRecord,
        facility: facilityRecord,
        familyUnit: familyRecord,
        initialHealthSnapshot: {
          householdScreening: {
            specialConditions: ['RECENT_SURGERY_RECOVERY'],
            careGoals: 'Theo dõi huyết áp tại nhà',
            additionalNotes: null,
            ageGroups: [],
            careCategories: [],
          },
          clinicalAlerts: [
            'Dị ứng nặng / Nguy cơ sốc phản vệ: Nguyễn Văn Chủ Hộ (Penicillin)',
          ],
          members: [
            {
              patientId: 'pat-1',
              fullName: 'Nguyễn Văn Chủ Hộ',
              dateOfBirth: '1965-04-12T00:00:00.000Z',
              gender: 'MALE',
              relationshipToHead: 'SELF',
              bloodType: 'O+',
              heightCm: 170,
              weightKg: 68,
              chronicDiseases: 'Tăng huyết áp độ 2',
              currentMedications: 'Amlodipine 5mg, Metformin 500mg',
              surgicalAndHospitalHistory: 'Nhập viện theo dõi huyết áp năm 2024',
              noKnownChronicConditions: false,
              noKnownAllergies: false,
              allergies: fullPatient1.allergies,
              chronicConditions: fullPatient1.chronicConditions,
              documents: fullPatient1.documents,
            },
          ],
        },
        members: [{ patientId: 'pat-1', patient: mutatedPatientAfterSubmit }],
      }),
      findPatientsWithClinicalProfile: jest
        .fn()
        .mockResolvedValue([mutatedPatientAfterSubmit]),
    });

    const service = new ContractsServiceImpl({
      transaction: (cb: any) => cb(session),
    } as any);

    const summary = await service.getCareNeedsSummary(
      assignedDoctor,
      'ctr-snap-1',
    );
    expect(summary.members[0].chronicDiseases).toBe('Tăng huyết áp độ 2');
    expect(summary.members[0].currentMedications).toBe(
      'Amlodipine 5mg, Metformin 500mg',
    );
    expect(summary.members[0].allergies).toHaveLength(1);
    expect(summary.members[0].allergies[0].allergenName).toBe('Penicillin');
    expect(summary.members[0].chronicConditions).toHaveLength(2);
  });

  it('3.7 acceptClinicalReview chặn bác sĩ tạm ngừng nhận hợp đồng (acceptingNewContracts=false), user SUSPENDED, hoặc quá hạn approvalDeadlineAt; rejectEscrowContract cũng chặn khi quá hạn', async () => {
    const baseContract: any = {
      id: 'ctr-guard-1',
      contractNumber: 'MC-GUARD-001',
      familyId: 'fam-1',
      facilityId: 'fac-1',
      doctorId: 'doc-1',
      packageId: 'pkg-1',
      totalAmount: '12000000',
      memberCount: 2,
      contractStatus: 'PENDING_DOCTOR_REVIEW',
      approvalDeadlineAt: new Date(Date.now() + 3600_000),
      billingSnapshot: {
        pricing: {
          basePriceVnd: 12000000,
          additionalMembersTotalVnd: 0,
          totalPriceVnd: 12000000,
        },
      },
      familyUnit: familyRecord,
      facility: facilityRecord,
      doctor: { ...doctorRecord, user: { status: 'ACTIVE' } },
      servicePackage: pkg,
    };

    const pausedSession = makeSession({
      findContractForUpdate: jest.fn().mockResolvedValue({
        ...baseContract,
        doctor: { ...doctorRecord, acceptingNewContracts: false, user: { status: 'ACTIVE' } },
      }),
    });
    const svcPaused = new ContractsServiceImpl({
      transaction: (cb: any) => cb(pausedSession),
    } as any);
    await expect(
      svcPaused.acceptClinicalReview(assignedDoctor, 'ctr-guard-1'),
    ).rejects.toThrow(ConflictException);

    const suspendedSession = makeSession({
      findContractForUpdate: jest.fn().mockResolvedValue({
        ...baseContract,
        doctor: { ...doctorRecord, user: { status: 'SUSPENDED' } },
      }),
    });
    const svcSuspended = new ContractsServiceImpl({
      transaction: (cb: any) => cb(suspendedSession),
    } as any);
    await expect(
      svcSuspended.acceptClinicalReview(assignedDoctor, 'ctr-guard-1'),
    ).rejects.toThrow(ConflictException);

    // Quá hạn approvalDeadlineAt khi TX2 chạy sau khi tạo Documenso -> ném 409 và xóa envelope
    const expiredAtTx2Session = makeSession({
      findContractForUpdate: jest
        .fn()
        .mockResolvedValueOnce(baseContract)
        .mockResolvedValueOnce({
          ...baseContract,
          approvalDeadlineAt: new Date(Date.now() - 1000),
        }),
    });
    const documensoClient = {
      isConfigured: jest.fn(() => true),
      createFourPartyEnvelope: jest.fn().mockResolvedValue({
        envelopeId: 'env-rollback-1',
        envelopeItemId: 'item-1',
        signers: [],
      }),
      deleteEnvelope: jest.fn().mockResolvedValue(undefined),
    };
    const pdfRenderer = {
      renderPdf: jest.fn().mockResolvedValue(Buffer.from('%PDF-1.4')),
    };
    const svcTx2Expired = new ContractsServiceImpl(
      { transaction: (cb: any) => cb(expiredAtTx2Session) } as any,
      undefined,
      undefined,
      documensoClient as any,
      undefined,
      pdfRenderer as any,
    );
    await expect(
      svcTx2Expired.acceptClinicalReview(assignedDoctor, 'ctr-guard-1'),
    ).rejects.toThrow(ConflictException);
    expect(documensoClient.deleteEnvelope).toHaveBeenCalledWith('env-rollback-1');

    // rejectEscrowContract trên PENDING_DOCTOR_REVIEW đã quá hạn -> 409
    const expiredRejectSession = makeSession({
      findContractForUpdate: jest.fn().mockResolvedValue({
        ...baseContract,
        approvalDeadlineAt: new Date(Date.now() - 1000),
      }),
    });
    const svcExpiredReject = new ContractsServiceImpl({
      transaction: (cb: any) => cb(expiredRejectSession),
    } as any);
    await expect(
      svcExpiredReject.rejectEscrowContract(
        assignedDoctor,
        'ctr-guard-1',
        'Không đủ điều kiện tiếp nhận',
      ),
    ).rejects.toThrow(ConflictException);
  });
});
