import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { EncounterStatus, EncounterType } from '@prisma/client';
import type { AuthenticatedUser } from '../../../core/auth/authenticated-request';
import {
  OPERATIONAL_ENCOUNTER_SELECT,
  type EncounterDetailRecord,
  type IFacilityOversightRepository,
  type OperationalEncounterRecord,
} from '../repositories/facility-oversight.repository.interface';
import {
  FacilityOversightService,
  getRecordState,
  toOperationalItem,
} from '../services/facility-oversight.service';

const facilityActor: AuthenticatedUser = {
  id: 'fac-user-1',
  role: 'HEALTHCARE_FACILITY',
  familyUnitId: null,
};

function buildEncounter(overrides: Partial<OperationalEncounterRecord> = {}): OperationalEncounterRecord {
  return {
    id: 'enc-1',
    encounterType: EncounterType.HOME_VISIT,
    category: 'PERIODIC',
    encounterStatus: EncounterStatus.COMPLETED,
    scheduledDate: new Date('2026-12-01T00:00:00.000Z'),
    scheduledTime: new Date('1970-01-01T09:30:00.000Z'),
    slotWindow: null,
    doctorCompletedAt: new Date('2026-12-01T11:00:00.000Z'),
    recordOverdueAt: null,
    lateCompletionReason: null,
    cancelReason: null,
    doctor: { id: 'doc-1', doctorName: 'BS An', academicTitle: 'ThS', facilityId: 'fac-1' },
    contract: {
      id: 'contract-1',
      contractNumber: 'HD-001',
      facilityId: 'fac-1',
      familyUnit: { representativeUser: { fullName: 'Nguyễn Văn Đại diện' } },
    },
    participants: [{ patient: { id: 'pat-1', fullName: 'Bà Lan' } }],
    doctorReview: { ratingStars: 5 },
    complaints: [],
    clinicalEmrs: [{ _count: { prescriptions: 2 } }, { _count: { prescriptions: 1 } }],
    _count: { consultNotes: 0 },
    ...overrides,
  } as OperationalEncounterRecord;
}

function buildEncounterDetail(overrides: Partial<EncounterDetailRecord> = {}): EncounterDetailRecord {
  return {
    id: 'enc-1',
    encounterType: EncounterType.HOME_VISIT,
    category: 'PERIODIC',
    visitScope: 'INDIVIDUAL',
    encounterStatus: EncounterStatus.COMPLETED,
    scheduledDate: new Date('2026-12-01T00:00:00.000Z'),
    scheduledTime: new Date('1970-01-01T09:30:00.000Z'),
    slotWindow: null,
    rescheduleCount: 0,
    confirmedAt: new Date('2026-11-30T10:00:00.000Z'),
    onTheWayAt: new Date('2026-12-01T08:45:00.000Z'),
    arrivedAt: new Date('2026-12-01T09:15:00.000Z'),
    familyConfirmedArrivalAt: new Date('2026-12-01T09:18:00.000Z'),
    doctorCompletedAt: new Date('2026-12-01T11:00:00.000Z'),
    recordOverdueAt: null,
    lateCompletionReason: null,
    cancelReason: null,
    quickTags: ['Khám định kỳ'],
    doctor: { id: 'doc-1', doctorName: 'BS An', academicTitle: 'ThS', facilityId: 'fac-1' },
    contract: {
      id: 'contract-1',
      contractNumber: 'HD-001',
      facilityId: 'fac-1',
      familyUnit: { representativeUser: { fullName: 'Nguyễn Văn Đại diện' } },
    },
    participants: [
      {
        attendanceStatus: 'ATTENDED',
        absenceReason: null,
        patient: { id: 'pat-1', fullName: 'Bà Lan' },
      },
    ],
    telehealthSession: null,
    doctorReview: {
      ratingStars: 5,
      reviewComment: 'Bác sĩ khám rất kỹ và tận tâm',
      createdAt: new Date('2026-12-01T12:00:00.000Z'),
    },
    complaints: [],
    clinicalEmrs: [],
    consultNotes: [],
    ...overrides,
  } as EncounterDetailRecord;
}

