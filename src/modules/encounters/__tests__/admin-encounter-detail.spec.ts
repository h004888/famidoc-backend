import { ForbiddenException, NotFoundException } from '@nestjs/common';
import {
  EncounterCategory,
  EncounterStatus,
  EncounterType,
  PrescriptionStatus,
} from '@prisma/client';
import { EncountersServiceImpl } from '../services/impl/encounters.service.impl';
import { EncountersController } from '../controllers/encounters.controller';
import type {
  EncountersSession,
  IEncountersRepository,
} from '../repositories/interfaces/encounters.repository.interface';
import type { AuthenticatedUser } from '../../../core/auth/authenticated-request';
import type { AuthenticatedRequest } from '../../../core/auth/authenticated-request';

describe('Admin Encounter Detail (GET /api/v1/encounters/admin/:id/detail)', () => {
  let service: EncountersServiceImpl;
  let findAdminEncounterDetailMock: jest.Mock;
  let mockRepository: IEncountersRepository;

  const adminActor: AuthenticatedUser = {
    id: 'user-admin-1',
    role: 'ADMIN',
    familyUnitId: null,
  };

  const doctorActor: AuthenticatedUser = {
    id: 'user-doctor-1',
    role: 'DOCTOR',
    familyUnitId: null,
  };

  const buildBaseEncounter = (overrides: Record<string, unknown> = {}) => ({
    id: 'enc-home-1',
    contractId: 'contract-1',
    doctorId: 'doctor-1',
    encounterType: EncounterType.HOME_VISIT,
    category: EncounterCategory.PERIODIC_ROUTINE,
    visitScope: 'FAMILY',
    scheduledDate: new Date('2026-12-01T00:00:00.000Z'),
    scheduledTime: new Date('1970-01-01T09:00:00.000Z'),
    slotWindow: 'MORNING',
    encounterStatus: EncounterStatus.COMPLETED,
    rescheduleCount: 0,
    quickTags: ['Khám định kỳ'],
    cancelReason: null,
    contract: {
      id: 'contract-1',
      contractNumber: 'CTR-2026-001',
      contractStatus: 'ACTIVE',
      careGroupName: 'Gia đình ông Hùng',
      startDate: new Date('2026-06-01T00:00:00.000Z'),
      endDate: new Date('2027-06-01T00:00:00.000Z'),
      memberCount: 3,
      remainingHomeVisits: 4,
      remainingTelehealth: 6,
      heldTelehealth: 0,
      homeVisitAddress: '123 Lê Lợi, Q1, TP.HCM',
      familyUnit: {
        id: 'fam-1',
        homeAddress: '123 Lê Lợi, Q1, TP.HCM',
        emergencyPhone: '0909123456',
        representativeUser: {
          id: 'user-fam-1',
          fullName: 'Trần Thị Mai',
          phone: '0912345678',
          email: 'mai@example.com',
          avatarUrl: null,
          role: 'FAMILY_REP',
          status: 'ACTIVE',
        },
      },
      facility: {
        id: 'fac-1',
        facilityName: 'Bệnh viện Đa khoa Quốc tế Bạch Mai',
        address: '78 Giải Phóng, Hà Nội',
        hotline: '19001234',
        facilityTier: 'SPECIALIZED_HOSPITAL',
        contactEmail: 'contact@bm.vn',
        user: {
          id: 'user-fac-1',
          fullName: 'CSYT Bạch Mai',
          phone: '19001234',
          email: 'contact@bm.vn',
          avatarUrl: null,
          role: 'HEALTHCARE_FACILITY',
          status: 'ACTIVE',
        },
      },
      servicePackage: {
        id: 'pkg-1',
        packageCode: 'PKG-DIAMOND',
        packageName: 'Gói Chăm Sóc Gia Đình Toàn Diện 12 Tháng',
        durationMonths: 12,
        periodicVisitsQuota: 6,
        telehealthQuota: 12,
        videoQuotaPolicy: 'FIXED',
        maxMembers: 6,
      },
      members: [],
    },
    doctor: {
      id: 'doctor-1',
      doctorName: 'BS.CKII Nguyễn Hoàng Long',
      specialty: 'Y học gia đình',
      academicTitle: 'BS.CKII',
      experienceYears: 12,
      user: {
        id: 'user-doc-1',
        fullName: 'Nguyễn Hoàng Long',
        phone: '0908776655',
        email: 'long@bm.vn',
        avatarUrl: null,
        role: 'DOCTOR',
        status: 'ACTIVE',
      },
      facility: {
        id: 'fac-1',
        facilityName: 'Bệnh viện Đa khoa Quốc tế Bạch Mai',
        address: '78 Giải Phóng, Hà Nội',
        hotline: '19001234',
        facilityTier: 'SPECIALIZED_HOSPITAL',
        contactEmail: 'contact@bm.vn',
      },
      credentials: [
        {
          credentialType: 'PRACTICE_LICENSE_CCHN',
          certificateNumber: 'CCHN-001289/BYT',
          platformApproved: true,
          facilityVerified: true,
        },
      ],
    },
    participants: [
      {
        id: 'part-1',
        patientId: 'pat-1',
        attendanceStatus: 'EXAMINED',
        absenceReason: null,
        patient: {
          id: 'pat-1',
          fullName: 'Trần Văn Hùng',
          dateOfBirth: new Date('1955-05-10T00:00:00.000Z'),
          gender: 'MALE',
          relationshipToHead: 'Bố đẻ',
        },
      },
    ],
    rescheduleRequests: [],
    homeEnvironment: null,
    telehealthSession: null,
    consultNotes: [],
    clinicalEmrs: [],
    doctorReview: null,
    ...overrides,
  });

  beforeEach(() => {
    findAdminEncounterDetailMock = jest.fn();
    mockRepository = {
      transaction: jest.fn((work) =>
        work({
          findAdminEncounterDetail: findAdminEncounterDetailMock,
        } as unknown as EncountersSession),
      ),
    };
    service = new EncountersServiceImpl(mockRepository);
  });

  it('rejects non-ADMIN actors with ForbiddenException', async () => {
    await expect(
      service.getAdminEncounterDetail(doctorActor, 'enc-home-1'),
    ).rejects.toThrow(ForbiddenException);
    expect(mockRepository.transaction).not.toHaveBeenCalled();
  });

  it('throws NotFoundException when encounter does not exist', async () => {
    findAdminEncounterDetailMock.mockResolvedValue(null);
    await expect(
      service.getAdminEncounterDetail(adminActor, 'missing-id'),
    ).rejects.toThrow(NotFoundException);
  });

  it('returns comprehensive HOME_VISIT detail with contract period, facility, home environment, EMR and prescriptions', async () => {
    findAdminEncounterDetailMock.mockResolvedValue(
      buildBaseEncounter({
        homeEnvironment: {
          id: 'env-1',
          encounterId: 'enc-home-1',
          visitAddress: '123 Lê Lợi, Q1, TP.HCM',
          primaryInformantName: 'Trần Thị Mai',
          housingNotes: 'Nhà 2 tầng thông thoáng',
          fallRisk: true,
          waterSource: 'Nước máy',
          smokingInHouse: false,
          pets: 'Không',
          notes: 'Cần lắp tay vịn nhà tắm',
        },
        clinicalEmrs: [
          {
            id: 'emr-1',
            encounterId: 'enc-home-1',
            patientId: 'pat-1',
            chiefComplaint: 'Đau đầu nhẹ, đo huyết áp định kỳ',
            anamnesis: 'Tăng huyết áp 5 năm',
            generalExam: 'Tỉnh, tiếp xúc tốt',
            clinicalFindings: 'Tim đều, phổi trong',
            icd10Code: 'I10',
            icd10Diagnosis: 'Tăng huyết áp nguyên phát',
            treatmentPlan: 'Duy trì thuốc hạ áp, giảm muối',
            selfCareNotes: 'Đo HA sáng tối mỗi ngày',
            isFinalized: true,
            finalizedAt: new Date('2026-12-01T10:30:00.000Z'),
            doctorSignatureHash: 'secret-hash-xyz',
            patient: {
              id: 'pat-1',
              fullName: 'Trần Văn Hùng',
              dateOfBirth: new Date('1955-05-10T00:00:00.000Z'),
              gender: 'MALE',
              relationshipToHead: 'Bố đẻ',
            },
            diagnoses: [
              {
                id: 'diag-1',
                icd10Code: 'I10',
                nameSnapshot: 'Tăng huyết áp nguyên phát',
                isPrimary: true,
                lineNumber: 1,
              },
            ],
            vitalSigns: [
              {
                id: 'vs-1',
                systolicBp: 135,
                diastolicBp: 85,
                heartRate: 74,
                temperature: '36.7',
                spo2: 98,
                respiratoryRate: 18,
                weightKg: '64.5',
                heightCm: '166.0',
                bloodGlucose: '5.80',
                isAbnormalAlert: false,
                recordedAt: new Date('2026-12-01T09:20:00.000Z'),
              },
            ],
            homeMedications: [
              {
                id: 'hm-1',
                medicationName: 'Amlodipin 5mg',
                source: 'PREVIOUS_PRESCRIPTION',
                assessment: 'CONTINUE',
                notes: 'Uống đều buổi sáng',
                lineNumber: 1,
              },
            ],
            referralOrder: null,
            prescriptions: [
              {
                id: 'rx-1',
                prescriptionCode: 'RX-2026-0001',
                status: PrescriptionStatus.ISSUED,
                prescribedDate: new Date('2026-12-01T00:00:00.000Z'),
                validUntil: new Date('2026-12-31T00:00:00.000Z'),
                instructions: 'Uống sau ăn sáng',
                doctorSignature: 'raw-sig-secret',
                clinicalContext: { internal: true },
                recordSnapshot: { huge: true },
                details: [
                  {
                    id: 'rxd-1',
                    medicationName: 'Amlodipine 5mg',
                    activeIngredient: 'Amlodipine',
                    strength: '5mg',
                    administrationRoute: 'Uống',
                    dosage: '1 viên',
                    frequency: '1 lần/ngày (sáng)',
                    durationDays: 30,
                    quantity: 30,
                    unit: 'viên',
                    changeType: 'CONTINUE',
                  },
                ],
              },
            ],
          },
        ],
      }) as any,
    );

    const result = (await service.getAdminEncounterDetail(
      adminActor,
      'enc-home-1',
    )) as any;

    expect(result.contract.servicePackage.packageName).toBe(
      'Gói Chăm Sóc Gia Đình Toàn Diện 12 Tháng',
    );
    expect(result.contract.startDate).toEqual(
      new Date('2026-06-01T00:00:00.000Z'),
    );
    expect(result.contract.endDate).toEqual(
      new Date('2027-06-01T00:00:00.000Z'),
    );
    expect(result.doctor.licenseNumber).toBe('CCHN-001289/BYT');
    expect(result.doctor.facility.facilityName).toBe(
      'Bệnh viện Đa khoa Quốc tế Bạch Mai',
    );
    expect(result.homeEnvironment.fallRisk).toBe(true);
    expect(result.clinicalEmrs).toHaveLength(1);
    expect(result.clinicalEmrs[0].hasDoctorSignature).toBe(true);
    expect(result.clinicalEmrs[0].doctorSignatureHash).toBeUndefined();
    expect(result.clinicalEmrs[0].prescriptions[0].hasDoctorSignature).toBe(
      true,
    );
    expect(result.clinicalEmrs[0].prescriptions[0].doctorSignature).toBeUndefined();
    expect(result.clinicalEmrs[0].prescriptions[0].details).toHaveLength(1);
    expect(result.adminSummary).toMatchObject({
      hasHomeEnvironment: true,
      hasClinicalEmr: true,
      emrCount: 1,
      finalizedEmrCount: 1,
      hasPrescription: true,
      prescriptionCount: 1,
      activePrescriptionCount: 1,
      hasVitalSigns: true,
      hasHomeMedications: true,
      hasReferralOrder: false,
    });
    expect(result.adminSummary.examinedItems).toEqual(
      expect.arrayContaining([
        'Đánh giá môi trường sống tại nhà',
        'Đo chỉ số sinh hiệu',
        'Bệnh án lâm sàng (1 hồ sơ)',
        'Rà soát tủ thuốc tại nhà',
        'Đơn thuốc (1 đơn)',
      ]),
    );
  });

  it('returns TELEHEALTH detail with consult notes and explicitly flags hasPrescription=false when no prescription exists', async () => {
    findAdminEncounterDetailMock.mockResolvedValue(
      buildBaseEncounter({
        id: 'enc-online-1',
        encounterType: EncounterType.TELEHEALTH,
        telehealthSession: {
          id: 'sess-1',
          encounterId: 'enc-online-1',
          roomSid: 'room-abc-123',
          startedAt: new Date('2026-12-01T14:00:00.000Z'),
          endedAt: new Date('2026-12-01T14:25:00.000Z'),
          durationSeconds: 1500,
          networkQualityScore: 'GOOD',
          isFallbackChat: false,
          doctorJoinedAt: new Date('2026-12-01T14:00:05.000Z'),
          familyJoinedAt: new Date('2026-12-01T14:00:10.000Z'),
          closedByRole: 'DOCTOR',
          _count: { messages: 8 },
        },
        consultNotes: [
          {
            id: 'note-1',
            patientId: 'pat-1',
            conditionSummary: 'Ho khan nhẹ 2 ngày, không sốt',
            medicationAdvice: 'Súc họng nước muối sinh lý, chưa cần kháng sinh',
            dietAdvice: 'Uống nhiều nước ấm',
            exerciseAdvice: 'Nghỉ ngơi nhẹ nhàng',
            warningSigns: 'Khó thở hoặc sốt trên 38.5 độ',
            followUpAdvice: 'Tái khám sau 5 ngày nếu không giảm',
            sharedAt: new Date('2026-12-01T14:26:00.000Z'),
            patient: {
              id: 'pat-1',
              fullName: 'Trần Văn Hùng',
              dateOfBirth: new Date('1955-05-10T00:00:00.000Z'),
              gender: 'MALE',
              relationshipToHead: 'Bố đẻ',
            },
          },
        ],
        clinicalEmrs: [],
      }) as any,
    );

    const result = (await service.getAdminEncounterDetail(
      adminActor,
      'enc-online-1',
    )) as any;

    expect(result.telehealthSession).toMatchObject({
      roomSid: 'room-abc-123',
      durationSeconds: 1500,
      messageCount: 8,
    });
    expect(result.consultNotes).toHaveLength(1);
    expect(result.adminSummary).toMatchObject({
      hasHomeEnvironment: false,
      hasClinicalEmr: false,
      hasConsultNotes: true,
      consultNoteCount: 1,
      hasPrescription: false,
      prescriptionCount: 0,
      activePrescriptionCount: 0,
      telehealthMessageCount: 8,
    });
    expect(result.adminSummary.examinedItems).toEqual(
      expect.arrayContaining([
        'Phiên tư vấn trực tuyến (Video/Chat)',
        'Ghi chú tư vấn trực tuyến (1 thành viên)',
      ]),
    );
  });

  it('controller delegates getAdminEncounterDetail to service', async () => {
    const mockSvc = {
      getAdminEncounterDetail: jest.fn().mockResolvedValue({ id: 'enc-1' }),
    } as any;
    const controller = new EncountersController(mockSvc);
    const req = { user: adminActor } as AuthenticatedRequest;

    await controller.getAdminEncounterDetail(req, 'enc-1');
    expect(mockSvc.getAdminEncounterDetail).toHaveBeenCalledWith(
      adminActor,
      'enc-1',
    );
  });
});
