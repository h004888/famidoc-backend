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
      tx.encounter.findMany.mockResolvedValue([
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
      const prisma = { $transaction: jest.fn((fn: any) => fn(tx)) } as any;
      const service = new DoctorContinuityService(prisma, slotLedger);

      const res = await service.decideFamilyReplacement(
        { id: FAMILY_USER_ID, role: 'FAMILY_REP' } as any,
        INCIDENT_ID,
        { decision: 'APPROVE', termsHash: validHash },
        '127.0.0.1',
      );

      expect(res.status).toBe('RESOLVED_REPLACED');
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

    it('Gia đình REJECT không đổi doctorId và chuyển về OPEN hoặc ESCALATED_NO_REPLACEMENT theo requestAnotherDoctor', async () => {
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
          requestAnotherDoctor: true,
        },
      );
      expect(retryRes.status).toBe('OPEN');
      expect(tx.medicalContract.update).not.toHaveBeenCalled();

      const escalateRes = await service.decideFamilyReplacement(
        { id: FAMILY_USER_ID, role: 'FAMILY_REP' } as any,
        INCIDENT_ID,
        {
          decision: 'REJECT',
          reason: 'Không muốn tiếp tục chọn bác sĩ khác tại cơ sở này',
          requestAnotherDoctor: false,
        },
      );
      expect(escalateRes.status).toBe('ESCALATED_NO_REPLACEMENT');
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
  });
});