function buildRepository(overrides: Partial<IFacilityOversightRepository> = {}) {
  const repo: jest.Mocked<IFacilityOversightRepository> = {
    findFacilityIdByUserId: jest.fn().mockResolvedValue('fac-1'),
    hasOperationalStaffingContract: jest.fn().mockResolvedValue(true),
    listDoctors: jest.fn().mockResolvedValue([]),
    findDoctorInFacility: jest
      .fn()
      .mockResolvedValue({ id: 'doc-1', doctorName: 'BS An', academicTitle: 'ThS' }),
    listEncounters: jest.fn().mockResolvedValue([[buildEncounter()], 1]),
    doctorActivityCounts: jest.fn(),
    findOperationalEncounter: jest.fn().mockResolvedValue(buildEncounter()),
    findEncounterDetail: jest.fn().mockResolvedValue(buildEncounterDetail()),
    findClinicalRecord: jest.fn().mockResolvedValue({ clinicalEmrs: [], consultNotes: [] }),
    writeClinicalAudit: jest.fn().mockResolvedValue(undefined),
    listClinicalAccessLog: jest.fn().mockResolvedValue([]),
    ...overrides,
  } as jest.Mocked<IFacilityOversightRepository>;
  return repo;
}

describe('FacilityOversightService', () => {
  describe('tầng A – vận hành', () => {
    it('chỉ CSYT được gọi', async () => {
      const service = new FacilityOversightService(buildRepository());
      await expect(
        service.listEncounters({ ...facilityActor, role: 'DOCTOR' }, { page: 1, limit: 20 }),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('CSYT chưa có hợp đồng B2B hiệu lực hoặc lịch sử bị từ chối 403 AUTH_FORBIDDEN', async () => {
      const repo = buildRepository({
        hasOperationalStaffingContract: jest.fn().mockResolvedValue(false),
      });
      const service = new FacilityOversightService(repo);
      await expect(
        service.listEncounters(facilityActor, { page: 1, limit: 20 }),
      ).rejects.toMatchObject({ errorCode: 'AUTH_FORBIDDEN', status: 403 });
    });

    it('lọc cứng theo CSYT đăng nhập và phân trang', async () => {
      const repo = buildRepository();
      const service = new FacilityOversightService(repo);

      const result = await service.listEncounters(facilityActor, {
        page: 2,
        limit: 10,
        doctorId: 'doc-1',
        type: EncounterType.TELEHEALTH,
        from: '2026-11-01',
        to: '2026-11-30',
      });

      expect(repo.listEncounters).toHaveBeenCalledWith(
        {
          facilityId: 'fac-1',
          doctorId: 'doc-1',
          type: EncounterType.TELEHEALTH,
          status: undefined,
          from: new Date('2026-11-01T00:00:00.000Z'),
          to: new Date('2026-11-30T00:00:00.000Z'),
        },
        10,
        10,
      );
      expect(result).toMatchObject({ total: 1, page: 2, limit: 10 });
    });

    it('từ chối khoảng ngày ngược', async () => {
      const service = new FacilityOversightService(buildRepository());
      await expect(
        service.listEncounters(facilityActor, { page: 1, limit: 20, from: '2026-12-10', to: '2026-12-01' }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('chỉ trả về thông tin vận hành, đếm đơn thuốc nhưng không có nội dung lâm sàng', () => {
      const item = toOperationalItem(buildEncounter());
      expect(item).toMatchObject({
        scheduledDate: '2026-12-01',
        scheduledTime: '09:30',
        familyRepresentative: 'Nguyễn Văn Đại diện',
        prescriptionCount: 3,
        medicalRecordCount: 2,
        ratingStars: 5,
        recordState: 'ON_TIME',
      });
      const json = JSON.stringify(item);
      for (const clinicalField of ['icd10', 'diagnos', 'treatmentPlan', 'medicationName', 'reviewComment']) {
        expect(json).not.toContain(clinicalField);
      }
    });

    it('câu select tầng A không chọn trường lâm sàng nào', () => {
      const json = JSON.stringify(OPERATIONAL_ENCOUNTER_SELECT);
      for (const clinicalField of ['icd10', 'chiefComplaint', 'treatmentPlan', 'details', 'reviewComment', 'conditionSummary']) {
        expect(json).not.toContain(clinicalField);
      }
    });

    it('phân loại trạng thái hồ sơ: đúng hạn / nộp trễ / quá hạn', () => {
      const done = new Date();
      expect(getRecordState({ doctorCompletedAt: done, recordOverdueAt: null })).toBe('ON_TIME');
      expect(getRecordState({ doctorCompletedAt: done, recordOverdueAt: done })).toBe('LATE');
      expect(getRecordState({ doctorCompletedAt: null, recordOverdueAt: done })).toBe('OVERDUE');
      expect(getRecordState({ doctorCompletedAt: null, recordOverdueAt: null })).toBeNull();
    });

    it('thống kê bác sĩ: tổng hợp đúng và chặn bác sĩ CSYT khác', async () => {
      const repo = buildRepository({
        doctorActivityCounts: jest.fn().mockResolvedValue({
          byStatus: [
            { encounterType: 'HOME_VISIT', encounterStatus: 'COMPLETED', count: 6 },
            { encounterType: 'TELEHEALTH', encounterStatus: 'COMPLETED', count: 4 },
            { encounterType: 'HOME_VISIT', encounterStatus: 'CONFIRMED', count: 2 },
            { encounterType: 'TELEHEALTH', encounterStatus: 'CANCELLED', count: 1 },
          ],
          lateRecords: 2,
          overdueRecords: 1,
          ratingAverage: 4.5,
          ratingCount: 8,
          complaintsTotal: 3,
          complaintsOpen: 1,
          prescriptions: 12,
        }),
      });
      const service = new FacilityOversightService(repo);

      const result = await service.doctorActivity(facilityActor, 'doc-1', {});
      expect(result.summary).toMatchObject({
        total: 13,
        completed: 10,
        completedHomeVisit: 6,
        completedTelehealth: 4,
        upcoming: 2,
        cancelled: 1,
        onTimeRecordRate: 0.8,
        ratingAverage: 4.5,
        complaintsOpen: 1,
        prescriptions: 12,
      });
      expect(result.recent).toHaveLength(1);

      repo.findDoctorInFacility.mockResolvedValueOnce(null);
      await expect(service.doctorActivity(facilityActor, 'doc-other', {})).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });

  describe('tầng B – hồ sơ chuyên môn', () => {
    const meta = { clientIp: '10.0.0.1', userAgent: 'jest' };

    it('chặn ca không thuộc CSYT và không ghi audit', async () => {
      const repo = buildRepository({
        findOperationalEncounter: jest.fn().mockResolvedValue(
          buildEncounter({
            doctor: { id: 'doc-9', doctorName: 'BS khác', academicTitle: null, facilityId: 'fac-9' },
            contract: {
              id: 'c-9',
              contractNumber: 'HD-9',
              contractStatus: 'ACTIVE',
              facilityId: 'fac-9',
              familyUnit: { representativeUser: { fullName: 'X' } },
            },
          }),
        ),
      });
      const service = new FacilityOversightService(repo);

      await expect(
        service.openClinicalRecord(facilityActor, 'enc-1', { reason: 'Kiểm tra chất lượng định kỳ quý 4' }, meta),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(repo.findClinicalRecord).not.toHaveBeenCalled();
      expect(repo.writeClinicalAudit).not.toHaveBeenCalled();
    });

    it('bắt buộc lý do ≥ 20 ký tự khi không có khiếu nại đang mở', async () => {
      const repo = buildRepository();
      const service = new FacilityOversightService(repo);

      await expect(
        service.openClinicalRecord(facilityActor, 'enc-1', { reason: 'xem thử' }, meta),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(repo.findClinicalRecord).not.toHaveBeenCalled();
      expect(repo.writeClinicalAudit).not.toHaveBeenCalled();
    });

    it('mở theo lý do kiểm tra chất lượng và ghi audit kèm lý do', async () => {
      const repo = buildRepository();
      const service = new FacilityOversightService(repo);
      const reason = 'Kiểm tra chất lượng kê đơn định kỳ quý 4/2026';

      const result = await service.openClinicalRecord(facilityActor, 'enc-1', { reason }, meta);

      expect(result.basis).toBe('QUALITY_AUDIT');
      expect(repo.writeClinicalAudit).toHaveBeenCalledWith({
        actorUserId: 'fac-user-1',
        encounterId: 'enc-1',
        clientIp: '10.0.0.1',
        userAgent: 'jest',
        details: expect.objectContaining({ basis: 'QUALITY_AUDIT', reason, contractNumber: 'HD-001' }),
      });
    });

    it('khiếu nại đang mở cho phép mở không cần lý do, vẫn ghi audit', async () => {
      const repo = buildRepository({
        findOperationalEncounter: jest.fn().mockResolvedValue(
          buildEncounter({ complaints: [{ id: 'cmp-1', complaintCode: 'CP-1', status: 'INVESTIGATING' }] }),
        ),
      });
      const service = new FacilityOversightService(repo);

      const result = await service.openClinicalRecord(facilityActor, 'enc-1', {}, meta);

      expect(result.basis).toBe('OPEN_COMPLAINT');
      expect(repo.writeClinicalAudit).toHaveBeenCalledWith(
        expect.objectContaining({
          details: expect.objectContaining({ basis: 'OPEN_COMPLAINT', complaintCodes: ['CP-1'] }),
        }),
      );
    });

    it('khiếu nại đã đóng không còn là căn cứ – phải nêu lý do', async () => {
      const repo = buildRepository({
        findOperationalEncounter: jest.fn().mockResolvedValue(
          buildEncounter({ complaints: [{ id: 'cmp-1', complaintCode: 'CP-1', status: 'CLOSED' }] }),
        ),
      });
      const service = new FacilityOversightService(repo);
      await expect(service.openClinicalRecord(facilityActor, 'enc-1', {}, meta)).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it('trả về chẩn đoán, đơn thuốc và ghi chú đã chia sẻ', async () => {
      const repo = buildRepository({
        findClinicalRecord: jest.fn().mockResolvedValue({
          clinicalEmrs: [
            {
              id: 'emr-1',
              patient: { id: 'pat-1', fullName: 'Bà Lan' },
              chiefComplaint: 'Đau đầu',
              clinicalFindings: 'HA 150/90',
              icd10Code: 'I10',
              icd10Diagnosis: 'Tăng huyết áp vô căn',
              treatmentPlan: 'Dùng thuốc hạ áp',
              selfCareNotes: null,
              followUpDate: new Date('2026-12-15T00:00:00.000Z'),
              isFinalized: true,
              finalizedAt: new Date('2026-12-01T11:00:00.000Z'),
              diagnoses: [{ icd10Code: 'I10', nameSnapshot: 'Tăng huyết áp', isPrimary: true }],
              vitalSigns: [],
              prescriptions: [
                {
                  id: 'rx-1',
                  prescriptionCode: 'DT-1',
                  prescribedDate: new Date('2026-12-01T00:00:00.000Z'),
                  status: 'ISSUED',
                  instructions: null,
                  details: [{ medicationName: 'Amlodipin', dosage: '5mg', quantity: 30, unit: 'viên' }],
                },
              ],
            },
          ],
          consultNotes: [],
        }),
      });
      const service = new FacilityOversightService(repo);

      const result = await service.openClinicalRecord(
        facilityActor,
        'enc-1',
        { reason: 'Kiểm tra chất lượng kê đơn tăng huyết áp' },
        meta,
      );

      expect(result.medicalRecords[0]).toMatchObject({
        primaryDiagnosis: { icd10Code: 'I10', name: 'Tăng huyết áp vô căn' },
        followUpDate: '2026-12-15',
        prescriptions: [{ prescriptionCode: 'DT-1', items: [{ medicationName: 'Amlodipin' }] }],
      });
    });

    it('chi tiết ca trả đầy đủ diễn biến, bối cảnh và tự động ghi audit khi có hồ sơ chuyên môn', async () => {
      const repo = buildRepository({
        findEncounterDetail: jest.fn().mockResolvedValue(
          buildEncounterDetail({
            clinicalEmrs: [
              {
                id: 'emr-1',
                patient: { id: 'pat-1', fullName: 'Bà Lan' },
                chiefComplaint: 'Đau đầu',
                anamnesis: 'Đau âm ỉ 3 ngày',
                informantName: 'Anh Minh',
                informantRelation: 'Con trai',
                generalExam: 'Tỉnh táo, tiếp xúc tốt',
                clinicalFindings: 'HA 150/90',
                icd10Code: 'I10',
                icd10Diagnosis: 'Tăng huyết áp vô căn',
                treatmentPlan: 'Dùng thuốc hạ áp',
                selfCareNotes: 'Giảm muối',
                progression: 'STABLE',
                patientAdherenceStatus: 'GOOD',
                patientAdherenceNote: 'Uống đều buổi sáng',
                followUpDate: new Date('2026-12-15T00:00:00.000Z'),
                isFinalized: true,
                finalizedAt: new Date('2026-12-01T11:00:00.000Z'),
                diagnoses: [{ icd10Code: 'I10', nameSnapshot: 'Tăng huyết áp', isPrimary: true }],
                vitalSigns: [],
                homeMedications: [],
                referralOrder: null,
                prescriptions: [],
              },
            ] as unknown as EncounterDetailRecord['clinicalEmrs'],
          }),
        ),
        listClinicalAccessLog: jest.fn().mockResolvedValue([
          {
            timestamp: new Date('2026-12-02T08:00:00.000Z'),
            details: { basis: 'AUTO_FACILITY_OVERSIGHT' },
          },
        ]),
      });
      const service = new FacilityOversightService(repo);

      const detail = await service.getEncounter(facilityActor, 'enc-1', meta);

      expect(repo.writeClinicalAudit).toHaveBeenCalledWith(
        expect.objectContaining({
          actorUserId: 'fac-user-1',
          encounterId: 'enc-1',
          details: expect.objectContaining({ basis: 'AUTO_FACILITY_OVERSIGHT' }),
        }),
      );
      expect(detail.timeline.arrivedAt).toBe('2026-12-01T09:15:00.000Z');
      expect(detail).not.toHaveProperty('homeEnvironment');
      expect(detail.review?.reviewComment).toBe('Bác sĩ khám rất kỹ và tận tâm');
      expect(detail.medicalRecords[0]).toMatchObject({
        anamnesis: 'Đau âm ỉ 3 ngày',
        generalExam: 'Tỉnh táo, tiếp xúc tốt',
        progression: 'STABLE',
        patientAdherenceStatus: 'GOOD',
      });
      expect(detail.clinicalAccess).toEqual({
        requiresReason: false,
        minReasonLength: 20,
        history: [
          {
            accessedAt: '2026-12-02T08:00:00.000Z',
            basis: 'AUTO_FACILITY_OVERSIGHT',
            reason: null,
          },
        ],
      });
    });

    it('chi tiết ca không ghi audit khi chưa có dữ liệu chuyên môn và chặn CSYT khác', async () => {
      const repo = buildRepository();
      const service = new FacilityOversightService(repo);

      const detail = await service.getEncounter(facilityActor, 'enc-1', meta);
      expect(detail.medicalRecords).toEqual([]);
      expect(repo.writeClinicalAudit).not.toHaveBeenCalled();

      repo.findEncounterDetail.mockResolvedValueOnce(
        buildEncounterDetail({
          doctor: { id: 'doc-9', doctorName: 'BS khác', academicTitle: null, facilityId: 'fac-9' },
          contract: {
            id: 'c-9',
            contractNumber: 'HD-9',
            contractStatus: 'ACTIVE',
            facilityId: 'fac-9',
            familyUnit: { representativeUser: { fullName: 'X' } },
          },
        }),
      );
      await expect(service.getEncounter(facilityActor, 'enc-1', meta)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    });

    it.each(['EXPIRED', 'CANCELLED', 'TERMINATED'] as const)(
      'chặn getEncounter và openClinicalRecord khi hợp đồng ở trạng thái %s',
      async (endedStatus) => {
        const repo = buildRepository({
          findEncounterDetail: jest.fn().mockResolvedValue(
            buildEncounterDetail({
              contract: {
                id: 'contract-1',
                contractNumber: 'HD-001',
                contractStatus: endedStatus,
                facilityId: 'fac-1',
                familyUnit: { representativeUser: { fullName: 'Nguyễn Văn Đại diện' } },
              } as any,
            }),
          ),
          findOperationalEncounter: jest.fn().mockResolvedValue(
            buildEncounter({
              contract: {
                id: 'contract-1',
                contractNumber: 'HD-001',
                contractStatus: endedStatus,
                facilityId: 'fac-1',
                familyUnit: { representativeUser: { fullName: 'Nguyễn Văn Đại diện' } },
              } as any,
            }),
          ),
        });
        const service = new FacilityOversightService(repo);

        await expect(service.getEncounter(facilityActor, 'enc-1', meta)).rejects.toBeInstanceOf(
          ForbiddenException,
        );
        await expect(
          service.openClinicalRecord(
            facilityActor,
            'enc-1',
            { reason: 'Kiểm tra chất lượng hồ sơ ca khám định kỳ' },
            meta,
          ),
        ).rejects.toBeInstanceOf(ForbiddenException);
      },
    );

    it('loại bỏ tiền tố [SCHEDULE_META:{...}] khỏi cancelReason trong danh sách và chi tiết ca', async () => {
      const itemWithText = toOperationalItem(
        buildEncounter({
          cancelReason:
            '[SCHEDULE_META:{"stage":"MANUAL_SLOT_REQUIRED","slotWindow":"AFTERNOON"}] Gia đình bận đột xuất',
        }),
      );
      expect(itemWithText.cancelReason).toBe('Gia đình bận đột xuất');

      const itemMetaOnly = toOperationalItem(
        buildEncounter({
          cancelReason:
            '[SCHEDULE_META:{"stage":"AWAITING_FAMILY_CONFIRM","milestoneIndex":1}]',
        }),
      );
      expect(itemMetaOnly.cancelReason).toBeNull();

      const repo = buildRepository({
        findEncounterDetail: jest.fn().mockResolvedValue(
          buildEncounterDetail({
            cancelReason:
              '[SCHEDULE_META:{"stage":"CADENCE_DRAFT","milestoneIndex":2}] Bác sĩ đổi lịch',
          }),
        ),
      });
      const service = new FacilityOversightService(repo);
      const detail = await service.getEncounter(facilityActor, 'enc-1', meta);
      expect(detail.cancelReason).toBe('Bác sĩ đổi lịch');
    });
  });
});
