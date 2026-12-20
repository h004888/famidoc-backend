import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { DoctorContinuityService } from '../services/doctor-continuity.service';

const DOCTOR_USER_ID = '11111111-1111-4111-8111-111111111111';
const DOCTOR_ID = '22222222-2222-4222-8222-222222222222';
const CANDIDATE_USER_ID = '33333333-3333-4333-8333-333333333333';
const CANDIDATE_DOCTOR_ID = '44444444-4444-4444-8444-444444444444';
const FACILITY_USER_ID = '55555555-5555-4555-8555-555555555555';
const FACILITY_ID = '66666666-6666-4666-8666-666666666666';
const FAMILY_USER_ID = '77777777-7777-4777-8777-777777777777';
const CONTRACT_ID = '88888888-8888-4888-8888-888888888888';
const INCIDENT_ID = '99999999-9999-4999-8999-999999999999';
const ADMIN_USER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

function buildMockTx() {
  return {
    $queryRaw: jest.fn().mockResolvedValue([]),
    doctor: {
      findUnique: jest.fn(),
      findMany: jest.fn(),
      update: jest.fn(),
    },
    medicalContract: {
      findMany: jest.fn(),
      count: jest.fn(),
      update: jest.fn(),
    },
    encounter: {
      findMany: jest.fn(),
      updateMany: jest.fn(),
    },
    doctorContinuityIncident: {
      findMany: jest.fn(),
      findUnique: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      count: jest.fn(),
    },
    contractAddendum: {
      create: jest.fn(),
    },
    user: {
      findMany: jest.fn().mockResolvedValue([{ id: ADMIN_USER_ID }]),
    },
    notification: {
      createMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    auditLog: {
      create: jest.fn().mockResolvedValue({ id: 1n }),
    },
  };
}

/** Mock tx đủ cho luồng chấm dứt hợp đồng từ hồ sơ sự cố. */
function buildTerminationTx(incidentOverrides: Record<string, unknown>) {
  const base = buildMockTx();
  const contract = {
    id: CONTRACT_ID,
    contractNumber: 'HD-001',
    contractStatus: 'ACTIVE',
    doctorId: DOCTOR_ID,
    familyUnit: { representativeUserId: FAMILY_USER_ID },
    facility: { id: FACILITY_ID, userId: FACILITY_USER_ID },
    doctor: { id: DOCTOR_ID, userId: DOCTOR_USER_ID },
  };
  const incident = {
    id: INCIDENT_ID,
    contractId: CONTRACT_ID,
    facilityId: FACILITY_ID,
    originalDoctorId: DOCTOR_ID,
    proposedDoctorId: null,
    proposalHistory: [],
    contract,
    facility: {
      id: FACILITY_ID,
      userId: FACILITY_USER_ID,
      facilityName: 'PK A',
    },
    originalDoctor: { id: DOCTOR_ID, userId: DOCTOR_USER_ID },
    proposedDoctor: incidentOverrides.proposedDoctorId
      ? { id: CANDIDATE_DOCTOR_ID, userId: CANDIDATE_USER_ID }
      : null,
    ...incidentOverrides,
  };
  base.doctorContinuityIncident.findUnique.mockResolvedValue(incident);
  base.doctorContinuityIncident.update.mockImplementation(
    async ({ data }: any) => ({
      ...incident,
      ...data,
      slaDeadlineAt: new Date(Date.now() + 86_400_000),
    }),
  );
  base.medicalContract.findMany.mockResolvedValue([]);
  return {
    ...base,
    medicalContract: {
      ...base.medicalContract,
      findUnique: jest.fn().mockResolvedValue(contract),
    },
    encounter: {
      ...base.encounter,
      findFirst: jest.fn().mockResolvedValue(null),
    },
    invoice: { updateMany: jest.fn() },
    contractAddendum: { ...base.contractAddendum, updateMany: jest.fn() },
    doctorContinuityIncident: {
      ...base.doctorContinuityIncident,
      updateMany: jest.fn(),
    },
  };
}

describe('DoctorContinuityService', () => {
  describe('Task 3.2: reportIncident & updateDoctorAvailability', () => {
    it('bác sĩ tự báo sự cố: tạm ngưng nhận hợp đồng mới, tạo hồ sơ OPEN cho HD ACTIVE, bỏ qua HD đã có sự cố và trả cảnh báo ca đang diễn ra', async () => {
      const tx = buildMockTx();
      tx.doctor.findUnique.mockResolvedValue({
        id: DOCTOR_ID,
        userId: DOCTOR_USER_ID,
        doctorName: 'BS Nguyễn Văn A',
        facility: {
          id: FACILITY_ID,
          userId: FACILITY_USER_ID,
          facilityName: 'PK Gia Đình A',
        },
      });
      tx.doctor.update.mockResolvedValue({});
      tx.medicalContract.findMany.mockResolvedValue([
        {
          id: CONTRACT_ID,
          contractNumber: 'HD-2026-001',
          facilityId: FACILITY_ID,
          familyUnit: {
            id: 'fam-1',
            representativeUserId: FAMILY_USER_ID,
            representativeUser: { fullName: 'Anh Nam' },
          },
          facility: {
            id: FACILITY_ID,
            userId: FACILITY_USER_ID,
            facilityName: 'PK Gia Đình A',
          },
        },
        {
          id: 'already-open-contract',
          contractNumber: 'HD-2026-002',
          facilityId: FACILITY_ID,
          familyUnit: {
            id: 'fam-2',
            representativeUserId: 'fam-user-2',
            representativeUser: { fullName: 'Chị Hoa' },
          },
          facility: {
            id: FACILITY_ID,
            userId: FACILITY_USER_ID,
            facilityName: 'PK Gia Đình A',
          },
        },
      ]);
      tx.encounter.findMany.mockResolvedValue([
        {
          id: 'enc-in-progress',
          contractId: CONTRACT_ID,
          encounterStatus: 'IN_PROGRESS',
          scheduledDate: new Date('2026-12-05'),
          scheduledTime: new Date('1970-01-01T08:00:00.000Z'),
        },
      ]);
      tx.doctorContinuityIncident.findMany.mockResolvedValue([
        {
          contractId: 'already-open-contract',
          id: 'inc-existing',
          incidentCode: 'INC-OLD',
        },
      ]);
      tx.doctorContinuityIncident.create.mockResolvedValue({
        id: INCIDENT_ID,
        incidentCode: 'INC-20261205-ABCD1',
        contractId: CONTRACT_ID,
        status: 'OPEN',
      });

      const prisma = {
        $transaction: jest.fn((fn: any) => fn(tx)),
      } as any;
      const slotLedger = {
        listOccupied: jest.fn(),
        transferContractFutureBookings: jest.fn(),
      } as any;
      const service = new DoctorContinuityService(prisma, slotLedger);

      const res = await service.reportIncident(
        { id: DOCTOR_USER_ID, role: 'DOCTOR' } as any,
        {
          reasonCategory: 'ILLNESS',
          reasonDetail: 'Bác sĩ bị ốm nặng phải nhập viện điều trị nội trú',
        },
        '127.0.0.1',
      );

      expect(tx.doctor.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: DOCTOR_ID },
          data: expect.objectContaining({ acceptingNewContracts: false }),
        }),
      );
      expect(res.createdCount).toBe(1);
      expect(res.skippedContractIds).toEqual(['already-open-contract']);
      expect(res.ongoingEncounterWarnings).toHaveLength(1);
      expect(tx.notification.createMany).toHaveBeenCalled();
      expect(tx.auditLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            action: 'REPORT_DOCTOR_FORCE_MAJEURE_INCIDENT',
          }),
        }),
      );
    });

    it('chặn CSYT báo sự cố cho bác sĩ thuộc cơ sở y tế khác', async () => {
      const tx = buildMockTx();
      tx.doctor.findUnique.mockResolvedValue({
        id: DOCTOR_ID,
        userId: DOCTOR_USER_ID,
        doctorName: 'BS A',
        facility: {
          id: FACILITY_ID,
          userId: 'other-facility-user',
          facilityName: 'PK Khác',
        },
      });
      const prisma = { $transaction: jest.fn((fn: any) => fn(tx)) } as any;
      const service = new DoctorContinuityService(prisma, {} as any);

      await expect(
        service.reportIncident(
          { id: FACILITY_USER_ID, role: 'HEALTHCARE_FACILITY' } as any,
          {
            doctorId: DOCTOR_ID,
            reasonCategory: 'ACCIDENT',
            reasonDetail: 'Bác sĩ gặp tai nạn giao thông không thể đi khám',
          },
        ),
      ).rejects.toThrow(ForbiddenException);
    });

    it('chặn 409 Conflict khi báo sự cố lặp lại cho bác sĩ 0 HĐ ACTIVE đã tạm ngưng', async () => {
      const tx = buildMockTx();
      tx.doctor.findUnique.mockResolvedValue({
        id: DOCTOR_ID,
        userId: DOCTOR_USER_ID,
        doctorName: 'BS A',
        onboardingStatus: 'ACTIVE',
        acceptingNewContracts: false,
        facility: {
          id: FACILITY_ID,
          userId: FACILITY_USER_ID,
          facilityName: 'PK Tâm An',
        },
      });
      tx.medicalContract.findMany.mockResolvedValue([]);
      const prisma = { $transaction: jest.fn((fn: any) => fn(tx)) } as any;
      const service = new DoctorContinuityService(prisma, {} as any);

      await expect(
        service.reportIncident(
          { id: FACILITY_USER_ID, role: 'HEALTHCARE_FACILITY' } as any,
          {
            doctorId: DOCTOR_ID,
            reasonCategory: 'ILLNESS',
            reasonDetail: 'Bác sĩ vẫn đang nằm viện điều trị',
          },
        ),
      ).rejects.toThrow(ConflictException);
      expect(tx.doctor.update).not.toHaveBeenCalled();
      expect(tx.notification.createMany).not.toHaveBeenCalled();
    });

    it('trả về pendingContractCount khi tạm ngưng bác sĩ có 0 HĐ ACTIVE nhưng còn HĐ PENDING_*', async () => {
      const tx = buildMockTx();
      tx.doctor.findUnique.mockResolvedValue({
        id: DOCTOR_ID,
        userId: DOCTOR_USER_ID,
        doctorName: 'BS A',
        onboardingStatus: 'ACTIVE',
        acceptingNewContracts: true,
        facility: {
          id: FACILITY_ID,
          userId: FACILITY_USER_ID,
          facilityName: 'PK Tâm An',
        },
      });
      tx.medicalContract.findMany.mockResolvedValue([]);
      tx.medicalContract.count = jest.fn().mockResolvedValue(2);
      tx.encounter.findMany.mockResolvedValue([]);
      tx.user.findMany.mockResolvedValue([{ id: 'admin-1' }]);
      const prisma = { $transaction: jest.fn((fn: any) => fn(tx)) } as any;
      const service = new DoctorContinuityService(prisma, {} as any);

      const res = await service.reportIncident(
        { id: FACILITY_USER_ID, role: 'HEALTHCARE_FACILITY' } as any,
        {
          doctorId: DOCTOR_ID,
          reasonCategory: 'ILLNESS',
          reasonDetail: 'Bác sĩ bị ốm đột xuất cần tạm ngưng nhận gia đình',
        },
      );

      expect(res.createdCount).toBe(0);
      expect(res.pendingContractCount).toBe(2);
      expect(tx.medicalContract.count).toHaveBeenCalledWith({
        where: {
          doctorId: DOCTOR_ID,
          contractStatus: {
            in: [
              'PENDING_DOCTOR_REVIEW',
              'PENDING_APPROVAL',
              'PENDING_PAYMENT',
              'PAID_PENDING_APPROVAL',
              'PENDING_ACTIVATION',
            ],
          },
        },
      });
    });

    it('cho phép CSYT chủ quản khôi phục acceptingNewContracts = true cho bác sĩ ACTIVE', async () => {
      const tx = buildMockTx();
      tx.doctor.findUnique.mockResolvedValue({
        id: DOCTOR_ID,
        onboardingStatus: 'ACTIVE',
        unavailableReason: 'Ốm',
        facility: { id: FACILITY_ID, userId: FACILITY_USER_ID },
      });
      tx.doctor.update.mockResolvedValue({
        id: DOCTOR_ID,
        doctorName: 'BS A',
        onboardingStatus: 'ACTIVE',
        acceptingNewContracts: true,
        unavailableReason: null,
        unavailableSince: null,
      });
      const prisma = { $transaction: jest.fn((fn: any) => fn(tx)) } as any;
      const service = new DoctorContinuityService(prisma, {} as any);

      const updated = await service.updateDoctorAvailability(
        { id: FACILITY_USER_ID, role: 'HEALTHCARE_FACILITY' } as any,
        DOCTOR_ID,
        { acceptingNewContracts: true },
      );

      expect(updated.acceptingNewContracts).toBe(true);
      expect(tx.auditLog.create).toHaveBeenCalled();
    });
  });

  describe('Task 3.3: proposeReplacementDoctor, decideDoctorHandover & escalateNoReplacement', () => {
    it('CSYT đề xuất bác sĩ thay thế hợp lệ cùng CSYT -> chuyển PENDING_DOCTOR_ACCEPT', async () => {
      const tx = buildMockTx();
      tx.doctorContinuityIncident.findUnique.mockResolvedValue({
        id: INCIDENT_ID,
        contractId: CONTRACT_ID,
        facilityId: FACILITY_ID,
        originalDoctorId: DOCTOR_ID,
        status: 'OPEN',
        proposalHistory: [],
        facility: {
          id: FACILITY_ID,
          userId: FACILITY_USER_ID,
          facilityName: 'PK A',
        },
        contract: {
          id: CONTRACT_ID,
          contractNumber: 'HD-001',
          contractStatus: 'ACTIVE',
        },
      });
      tx.doctor.findUnique.mockResolvedValue({
        id: CANDIDATE_DOCTOR_ID,
        userId: CANDIDATE_USER_ID,
        facilityId: FACILITY_ID,
        doctorName: 'BS Trần Thị B',
        specialty: 'Y học gia đình',
        clinicalTier: 'SENIOR',
        onboardingStatus: 'ACTIVE',
        acceptingNewContracts: true,
        activePanelCount: 2,
        maxPanelCapacity: 10,
      });
      tx.medicalContract.count.mockResolvedValue(2);
      tx.doctorContinuityIncident.update.mockResolvedValue({
        id: INCIDENT_ID,
        status: 'PENDING_DOCTOR_ACCEPT',
        proposedDoctorId: CANDIDATE_DOCTOR_ID,
        slaDeadlineAt: new Date(Date.now() + 86400000),
      });

      const prisma = { $transaction: jest.fn((fn: any) => fn(tx)) } as any;
      const service = new DoctorContinuityService(prisma, {} as any);

      const res = await service.proposeReplacementDoctor(
        { id: FACILITY_USER_ID, role: 'HEALTHCARE_FACILITY' } as any,
        INCIDENT_ID,
        { doctorId: CANDIDATE_DOCTOR_ID, note: 'Bác sĩ tương đương' },
      );

      expect(res.status).toBe('PENDING_DOCTOR_ACCEPT');
      expect(tx.notification.createMany).toHaveBeenCalled();
    });

    it('từ chối đề xuất bác sĩ thuộc cơ sở y tế khác hoặc đã đầy quota', async () => {
      const tx = buildMockTx();
      tx.doctorContinuityIncident.findUnique.mockResolvedValue({
        id: INCIDENT_ID,
        contractId: CONTRACT_ID,
        facilityId: FACILITY_ID,
        originalDoctorId: DOCTOR_ID,
        status: 'OPEN',
        proposalHistory: [],
        facility: { id: FACILITY_ID, userId: FACILITY_USER_ID, facilityName: 'PK A' },
        contract: { id: CONTRACT_ID, contractNumber: 'HD-001', contractStatus: 'ACTIVE' },
      });
      tx.doctor.findUnique.mockResolvedValueOnce({
        id: CANDIDATE_DOCTOR_ID,
        userId: CANDIDATE_USER_ID,
        facilityId: 'other-facility',
        doctorName: 'BS Khác CSYT',
        onboardingStatus: 'ACTIVE',
        acceptingNewContracts: true,
        maxPanelCapacity: 10,
      });
      const prisma = { $transaction: jest.fn((fn: any) => fn(tx)) } as any;
      const service = new DoctorContinuityService(prisma, {} as any);

      await expect(
        service.proposeReplacementDoctor(
          { id: FACILITY_USER_ID, role: 'HEALTHCARE_FACILITY' } as any,
          INCIDENT_ID,
          { doctorId: CANDIDATE_DOCTOR_ID },
        ),
      ).rejects.toThrow(BadRequestException);

      tx.doctor.findUnique.mockResolvedValueOnce({
        id: CANDIDATE_DOCTOR_ID,
        userId: CANDIDATE_USER_ID,
        facilityId: FACILITY_ID,
        doctorName: 'BS Đầy Quota',
        onboardingStatus: 'ACTIVE',
        acceptingNewContracts: true,
        maxPanelCapacity: 5,
      });
      tx.medicalContract.count.mockResolvedValueOnce(5);

      await expect(
        service.proposeReplacementDoctor(
          { id: FACILITY_USER_ID, role: 'HEALTHCARE_FACILITY' } as any,
          INCIDENT_ID,
          { doctorId: CANDIDATE_DOCTOR_ID },
        ),
      ).rejects.toThrow(ConflictException);
    });

    it('bác sĩ ứng viên ACCEPT -> PENDING_FAMILY_CONSENT có familyTermsHash; REJECT -> quay lại OPEN', async () => {
      const tx = buildMockTx();
      const baseIncident = {
        id: INCIDENT_ID,
        contractId: CONTRACT_ID,
        facilityId: FACILITY_ID,
        originalDoctorId: DOCTOR_ID,
        status: 'PENDING_DOCTOR_ACCEPT',
        proposalHistory: [],
        proposedDoctor: {
          id: CANDIDATE_DOCTOR_ID,
          userId: CANDIDATE_USER_ID,
          doctorName: 'BS Trần Thị B',
          specialty: 'Y học gia đình',
          clinicalTier: 'SENIOR',
        },
        facility: { id: FACILITY_ID, userId: FACILITY_USER_ID, facilityName: 'PK A' },
        contract: {
          id: CONTRACT_ID,
          contractNumber: 'HD-001',
          contractStatus: 'ACTIVE',
          familyUnit: { representativeUserId: FAMILY_USER_ID },
        },
      };
      tx.doctorContinuityIncident.findUnique.mockResolvedValue(baseIncident);
      tx.doctor.findUnique.mockResolvedValue({
        id: CANDIDATE_DOCTOR_ID,
        userId: CANDIDATE_USER_ID,
        facilityId: FACILITY_ID,
        doctorName: 'BS Trần Thị B',
        onboardingStatus: 'ACTIVE',
        acceptingNewContracts: true,
        maxPanelCapacity: 10,
      });
      tx.medicalContract.count.mockResolvedValue(2);
      tx.doctorContinuityIncident.update.mockImplementation(
        async ({ data }: any) => ({
          id: INCIDENT_ID,
          ...data,
          slaDeadlineAt: new Date(Date.now() + 86400000),
        }),
      );

      const prisma = { $transaction: jest.fn((fn: any) => fn(tx)) } as any;
      const service = new DoctorContinuityService(prisma, {} as any);

      const accepted = await service.decideDoctorHandover(
        { id: CANDIDATE_USER_ID, role: 'DOCTOR' } as any,
        INCIDENT_ID,
        { decision: 'ACCEPT', note: 'Sẵn sàng tiếp nhận' },
      );
      expect(accepted.status).toBe('PENDING_FAMILY_CONSENT');
      expect(accepted.familyTermsHash).toMatch(/^[0-9a-f]{64}$/);

      const rejected = await service.decideDoctorHandover(
        { id: CANDIDATE_USER_ID, role: 'DOCTOR' } as any,
        INCIDENT_ID,
        { decision: 'REJECT', note: 'Không phù hợp chuyên khoa điều trị' },
      );
      expect(rejected.status).toBe('OPEN');
      expect(rejected.proposedDoctorId).toBeNull();
    });

    it('CSYT đánh dấu không có bác sĩ thay thế -> chuyển ESCALATED_NO_REPLACEMENT', async () => {
      const tx = buildMockTx();
      tx.doctorContinuityIncident.findUnique.mockResolvedValue({
        id: INCIDENT_ID,
        contractId: CONTRACT_ID,
        facilityId: FACILITY_ID,
        status: 'OPEN',
        proposalHistory: [],
        facility: { id: FACILITY_ID, userId: FACILITY_USER_ID, facilityName: 'PK A' },
        contract: {
          id: CONTRACT_ID,
          contractNumber: 'HD-001',
          familyUnit: { representativeUserId: FAMILY_USER_ID },
        },
      });
      tx.doctorContinuityIncident.update.mockResolvedValue({
        id: INCIDENT_ID,
        status: 'ESCALATED_NO_REPLACEMENT',
        slaDeadlineAt: new Date(Date.now() + 86400000),
      });
      const prisma = { $transaction: jest.fn((fn: any) => fn(tx)) } as any;
      const service = new DoctorContinuityService(prisma, {} as any);

      const res = await service.escalateNoReplacement(
        { id: FACILITY_USER_ID, role: 'HEALTHCARE_FACILITY' } as any,
        INCIDENT_ID,
        { reason: 'Cơ sở y tế hiện không còn bác sĩ thay thế nào còn trống slot' },
      );
      expect(res.status).toBe('ESCALATED_NO_REPLACEMENT');
      expect(tx.medicalContract.update).not.toHaveBeenCalled();
    });
  });

  describe('Task 3.4: decideFamilyReplacement (atomic swap, addendum & schedule sync)', () => {
    const validHash =
      'a'.repeat(64);

    it('Gia đình APPROVE đúng termsHash: đổi doctorId, cập nhật panel, tạo phụ lục DOCTOR_REPLACEMENT 0 VNĐ và đồng bộ lịch hẹn có 1 ca trống + 1 ca trùng', async () => {
      const tx = buildMockTx();
      tx.doctorContinuityIncident.findUnique.mockResolvedValue({
        id: INCIDENT_ID,
        incidentCode: 'INC-20261205-001',
        contractId: CONTRACT_ID,
        facilityId: FACILITY_ID,
        originalDoctorId: DOCTOR_ID,
        proposedDoctorId: CANDIDATE_DOCTOR_ID,
        proposedByUserId: FACILITY_USER_ID,
        proposedAt: new Date('2026-12-05T00:00:00Z'),
        doctorAcceptedAt: new Date('2026-12-05T00:30:00Z'),
        reasonCategory: 'ILLNESS',
        reasonDetail: 'Bác sĩ nhập viện',
        familyTermsHash: validHash,
        status: 'PENDING_FAMILY_CONSENT',
        proposalHistory: [],
        contract: {
          id: CONTRACT_ID,
          contractNumber: 'HD-001',
          contractStatus: 'ACTIVE',
          familyUnit: { id: 'fam-1', representativeUserId: FAMILY_USER_ID },
        },
        facility: { id: FACILITY_ID, userId: FACILITY_USER_ID, facilityName: 'PK A' },
        originalDoctor: {
          id: DOCTOR_ID,
          userId: DOCTOR_USER_ID,
          doctorName: 'BS Cũ',
          specialty: 'Y học gia đình',
        },
        proposedDoctor: {
          id: CANDIDATE_DOCTOR_ID,
          userId: CANDIDATE_USER_ID,
          doctorName: 'BS Mới',
          specialty: 'Y học gia đình',
        },
      });
      tx.doctor.findUnique.mockResolvedValue({
        id: CANDIDATE_DOCTOR_ID,
        userId: CANDIDATE_USER_ID,
        facilityId: FACILITY_ID,
        doctorName: 'BS Mới',
        specialty: 'Y học gia đình',
        clinicalTier: 'SENIOR',
        onboardingStatus: 'ACTIVE',
        acceptingNewContracts: true,
        maxPanelCapacity: 10,
      });
      tx.medicalContract.count
        .mockResolvedValueOnce(2) // verifyEligibleReplacementDoctor
        .mockResolvedValueOnce(1) // oldDoctorActiveCount
        .mockResolvedValueOnce(3); // newDoctorActiveCount
      tx.contractAddendum.create.mockResolvedValue({
        id: 'addendum-1',
        addendumNumber: 'PL-BS-123456',
        addendumType: 'DOCTOR_REPLACEMENT',
        additionalAmount: 0,
        status: 'ACTIVE',
      });
      tx.encounter.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([
        {
          id: 'enc-ok',
          encounterType: 'HOME_VISIT',
          scheduledDate: new Date('2026-12-15T00:00:00.000Z'),
          scheduledTime: new Date('1970-01-01T08:00:00.000Z'),
          slotWindow: 'MORNING',
        },
        {
          id: 'enc-conflict',
          encounterType: 'TELEHEALTH',
          scheduledDate: new Date('2026-12-20T00:00:00.000Z'),
          scheduledTime: new Date('1970-01-01T14:00:00.000Z'),
          slotWindow: 'AFTERNOON',
        },
      ]);
      tx.doctorContinuityIncident.update.mockImplementation(
        async ({ data }: any) => ({
          id: INCIDENT_ID,
          ...data,
          slaDeadlineAt: new Date(Date.now() + 86400000),
        }),
      );

      const slotLedger = {
        transferContractFutureBookings: jest.fn().mockResolvedValue({
          transferredEncounterIds: ['enc-ok'],
          conflictEncounterIds: ['enc-conflict'],
        }),
      } as any;
      (tx as any).profileRevisionRequest = {
        findMany: jest
          .fn()
          .mockResolvedValue([
            { id: 'rev-1', proposedFiles: [{ fileKey: 'rev/cchn.pdf' }] },
          ]),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      };
      const storage = { deleteFile: jest.fn().mockResolvedValue(undefined) };
      const prisma = { $transaction: jest.fn((fn: any) => fn(tx)) } as any;
      const service = new DoctorContinuityService(
        prisma,
        slotLedger,
        undefined,
        storage as any,
      );

      const res = await service.decideFamilyReplacement(
        { id: FAMILY_USER_ID, role: 'FAMILY_REP' } as any,
        INCIDENT_ID,
        { decision: 'APPROVE', termsHash: validHash },
        '127.0.0.1',
      );

      expect(res.status).toBe('RESOLVED_REPLACED');
      // Bản chỉnh sửa hồ sơ đang chờ của bác sĩ bị thay thế phải tự hủy.
      expect(
        (tx as any).profileRevisionRequest.updateMany,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ status: 'CANCELLED' }),
        }),
      );
      expect(storage.deleteFile).toHaveBeenCalledWith('rev/cchn.pdf');
      expect(tx.medicalContract.update).toHaveBeenCalledWith({
        where: { id: CONTRACT_ID },
        data: { doctorId: CANDIDATE_DOCTOR_ID },
      });
      expect(tx.contractAddendum.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            addendumType: 'DOCTOR_REPLACEMENT',
            additionalAmount: 0,
            status: 'ACTIVE',
            termsHash: validHash,
          }),
        }),
      );
      expect(tx.encounter.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: { in: ['enc-conflict'] } },
          data: expect.objectContaining({ needsReschedule: true }),
        }),
      );
      expect(res.scheduleSyncSummary).toEqual({
        totalFutureEncounters: 2,
        transferredCount: 1,
        conflictCount: 1,
        transferredEncounterIds: ['enc-ok'],
        conflictEncounterIds: ['enc-conflict'],
        expiredCancelledCount: 0,
        refundedHomeVisits: 0,
        refundedTelehealth: 0,
      });
    });

    it('chặn Gia đình APPROVE với termsHash lỗi thời bằng 409 Conflict', async () => {
      const tx = buildMockTx();
      tx.doctorContinuityIncident.findUnique.mockResolvedValue({
        id: INCIDENT_ID,
        contractId: CONTRACT_ID,
        facilityId: FACILITY_ID,
        originalDoctorId: DOCTOR_ID,
        proposedDoctorId: CANDIDATE_DOCTOR_ID,
        familyTermsHash: validHash,
        status: 'PENDING_FAMILY_CONSENT',
        contract: {
          id: CONTRACT_ID,
          contractStatus: 'ACTIVE',
          familyUnit: { representativeUserId: FAMILY_USER_ID },
        },
        proposedDoctor: { id: CANDIDATE_DOCTOR_ID, doctorName: 'BS Mới' },
      });
      const prisma = { $transaction: jest.fn((fn: any) => fn(tx)) } as any;
      const service = new DoctorContinuityService(prisma, {} as any);

      await expect(
        service.decideFamilyReplacement(
          { id: FAMILY_USER_ID, role: 'FAMILY_REP' } as any,
          INCIDENT_ID,
          { decision: 'APPROVE', termsHash: 'b'.repeat(64) },
        ),
      ).rejects.toThrow(ConflictException);
    });

    it('Gia đình REJECT không đổi doctorId và chuyển về OPEN khi rejectAction = WAIT_ANOTHER', async () => {
      const tx = buildMockTx();
      tx.doctorContinuityIncident.findUnique.mockResolvedValue({
        id: INCIDENT_ID,
        contractId: CONTRACT_ID,
        facilityId: FACILITY_ID,
        originalDoctorId: DOCTOR_ID,
        proposedDoctorId: CANDIDATE_DOCTOR_ID,
        familyTermsHash: validHash,
        status: 'PENDING_FAMILY_CONSENT',
        proposalHistory: [],
        contract: {
          id: CONTRACT_ID,
          contractNumber: 'HD-001',
          contractStatus: 'ACTIVE',
          familyUnit: { representativeUserId: FAMILY_USER_ID },
        },
        facility: { id: FACILITY_ID, userId: FACILITY_USER_ID, facilityName: 'PK A' },
        proposedDoctor: { id: CANDIDATE_DOCTOR_ID, doctorName: 'BS Mới' },
      });
      tx.doctorContinuityIncident.update.mockImplementation(
        async ({ data }: any) => ({
          id: INCIDENT_ID,
          ...data,
          slaDeadlineAt: new Date(Date.now() + 86400000),
        }),
      );
      const prisma = { $transaction: jest.fn((fn: any) => fn(tx)) } as any;
      const service = new DoctorContinuityService(prisma, {} as any);

      const retryRes = await service.decideFamilyReplacement(
        { id: FAMILY_USER_ID, role: 'FAMILY_REP' } as any,
        INCIDENT_ID,
        {
          decision: 'REJECT',
          reason: 'Muốn chọn bác sĩ có chuyên khoa tim mạch',
          rejectAction: 'WAIT_ANOTHER',
        },
      );
      expect(retryRes.status).toBe('OPEN');
      expect(tx.medicalContract.update).not.toHaveBeenCalled();

      const adminNotifs = tx.notification.createMany.mock.calls
        .flatMap((call: any[]) => call[0]?.data ?? [])
        .filter((row: any) => row.userId === ADMIN_USER_ID);
      expect(adminNotifs).toHaveLength(1);
      expect(adminNotifs[0].content).not.toContain('OPEN');
      expect(adminNotifs[0].content).toContain(
        'Đang chờ CSYT đề xuất bác sĩ thay thế',
      );
    });

    it('Gia đình REJECT + TERMINATE: hủy hồ sơ, chấm dứt hợp đồng và thông báo các bên, không nhắc hoàn tiền', async () => {
      const tx = buildTerminationTx({
        status: 'PENDING_FAMILY_CONSENT',
        proposedDoctorId: CANDIDATE_DOCTOR_ID,
      });
      const prisma = { $transaction: jest.fn((fn: any) => fn(tx)) } as any;
      const slotLedger = { releaseContractHolds: jest.fn() } as any;
      const service = new DoctorContinuityService(prisma, slotLedger);

      const res = await service.decideFamilyReplacement(
        { id: FAMILY_USER_ID, role: 'FAMILY_REP' } as any,
        INCIDENT_ID,
        {
          decision: 'REJECT',
          rejectAction: 'TERMINATE',
          reason: 'Gia đình không muốn đổi bác sĩ phụ trách',
        },
      );

      expect(res.status).toBe('CANCELLED');
      expect(res.contract.contractStatus).toBe('TERMINATED');
      expect(tx.doctorContinuityIncident.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: 'CANCELLED',
            proposalHistory: [
              expect.objectContaining({
                type: 'FAMILY_REJECTED_AND_TERMINATED',
              }),
            ],
          }),
        }),
      );
      expect(tx.medicalContract.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ contractStatus: 'TERMINATED' }),
        }),
      );
      expect(slotLedger.releaseContractHolds).toHaveBeenCalledWith(
        tx,
        CONTRACT_ID,
      );
      const rows = tx.notification.createMany.mock.calls.flatMap(
        (call: any[]) => call[0]?.data ?? [],
      );
      expect(rows.map((row: any) => row.userId).sort()).toEqual(
        [
          FACILITY_USER_ID,
          ADMIN_USER_ID,
          DOCTOR_USER_ID,
          CANDIDATE_USER_ID,
        ].sort(),
      );
      for (const row of rows) expect(row.content).not.toMatch(/hoàn tiền/i);
      expect(tx.auditLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            action: 'FAMILY_REJECT_REPLACEMENT_AND_TERMINATE',
          }),
        }),
      );
    });

    it('Gia đình TERMINATE khi đang có lượt khám diễn ra -> 409 và hợp đồng không đổi', async () => {
      const tx = buildTerminationTx({ status: 'PENDING_FAMILY_CONSENT' });
      tx.encounter.findFirst.mockResolvedValue({ id: 'enc-running' });
      const prisma = { $transaction: jest.fn((fn: any) => fn(tx)) } as any;
      const service = new DoctorContinuityService(prisma, {} as any);

      await expect(
        service.decideFamilyReplacement(
          { id: FAMILY_USER_ID, role: 'FAMILY_REP' } as any,
          INCIDENT_ID,
          {
            decision: 'REJECT',
            rejectAction: 'TERMINATE',
            reason: 'Gia đình không muốn đổi bác sĩ phụ trách',
          },
        ),
      ).rejects.toMatchObject({
        status: 409,
        errorCode: 'CONTRACT_HAS_ONGOING_ENCOUNTER',
      });
      // Lỗi ném ra khỏi $transaction nên mục cập nhật hồ sơ được rollback.
      expect(tx.medicalContract.update).not.toHaveBeenCalled();
      expect(tx.notification.createMany).not.toHaveBeenCalled();
    });
  });

  describe('Scenario coverage: listCandidateDoctors, listIncidents & proposeReplacementDoctor role guard', () => {
    it('listCandidateDoctors chỉ trả bác sĩ cùng CSYT còn quota và tính đúng conflictCount / conflictDates', async () => {
      const prisma = {
        doctorContinuityIncident: {
          findUnique: jest.fn().mockResolvedValue({
            id: INCIDENT_ID,
            contractId: CONTRACT_ID,
            facilityId: FACILITY_ID,
            originalDoctorId: DOCTOR_ID,
            facility: { id: FACILITY_ID, userId: FACILITY_USER_ID },
            originalDoctor: {
              id: DOCTOR_ID,
              clinicalTier: 'STANDARD',
              specialty: 'Y học gia đình',
            },
          }),
        },
        doctor: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: CANDIDATE_DOCTOR_ID,
              doctorName: 'BS Thay Thế Tốt',
              academicTitle: 'ThS.BS',
              specialty: 'Y học gia đình',
              experienceYears: 9,
              clinicalTier: 'SENIOR',
              ratingAvg: 4.9,
              totalReviews: 10,
              activePanelCount: 2,
              maxPanelCapacity: 10,
              user: { avatarUrl: null },
            },
            {
              id: 'doc-full',
              doctorName: 'BS Đầy Quota',
              specialty: 'Y học gia đình',
              experienceYears: 6,
              clinicalTier: 'STANDARD',
              ratingAvg: 4.5,
              totalReviews: 4,
              activePanelCount: 5,
              maxPanelCapacity: 5,
              user: { avatarUrl: null },
            },
          ]),
        },
        medicalContract: {
          findMany: jest.fn().mockResolvedValue([
            { doctorId: CANDIDATE_DOCTOR_ID },
            { doctorId: CANDIDATE_DOCTOR_ID },
            { doctorId: 'doc-full' },
            { doctorId: 'doc-full' },
            { doctorId: 'doc-full' },
            { doctorId: 'doc-full' },
            { doctorId: 'doc-full' },
          ]),
        },
        encounter: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: 'enc-1',
              scheduledDate: new Date('2026-12-15T00:00:00.000Z'),
              scheduledTime: new Date('1970-01-01T08:00:00.000Z'),
              slotWindow: 'MORNING',
            },
            {
              id: 'enc-2',
              scheduledDate: new Date('2026-12-20T00:00:00.000Z'),
              scheduledTime: new Date('1970-01-01T14:00:00.000Z'),
              slotWindow: 'AFTERNOON',
            },
          ]),
        },
      } as any;
      const slotLedger = {
        listOccupied: jest.fn().mockResolvedValue([
          {
            date: '2026-12-20',
            slotWindow: 'AFTERNOON',
            contractId: 'other-contract',
            status: 'BOOKED',
          },
        ]),
      } as any;

      const service = new DoctorContinuityService(prisma, slotLedger);
      const res = await service.listCandidateDoctors(
        { id: FACILITY_USER_ID, role: 'HEALTHCARE_FACILITY' } as any,
        INCIDENT_ID,
      );

      expect(res.candidates).toHaveLength(1);
      expect(res.candidates[0]).toMatchObject({
        id: CANDIDATE_DOCTOR_ID,
        isTierEquivalentOrHigher: true,
        conflictCount: 1,
        conflictDates: ['2026-12-20'],
        totalFutureEncounters: 2,
      });
    });

    it('listIncidents áp dụng đúng bộ lọc phạm vi cho 4 vai trò (FAMILY_REP, DOCTOR, HEALTHCARE_FACILITY, ADMIN) và overdueOnly', async () => {
      const count = jest.fn().mockResolvedValue(0);
      const findMany = jest.fn().mockResolvedValue([]);
      const prisma = {
        doctorContinuityIncident: { count, findMany },
      } as any;
      const service = new DoctorContinuityService(prisma, {} as any);

      await service.listIncidents(
        { id: FAMILY_USER_ID, role: 'FAMILY_REP' } as any,
        {},
      );
      expect(findMany).toHaveBeenLastCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            contract: { familyUnit: { representativeUserId: FAMILY_USER_ID } },
          }),
        }),
      );

      await service.listIncidents(
        { id: DOCTOR_USER_ID, role: 'DOCTOR' } as any,
        {},
      );
      expect(findMany).toHaveBeenLastCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            OR: [
              { originalDoctor: { userId: DOCTOR_USER_ID } },
              { proposedDoctor: { userId: DOCTOR_USER_ID } },
              { replacementDoctor: { userId: DOCTOR_USER_ID } },
            ],
          }),
        }),
      );

      await service.listIncidents(
        { id: FACILITY_USER_ID, role: 'HEALTHCARE_FACILITY' } as any,
        {},
      );
      expect(findMany).toHaveBeenLastCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            facility: { userId: FACILITY_USER_ID },
          }),
        }),
      );

      await service.listIncidents(
        { id: ADMIN_USER_ID, role: 'ADMIN' } as any,
        { overdueOnly: true },
      );
      expect(findMany).toHaveBeenLastCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            slaDeadlineAt: expect.objectContaining({ lt: expect.any(Date) }),
            status: expect.objectContaining({ in: expect.any(Array) }),
          }),
        }),
      );

      await service.listIncidents(
        { id: ADMIN_USER_ID, role: 'ADMIN' } as any,
        { status: 'OPEN', overdueOnly: true },
      );
      expect(findMany).toHaveBeenLastCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            slaDeadlineAt: expect.objectContaining({ lt: expect.any(Date) }),
            status: 'OPEN',
          }),
        }),
      );
    });

    it('proposeReplacementDoctor chặn ADMIN theo đúng phạm vi CSYT chủ quản (Điều 5.2.a & design.md)', async () => {
      const service = new DoctorContinuityService({} as any, {} as any);
      await expect(
        service.proposeReplacementDoctor(
          { id: ADMIN_USER_ID, role: 'ADMIN' } as any,
          INCIDENT_ID,
          { doctorId: CANDIDATE_DOCTOR_ID },
        ),
      ).rejects.toThrow(ForbiddenException);
    });

    it('listIncidents trả rỗng khi overdueOnly=true kết hợp status đã đóng (RESOLVED_REPLACED)', async () => {
      const findMany = jest.fn();
      const count = jest.fn();
      const service = new DoctorContinuityService(
        { doctorContinuityIncident: { findMany, count } } as any,
        {} as any,
      );

      const res = await service.listIncidents(
        { id: ADMIN_USER_ID, role: 'ADMIN' } as any,
        { status: 'RESOLVED_REPLACED', overdueOnly: true },
      );

      expect(res.items).toEqual([]);
      expect(res.total).toBe(0);
      expect(findMany).not.toHaveBeenCalled();
    });

    it('decideDoctorHandover chặn 409 khi hợp đồng không còn ở trạng thái ACTIVE', async () => {
      const tx = {
        $queryRaw: jest.fn().mockResolvedValue([{ id: INCIDENT_ID }]),
        doctorContinuityIncident: {
          findUnique: jest.fn().mockResolvedValue({
            id: INCIDENT_ID,
            contractId: CONTRACT_ID,
            facilityId: FACILITY_ID,
            originalDoctorId: DOCTOR_ID,
            status: 'PENDING_DOCTOR_ACCEPT',
            proposedDoctor: {
              id: CANDIDATE_DOCTOR_ID,
              userId: CANDIDATE_USER_ID,
              doctorName: 'BS Thay Thế',
              specialty: 'Y học gia đình',
              clinicalTier: 'STANDARD',
            },
            facility: {
              id: FACILITY_ID,
              userId: FACILITY_USER_ID,
              facilityName: 'CSYT',
            },
            contract: {
              id: CONTRACT_ID,
              contractNumber: 'MC-01',
              contractStatus: 'TERMINATED',
              familyUnit: { representativeUserId: FAMILY_USER_ID },
            },
          }),
        },
      };
      const prisma = { $transaction: jest.fn((cb: any) => cb(tx)) };
      const service = new DoctorContinuityService(prisma as any, {} as any);

      await expect(
        service.decideDoctorHandover(
          { id: CANDIDATE_USER_ID, role: 'DOCTOR' } as any,
          INCIDENT_ID,
          { decision: 'ACCEPT' },
        ),
      ).rejects.toThrow(ConflictException);
      expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    });

    it('updateDoctorAvailability chặn 409 khi mở lại acceptingNewContracts=true lúc vẫn còn sự cố mở', async () => {
      const tx = {
        doctor: {
          findUnique: jest.fn().mockResolvedValue({
            id: DOCTOR_ID,
            onboardingStatus: 'ACTIVE',
            facility: { id: FACILITY_ID, userId: FACILITY_USER_ID },
          }),
          update: jest.fn(),
        },
        doctorContinuityIncident: {
          count: jest.fn().mockResolvedValue(2),
        },
      };
      const prisma = { $transaction: jest.fn((cb: any) => cb(tx)) };
      const service = new DoctorContinuityService(prisma as any, {} as any);

      await expect(
        service.updateDoctorAvailability(
          { id: FACILITY_USER_ID, role: 'HEALTHCARE_FACILITY' } as any,
          DOCTOR_ID,
          { acceptingNewContracts: true },
        ),
      ).rejects.toThrow(ConflictException);
      expect(tx.doctor.update).not.toHaveBeenCalled();
    });

    it('decideFamilyReplacement (APPROVE) không ghi BOOKED vào slotLedger cho CADENCE_DRAFT và hủy PENDING reschedule cũ', async () => {
      const validHash = 'a'.repeat(64);
      const tx = {
        $queryRaw: jest.fn().mockResolvedValue([]),
        doctorContinuityIncident: {
          findUnique: jest.fn().mockResolvedValue({
            id: INCIDENT_ID,
            incidentCode: 'INC-20261205-TEST1',
            contractId: CONTRACT_ID,
            facilityId: FACILITY_ID,
            originalDoctorId: DOCTOR_ID,
            proposedDoctorId: CANDIDATE_DOCTOR_ID,
            status: 'PENDING_FAMILY_CONSENT',
            familyTermsHash: validHash,
            reasonCategory: 'ILLNESS',
            reasonDetail: 'Nghỉ điều trị',
            proposalHistory: [],
            contract: {
              id: CONTRACT_ID,
              contractNumber: 'MC-01',
              contractStatus: 'ACTIVE',
              familyUnit: { id: 'fam-1', representativeUserId: FAMILY_USER_ID },
            },
            facility: {
              id: FACILITY_ID,
              userId: FACILITY_USER_ID,
              facilityName: 'CSYT',
            },
            originalDoctor: {
              id: DOCTOR_ID,
              userId: DOCTOR_USER_ID,
              doctorName: 'BS Cũ',
              specialty: 'Nội',
            },
            proposedDoctor: {
              id: CANDIDATE_DOCTOR_ID,
              userId: CANDIDATE_USER_ID,
              doctorName: 'BS Mới',
              specialty: 'Nội',
            },
          }),
          update: jest.fn().mockResolvedValue({
            id: INCIDENT_ID,
            status: 'RESOLVED_REPLACED',
          }),
        },
        doctor: {
          findUnique: jest.fn().mockResolvedValue({
            id: CANDIDATE_DOCTOR_ID,
            userId: CANDIDATE_USER_ID,
            facilityId: FACILITY_ID,
            doctorName: 'BS Mới',
            specialty: 'Nội',
            clinicalTier: 'STANDARD',
            onboardingStatus: 'ACTIVE',
            acceptingNewContracts: true,
            activePanelCount: 1,
            maxPanelCapacity: 5,
            user: { status: 'ACTIVE' },
          }),
          update: jest.fn().mockResolvedValue({}),
        },
        medicalContract: {
          count: jest.fn().mockResolvedValue(1),
          update: jest.fn().mockResolvedValue({}),
        },
        contractAddendum: {
          create: jest.fn().mockResolvedValue({
            id: 'add-1',
            addendumNumber: 'PL-BS-TEST',
          }),
        },
        encounter: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: 'enc-confirmed-1',
              encounterType: 'HOME_VISIT',
              encounterStatus: 'CONFIRMED',
              cancelReason: null,
              scheduledDate: new Date('2099-06-10T00:00:00.000Z'),
              scheduledTime: new Date('1970-01-01T08:00:00.000Z'),
              slotWindow: 'MORNING',
            },
            {
              id: 'enc-draft-1',
              encounterType: 'HOME_VISIT',
              encounterStatus: 'REQUESTED',
              cancelReason: '[SCHEDULE_META:{"stage":"CADENCE_DRAFT"}]',
              scheduledDate: new Date('2099-07-10T00:00:00.000Z'),
              scheduledTime: new Date('1970-01-01T08:00:00.000Z'),
              slotWindow: 'MORNING',
            },
          ]),
          updateMany: jest.fn().mockResolvedValue({ count: 2 }),
        },
        encounterRescheduleRequest: {
          updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        },
        user: { findMany: jest.fn().mockResolvedValue([]) },
        notification: { createMany: jest.fn().mockResolvedValue({ count: 4 }) },
        auditLog: { create: jest.fn().mockResolvedValue({}) },
      };
      const slotLedger = {
        transferContractFutureBookings: jest.fn().mockResolvedValue({
          transferredEncounterIds: ['enc-confirmed-1'],
          conflictEncounterIds: [],
        }),
      };
      const prisma = { $transaction: jest.fn((cb: any) => cb(tx)) };
      const service = new DoctorContinuityService(
        prisma as any,
        slotLedger as any,
      );

      await service.decideFamilyReplacement(
        { id: FAMILY_USER_ID, role: 'FAMILY_REP' } as any,
        INCIDENT_ID,
        { decision: 'APPROVE', termsHash: validHash.toUpperCase() },
      );

      expect(tx.encounterRescheduleRequest.updateMany).toHaveBeenCalledWith({
        where: {
          encounterId: { in: ['enc-confirmed-1', 'enc-draft-1'] },
          status: 'PENDING',
        },
        data: expect.objectContaining({
          status: 'CANCELLED',
          resolvedAt: expect.any(Date),
        }),
      });
      expect(slotLedger.transferContractFutureBookings).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({
          encounters: [
            expect.objectContaining({ encounterId: 'enc-confirmed-1' }),
          ],
        }),
      );
    });

    it('reportIncident bắt lỗi Prisma P2002 trùng sự cố mở -> 409 Conflict và retry khi trùng incidentCode', async () => {
      const tx = {
        ...buildMockTx(),
        $executeRawUnsafe: jest.fn().mockResolvedValue(0),
      };
      tx.doctor.findUnique.mockResolvedValue({
        id: DOCTOR_ID,
        userId: DOCTOR_USER_ID,
        doctorName: 'BS A',
        onboardingStatus: 'ACTIVE',
        facility: {
          id: FACILITY_ID,
          userId: FACILITY_USER_ID,
          facilityName: 'PK A',
        },
      });
      tx.doctor.update.mockResolvedValue({});
      tx.medicalContract.findMany.mockResolvedValue([
        {
          id: CONTRACT_ID,
          contractNumber: 'HD-2026-001',
          facilityId: FACILITY_ID,
          familyUnit: {
            id: 'fam-1',
            representativeUserId: FAMILY_USER_ID,
            representativeUser: { fullName: 'Anh Nam' },
          },
          facility: {
            id: FACILITY_ID,
            userId: FACILITY_USER_ID,
            facilityName: 'PK A',
          },
        },
      ]);
      tx.encounter.findMany.mockResolvedValue([]);
      tx.doctorContinuityIncident.findMany.mockResolvedValue([]);
      const p2002Contract = Object.assign(
        new Error('Unique constraint failed on idx_unique_open_incident_per_contract'),
        { code: 'P2002', meta: { target: ['contract_id'] } },
      );
      tx.doctorContinuityIncident.create.mockRejectedValueOnce(p2002Contract);

      const prisma = { $transaction: jest.fn((fn: any) => fn(tx)) } as any;
      const service = new DoctorContinuityService(prisma, {} as any);

      await expect(
        service.reportIncident(
          { id: DOCTOR_USER_ID, role: 'DOCTOR' } as any,
          {
            reasonCategory: 'ILLNESS',
            reasonDetail: 'Bác sĩ bị ốm đột xuất không thể tiếp tục khám',
          },
        ),
      ).rejects.toThrow(ConflictException);

      // Case 2: P2002 trên incident_code -> tự retry thành công
      const p2002Code = Object.assign(
        new Error('Unique constraint failed on incident_code'),
        { code: 'P2002', meta: { target: ['incident_code'] } },
      );
      tx.doctorContinuityIncident.create
        .mockRejectedValueOnce(p2002Code)
        .mockResolvedValueOnce({
          id: INCIDENT_ID,
          incidentCode: 'INC-RETRY-1',
          contractId: CONTRACT_ID,
          status: 'OPEN',
        });

      const retried = await service.reportIncident(
        { id: DOCTOR_USER_ID, role: 'DOCTOR' } as any,
        {
          reasonCategory: 'ILLNESS',
          reasonDetail: 'Bác sĩ bị ốm đột xuất không thể tiếp tục khám',
        },
      );
      expect(retried.createdCount).toBe(1);
    });

    it('reportIncident từ chối 400 nếu contractIds rỗng hoặc chứa hợp đồng không hợp lệ', async () => {
      const tx = buildMockTx();
      tx.doctor.findUnique.mockResolvedValue({
        id: DOCTOR_ID,
        userId: DOCTOR_USER_ID,
        doctorName: 'BS A',
        onboardingStatus: 'ACTIVE',
        facility: {
          id: FACILITY_ID,
          userId: FACILITY_USER_ID,
          facilityName: 'PK A',
        },
      });
      tx.medicalContract.findMany.mockResolvedValue([]);
      const prisma = { $transaction: jest.fn((fn: any) => fn(tx)) } as any;
      const service = new DoctorContinuityService(prisma, {} as any);

      await expect(
        service.reportIncident(
          { id: DOCTOR_USER_ID, role: 'DOCTOR' } as any,
          {
            reasonCategory: 'ILLNESS',
            reasonDetail: 'Bác sĩ gặp sự cố bất khả kháng cần bàn giao',
            contractIds: [],
          },
        ),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.reportIncident(
          { id: DOCTOR_USER_ID, role: 'DOCTOR' } as any,
          {
            reasonCategory: 'ILLNESS',
            reasonDetail: 'Bác sĩ gặp sự cố bất khả kháng cần bàn giao',
            contractIds: [CONTRACT_ID],
          },
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('listCandidateDoctors & proposeReplacementDoctor chặn khi CSYT không có B2bStaffingContract ACTIVE hoặc ứng viên bị SUSPENDED', async () => {
      const prismaNoStaffing: any = {
        doctorContinuityIncident: {
          findUnique: jest.fn().mockResolvedValue({
            id: INCIDENT_ID,
            contractId: CONTRACT_ID,
            facilityId: FACILITY_ID,
            originalDoctorId: DOCTOR_ID,
            facility: { id: FACILITY_ID, userId: FACILITY_USER_ID },
            originalDoctor: {
              id: DOCTOR_ID,
              clinicalTier: 'STANDARD',
              specialty: 'Nội',
            },
          }),
        },
        b2bStaffingContract: {
          findFirst: jest.fn().mockResolvedValue(null),
        },
        doctor: { findMany: jest.fn() },
      };
      const serviceNoStaffing = new DoctorContinuityService(
        prismaNoStaffing,
        {} as any,
      );
      const listRes = await serviceNoStaffing.listCandidateDoctors(
        { id: FACILITY_USER_ID, role: 'HEALTHCARE_FACILITY' } as any,
        INCIDENT_ID,
      );
      expect(listRes.candidates).toEqual([]);
      expect(prismaNoStaffing.doctor.findMany).not.toHaveBeenCalled();

      // proposeReplacementDoctor khi không có B2B staffing active -> ConflictException
      const txNoStaffing = {
        ...buildMockTx(),
        b2bStaffingContract: {
          findFirst: jest.fn().mockResolvedValue(null),
        },
      };
      txNoStaffing.doctorContinuityIncident.findUnique.mockResolvedValue({
        id: INCIDENT_ID,
        contractId: CONTRACT_ID,
        facilityId: FACILITY_ID,
        originalDoctorId: DOCTOR_ID,
        status: 'OPEN',
        proposalHistory: [],
        facility: { id: FACILITY_ID, userId: FACILITY_USER_ID, facilityName: 'PK A' },
        contract: { id: CONTRACT_ID, contractNumber: 'HD-001', contractStatus: 'ACTIVE' },
      });
      const svcTx = new DoctorContinuityService(
        { $transaction: (fn: any) => fn(txNoStaffing) } as any,
        {} as any,
      );
      await expect(
        svcTx.proposeReplacementDoctor(
          { id: FACILITY_USER_ID, role: 'HEALTHCARE_FACILITY' } as any,
          INCIDENT_ID,
          { doctorId: CANDIDATE_DOCTOR_ID },
        ),
      ).rejects.toThrow(ConflictException);

      // Ứng viên có user.status = SUSPENDED -> BadRequestException
      txNoStaffing.b2bStaffingContract.findFirst.mockResolvedValue({ id: 'b2b-1' });
      txNoStaffing.doctor.findUnique.mockResolvedValue({
        id: CANDIDATE_DOCTOR_ID,
        userId: CANDIDATE_USER_ID,
        facilityId: FACILITY_ID,
        doctorName: 'BS Bị Khóa',
        onboardingStatus: 'ACTIVE',
        acceptingNewContracts: true,
        maxPanelCapacity: 10,
        user: { status: 'SUSPENDED' },
      });
      await expect(
        svcTx.proposeReplacementDoctor(
          { id: FACILITY_USER_ID, role: 'HEALTHCARE_FACILITY' } as any,
          INCIDENT_ID,
          { doctorId: CANDIDATE_DOCTOR_ID },
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('decideFamilyReplacement (APPROVE) dùng bảng doctorSlotBooking loại bỏ lịch REQUESTED chưa đặt slot kể cả text cũ Khung dự thảo / MANUAL_SLOT_REQUIRED, và REJECT lưu reason đã trim', async () => {
      const validHash = 'a'.repeat(64);
      const txReject = buildMockTx();
      txReject.doctorContinuityIncident.findUnique.mockResolvedValue({
        id: INCIDENT_ID,
        contractId: CONTRACT_ID,
        facilityId: FACILITY_ID,
        originalDoctorId: DOCTOR_ID,
        proposedDoctorId: CANDIDATE_DOCTOR_ID,
        status: 'PENDING_FAMILY_CONSENT',
        proposalHistory: [],
        contract: {
          id: CONTRACT_ID,
          contractNumber: 'MC-01',
          contractStatus: 'ACTIVE',
          familyUnit: { id: 'fam-1', representativeUserId: FAMILY_USER_ID },
        },
        facility: { id: FACILITY_ID, userId: FACILITY_USER_ID, facilityName: 'CSYT' },
        originalDoctor: { id: DOCTOR_ID, userId: DOCTOR_USER_ID, doctorName: 'BS Cũ' },
        proposedDoctor: { id: CANDIDATE_DOCTOR_ID, userId: CANDIDATE_USER_ID, doctorName: 'BS Mới' },
      });
      txReject.doctorContinuityIncident.update.mockResolvedValue({
        id: INCIDENT_ID,
        status: 'OPEN',
        familyDecisionNote: 'Muốn đổi bác sĩ khác',
      });
      const svcReject = new DoctorContinuityService(
        { $transaction: (cb: any) => cb(txReject) } as any,
        {} as any,
      );
      await svcReject.decideFamilyReplacement(
        { id: FAMILY_USER_ID, role: 'FAMILY_REP' } as any,
        INCIDENT_ID,
        { decision: 'REJECT', reason: '   Muốn đổi bác sĩ khác   ' },
      );
      expect(txReject.doctorContinuityIncident.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            familyDecisionNote: 'Muốn đổi bác sĩ khác',
          }),
        }),
      );

      // APPROVE với doctorSlotBooking: chỉ chuyển encounter CONFIRMED hoặc có dòng booking
      const txApprove = {
        ...buildMockTx(),
        b2bStaffingContract: { findFirst: jest.fn().mockResolvedValue({ id: 'b2b-1' }) },
        doctorSlotBooking: {
          findMany: jest.fn().mockResolvedValue([{ encounterId: 'enc-req-booked' }]),
        },
        encounterRescheduleRequest: {
          updateMany: jest.fn().mockResolvedValue({ count: 0 }),
        },
      };
      txApprove.doctorContinuityIncident.findUnique.mockResolvedValue({
        id: INCIDENT_ID,
        incidentCode: 'INC-2',
        contractId: CONTRACT_ID,
        facilityId: FACILITY_ID,
        originalDoctorId: DOCTOR_ID,
        proposedDoctorId: CANDIDATE_DOCTOR_ID,
        status: 'PENDING_FAMILY_CONSENT',
        familyTermsHash: validHash,
        reasonCategory: 'ILLNESS',
        reasonDetail: 'Nghỉ điều trị',
        proposalHistory: [],
        contract: {
          id: CONTRACT_ID,
          contractNumber: 'MC-01',
          contractStatus: 'ACTIVE',
          familyUnit: { id: 'fam-1', representativeUserId: FAMILY_USER_ID },
        },
        facility: { id: FACILITY_ID, userId: FACILITY_USER_ID, facilityName: 'CSYT' },
        originalDoctor: { id: DOCTOR_ID, userId: DOCTOR_USER_ID, doctorName: 'BS Cũ', specialty: 'Nội' },
        proposedDoctor: { id: CANDIDATE_DOCTOR_ID, userId: CANDIDATE_USER_ID, doctorName: 'BS Mới', specialty: 'Nội' },
      });
      txApprove.doctorContinuityIncident.update.mockResolvedValue({
        id: INCIDENT_ID,
        status: 'RESOLVED_REPLACED',
      });
      txApprove.doctor.findUnique.mockResolvedValue({
        id: CANDIDATE_DOCTOR_ID,
        userId: CANDIDATE_USER_ID,
        facilityId: FACILITY_ID,
        doctorName: 'BS Mới',
        specialty: 'Nội',
        clinicalTier: 'STANDARD',
        onboardingStatus: 'ACTIVE',
        acceptingNewContracts: true,
        activePanelCount: 1,
        maxPanelCapacity: 5,
        user: { status: 'ACTIVE' },
      });
      txApprove.medicalContract.count.mockResolvedValue(1);
      txApprove.contractAddendum.create.mockResolvedValue({
        id: 'add-2',
        addendumNumber: 'PL-BS-2',
      });
      txApprove.encounter.findMany.mockResolvedValue([
        {
          id: 'enc-req-booked',
          encounterType: 'HOME_VISIT',
          encounterStatus: 'REQUESTED',
          cancelReason: null,
          scheduledDate: new Date('2099-06-10T00:00:00.000Z'),
          scheduledTime: new Date('1970-01-01T08:00:00.000Z'),
          slotWindow: 'MORNING',
        },
        {
          id: 'enc-legacy-draft',
          encounterType: 'HOME_VISIT',
          encounterStatus: 'REQUESTED',
          cancelReason: 'Khung dự thảo định kỳ tháng 7',
          scheduledDate: new Date('2099-07-10T00:00:00.000Z'),
          scheduledTime: new Date('1970-01-01T08:00:00.000Z'),
          slotWindow: 'MORNING',
        },
      ]);
      const slotLedger = {
        transferContractFutureBookings: jest.fn().mockResolvedValue({
          transferredEncounterIds: ['enc-req-booked'],
          conflictEncounterIds: [],
        }),
      };
      const svcApprove = new DoctorContinuityService(
        { $transaction: (cb: any) => cb(txApprove) } as any,
        slotLedger as any,
      );
      await svcApprove.decideFamilyReplacement(
        { id: FAMILY_USER_ID, role: 'FAMILY_REP' } as any,
        INCIDENT_ID,
        { decision: 'APPROVE', termsHash: validHash },
      );
      expect(txApprove.doctorSlotBooking.findMany).toHaveBeenCalled();
      expect(slotLedger.transferContractFutureBookings).toHaveBeenCalledWith(
        txApprove,
        expect.objectContaining({
          encounters: [
            expect.objectContaining({ encounterId: 'enc-req-booked' }),
          ],
        }),
      );
    });

    it('decideFamilyReplacement (APPROVE) đồng bộ bác sĩ mới và chuyển/gắn cờ xung đột lịch hẹn sang hợp đồng gia hạn PENDING_ACTIVATION con', async () => {
      const validHash = 'a'.repeat(64);
      const txSync = buildMockTx();
      txSync.doctorContinuityIncident.findUnique.mockResolvedValue({
        id: INCIDENT_ID,
        contractId: CONTRACT_ID,
        facilityId: FACILITY_ID,
        originalDoctorId: DOCTOR_ID,
        proposedDoctorId: CANDIDATE_DOCTOR_ID,
        status: 'PENDING_FAMILY_CONSENT',
        familyTermsHash: validHash,
        proposalHistory: [],
        contract: {
          id: CONTRACT_ID,
          contractNumber: 'HD-001',
          contractStatus: 'ACTIVE',
          familyId: 'fam-1',
          familyUnit: { representativeUserId: FAMILY_USER_ID },
        },
        facility: { id: FACILITY_ID, userId: FACILITY_USER_ID, facilityName: 'CSYT' },
        originalDoctor: { id: DOCTOR_ID, userId: DOCTOR_USER_ID, doctorName: 'BS Cũ', specialty: 'Nội' },
        proposedDoctor: { id: CANDIDATE_DOCTOR_ID, userId: CANDIDATE_USER_ID, doctorName: 'BS Mới', specialty: 'Nội' },
      });
      txSync.doctorContinuityIncident.update.mockResolvedValue({
        id: INCIDENT_ID,
        status: 'RESOLVED_REPLACED',
      });
      txSync.doctor.findUnique.mockResolvedValue({
        id: CANDIDATE_DOCTOR_ID,
        userId: CANDIDATE_USER_ID,
        facilityId: FACILITY_ID,
        doctorName: 'BS Mới',
        specialty: 'Nội',
        clinicalTier: 'STANDARD',
        onboardingStatus: 'ACTIVE',
        acceptingNewContracts: true,
        activePanelCount: 1,
        maxPanelCapacity: 5,
        user: { status: 'ACTIVE' },
      });
      txSync.medicalContract.count.mockResolvedValue(1);
      txSync.medicalContract.findMany = jest.fn().mockResolvedValueOnce([
        { id: 'child-ren-1', doctorId: DOCTOR_ID },
      ]);
      txSync.contractAddendum.create.mockResolvedValue({
        id: 'add-sync',
        addendumNumber: 'PL-BS-SYNC',
      });
      txSync.encounter.findMany
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([
          {
            id: 'child-enc-1',
            encounterType: 'HOME_VISIT',
            encounterStatus: 'CONFIRMED',
            cancelReason: null,
            scheduledDate: new Date('2099-08-15T00:00:00.000Z'),
            scheduledTime: new Date('1970-01-01T08:00:00.000Z'),
            slotWindow: 'MORNING',
          },
        ]);

      const slotLedger = {
        transferContractFutureBookings: jest
          .fn()
          .mockResolvedValueOnce({
            transferredEncounterIds: [],
            conflictEncounterIds: [],
          })
          .mockResolvedValueOnce({
            transferredEncounterIds: [],
            conflictEncounterIds: ['child-enc-1'],
          }),
      };

      const svc = new DoctorContinuityService(
        { $transaction: (cb: any) => cb(txSync) } as any,
        slotLedger as any,
      );

      await svc.decideFamilyReplacement(
        { id: FAMILY_USER_ID, role: 'FAMILY_REP' } as any,
        INCIDENT_ID,
        { decision: 'APPROVE', termsHash: validHash },
      );

      expect(txSync.medicalContract.update).toHaveBeenCalledWith({
        where: { id: 'child-ren-1' },
        data: { doctorId: CANDIDATE_DOCTOR_ID },
      });
      expect(txSync.encounter.updateMany).toHaveBeenCalledWith({
        where: { id: { in: ['child-enc-1'] } },
        data: {
          doctorId: CANDIDATE_DOCTOR_ID,
          needsReschedule: false,
          rescheduleNotice: null,
        },
      });
      expect(slotLedger.transferContractFutureBookings).toHaveBeenNthCalledWith(
        2,
        txSync,
        expect.objectContaining({
          contractId: 'child-ren-1',
          fromDoctorId: DOCTOR_ID,
          toDoctorId: CANDIDATE_DOCTOR_ID,
        }),
      );
      expect(txSync.encounter.updateMany).toHaveBeenCalledWith({
        where: { id: { in: ['child-enc-1'] } },
        data: expect.objectContaining({
          needsReschedule: true,
        }),
      });
    });
  });

  describe('Luồng thay thế bác sĩ v2 (Tasks 2, 3, 5)', () => {
    it('reportIncident tạo AWAITING_FAMILY_CHOICE với hạn chọn 24h và chặn CSYT đề xuất sớm', async () => {
      const tx = buildMockTx();
      tx.doctor.findUnique.mockResolvedValue({
        id: DOCTOR_ID,
        userId: DOCTOR_USER_ID,
        doctorName: 'BS A',
        facility: {
          id: FACILITY_ID,
          userId: FACILITY_USER_ID,
          facilityName: 'PK A',
        },
      });
      tx.doctor.update.mockResolvedValue({});
      tx.medicalContract.findMany.mockResolvedValue([
        {
          id: CONTRACT_ID,
          contractNumber: 'HD-V2-01',
          facilityId: FACILITY_ID,
          familyUnit: {
            id: 'fam-1',
            representativeUserId: FAMILY_USER_ID,
            representativeUser: { fullName: 'Anh A' },
          },
          facility: {
            id: FACILITY_ID,
            userId: FACILITY_USER_ID,
            facilityName: 'PK A',
          },
        },
      ]);
      tx.encounter.findMany.mockResolvedValue([]);
      tx.doctorContinuityIncident.findMany.mockResolvedValue([]);
      tx.doctorContinuityIncident.create.mockImplementation(
        async ({ data }: any) => ({ id: INCIDENT_ID, ...data }),
      );
      tx.doctorContinuityIncident.findUnique.mockResolvedValue({
        id: INCIDENT_ID,
        contractId: CONTRACT_ID,
        facilityId: FACILITY_ID,
        originalDoctorId: DOCTOR_ID,
        status: 'AWAITING_FAMILY_CHOICE',
        facility: {
          id: FACILITY_ID,
          userId: FACILITY_USER_ID,
          facilityName: 'PK A',
        },
        contract: {
          id: CONTRACT_ID,
          contractNumber: 'HD-V2-01',
          contractStatus: 'ACTIVE',
        },
      });

      const prisma = { $transaction: (fn: any) => fn(tx) };
      const svc = new DoctorContinuityService(prisma as any, {} as any);

      const reported = await svc.reportIncident(
        { id: DOCTOR_USER_ID, role: 'DOCTOR' } as any,
        {
          reasonCategory: 'ILLNESS',
          reasonDetail: 'Bác sĩ bị ốm đột xuất cần nghỉ dài ngày',
        },
      );
      expect(reported.createdIncidents[0].status).toBe(
        'AWAITING_FAMILY_CHOICE',
      );
      const deadlineMs =
        reported.createdIncidents[0].familyChoiceDeadlineAt.getTime();
      const diffHours = (deadlineMs - Date.now()) / 3_600_000;
      expect(diffHours).toBeGreaterThan(23.5);
      expect(diffHours).toBeLessThan(24.5);

      await expect(
        svc.proposeReplacementDoctor(
          { id: FACILITY_USER_ID, role: 'HEALTHCARE_FACILITY' } as any,
          INCIDENT_ID,
          { doctorId: CANDIDATE_DOCTOR_ID },
        ),
      ).rejects.toThrow(ConflictException);
    });

    it('submitFamilyIncidentChoice WAIT_FACILITY -> OPEN và đặt lại SLA 48h cho CSYT', async () => {
      const tx = buildTerminationTx({
        status: 'AWAITING_FAMILY_CHOICE',
        familyChoiceDeadlineAt: new Date(Date.now() + 3_600_000 * 20),
      });
      const prisma = { $transaction: (fn: any) => fn(tx) };
      const svc = new DoctorContinuityService(prisma as any, {} as any);

      const res = await (svc as any).submitFamilyIncidentChoice(
        { id: FAMILY_USER_ID, role: 'FAMILY_REP' } as any,
        INCIDENT_ID,
        { choice: 'WAIT_FACILITY' },
      );

      expect(res.status).toBe('OPEN');
      expect(tx.doctorContinuityIncident.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: 'OPEN',
            familyChoice: 'WAIT_FACILITY',
            slaDeadlineAt: expect.any(Date),
          }),
        }),
      );
      const slaArg: Date =
        tx.doctorContinuityIncident.update.mock.calls[0][0].data.slaDeadlineAt;
      const slaHours = (slaArg.getTime() - Date.now()) / 3_600_000;
      expect(slaHours).toBeGreaterThan(47.5);
      expect(slaHours).toBeLessThan(48.5);
    });

    it('gia đình hủy HĐ được ở OPEN và PENDING_DOCTOR_ACCEPT (tự rút đề xuất và báo BS được đề xuất)', async () => {
      const txPending = buildTerminationTx({
        status: 'PENDING_DOCTOR_ACCEPT',
        proposedDoctorId: CANDIDATE_DOCTOR_ID,
      });
      const prisma = { $transaction: (fn: any) => fn(txPending) };
      const svc = new DoctorContinuityService(prisma as any, {} as any);

      const res = await (svc as any).submitFamilyIncidentChoice(
        { id: FAMILY_USER_ID, role: 'FAMILY_REP' } as any,
        INCIDENT_ID,
        {
          choice: 'TERMINATE',
          reason: 'Gia đình không muốn chờ bác sĩ thay thế nữa',
        },
      );

      expect(res.status).toBe('CANCELLED');
      expect(res.contract.contractStatus).toBe('TERMINATED');
      expect(txPending.doctorContinuityIncident.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            proposedDoctorId: null,
          }),
        }),
      );
      const sentNotifs = txPending.notification.createMany.mock.calls[0][0].data;
      expect(sentNotifs.map((n: any) => n.userId)).toEqual(
        expect.arrayContaining([
          FACILITY_USER_ID,
          ADMIN_USER_ID,
          DOCTOR_USER_ID,
          CANDIDATE_USER_ID,
        ]),
      );
    });

    it('bác sĩ đề xuất ACCEPT gửi thông báo cho 3 bên (Gia đình, CSYT, Admin), không gửi BS cũ', async () => {
      const tx = buildTerminationTx({
        status: 'PENDING_DOCTOR_ACCEPT',
        proposedDoctorId: CANDIDATE_DOCTOR_ID,
        proposedDoctor: {
          id: CANDIDATE_DOCTOR_ID,
          userId: CANDIDATE_USER_ID,
          doctorName: 'BS B',
          specialty: 'Nội khoa',
          clinicalTier: 'STANDARD',
        },
      });
      tx.doctor.findUnique.mockResolvedValue({
        id: CANDIDATE_DOCTOR_ID,
        userId: CANDIDATE_USER_ID,
        facilityId: FACILITY_ID,
        doctorName: 'BS B',
        specialty: 'Nội khoa',
        clinicalTier: 'STANDARD',
        onboardingStatus: 'ACTIVE',
        acceptingNewContracts: true,
        activePanelCount: 0,
        maxPanelCapacity: 10,
        user: { status: 'ACTIVE' },
      });
      tx.medicalContract.count.mockResolvedValue(0);
      const prisma: any = {
        $transaction: (fn: any) => fn(tx),
      };
      const svc = new DoctorContinuityService(prisma, {} as any);
      jest
        .spyOn(svc as any, 'hasActiveStaffingContract')
        .mockResolvedValue(true);

      await svc.decideDoctorHandover(
        { id: CANDIDATE_USER_ID, role: 'DOCTOR' } as any,
        INCIDENT_ID,
        { decision: 'ACCEPT' },
      );

      const sent = tx.notification.createMany.mock.calls[0][0].data;
      const recipients = sent.map((n: any) => n.userId);
      expect(recipients).toEqual(
        expect.arrayContaining([
          FAMILY_USER_ID,
          FACILITY_USER_ID,
          ADMIN_USER_ID,
        ]),
      );
      expect(recipients).not.toContain(DOCTOR_USER_ID);
    });

    it('gia đình từ chối bác sĩ đề xuất lần 3 -> tăng familyRejectCount và cảnh báo Admin', async () => {
      const tx = buildTerminationTx({
        status: 'PENDING_FAMILY_CONSENT',
        proposedDoctorId: CANDIDATE_DOCTOR_ID,
        familyRejectCount: 2,
      });
      const prisma = { $transaction: (fn: any) => fn(tx) };
      const svc = new DoctorContinuityService(prisma as any, {} as any);

      await svc.decideFamilyReplacement(
        { id: FAMILY_USER_ID, role: 'FAMILY_REP' } as any,
        INCIDENT_ID,
        {
          decision: 'REJECT',
          rejectAction: 'WAIT_ANOTHER',
          reason: 'Chưa phù hợp chuyên khoa lão khoa',
        },
      );

      expect(tx.doctorContinuityIncident.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            familyRejectCount: 3,
          }),
        }),
      );
      const sent = tx.notification.createMany.mock.calls[0][0].data;
      const adminWarnings = sent.filter(
        (n: any) =>
          n.userId === ADMIN_USER_ID &&
          String(n.title).toLowerCase().includes('lần 3'),
      );
      expect(adminWarnings.length).toBeGreaterThanOrEqual(1);
    });
  });
});
