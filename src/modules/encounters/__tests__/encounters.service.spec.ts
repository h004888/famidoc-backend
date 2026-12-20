import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpStatus,
} from '@nestjs/common';
import { BaseApiException } from '../../../core/exceptions/api.exception';
import {
  EncounterCategory,
  EncounterStatus,
  EncounterType,
} from '@prisma/client';
import {
  EncountersServiceImpl,
  calculateCadenceDates,
  combineDateAndTime,
  getTimeWindowMinutes,
  parseDateOnly,
  parseTimeToDate,
} from '../services/impl/encounters.service.impl';
import { serializeEncounterScheduleMeta } from '../utils/encounter-schedule-meta.util';
import { isDayOffDate } from '../utils/two-slot-schedule.util';
import * as encountersRepoInterface from '../repositories/interfaces/encounters.repository.interface';
import type {
  EncountersSession,
  IEncountersRepository,
} from '../repositories/interfaces/encounters.repository.interface';
import { PrismaEncountersSession } from '../repositories/impl/encounters.repository.impl';
import type { AuthenticatedUser } from '../../../core/auth/authenticated-request';

/** Ngày làm việc VN (YYYY-MM-DD) cách hôm nay ít nhất `days` ngày — tránh ngày quá khứ và Chủ nhật/ngày lễ. */
const vnDateInDays = (days: number): string => {
  let offset = days;
  while (true) {
    const iso = new Date(Date.now() + (7 + 24 * offset) * 60 * 60 * 1000)
      .toISOString()
      .slice(0, 10);
    if (!isDayOffDate(new Date(`${iso}T00:00:00.000Z`)).isDayOff) {
      return iso;
    }
    offset += 1;
  }
};

describe('EncountersService (Main Business Flow 2.3)', () => {
  let service: EncountersServiceImpl;
  let mockSession: Partial<jest.Mocked<EncountersSession>>;
  let mockRepository: jest.Mocked<IEncountersRepository>;

  const doctorActor: AuthenticatedUser = {
    id: 'user-doctor-1',
    role: 'DOCTOR',
    familyUnitId: null,
  };

  const familyActor: AuthenticatedUser = {
    id: 'user-family-1',
    role: 'FAMILY_REP',
    familyUnitId: 'fam-unit-1',
  };

  const facilityActor: AuthenticatedUser = {
    id: 'user-facility-1',
    role: 'HEALTHCARE_FACILITY',
    familyUnitId: null,
  };

  const sampleContract = {
    id: 'contract-1',
    contractStatus: 'ACTIVE',
    doctorId: 'doctor-1',
    remainingHomeVisits: 3,
    remainingTelehealth: 5,
    familyUnit: {
      representativeUserId: 'user-family-1',
    },
    facility: {
      userId: 'user-facility-1',
    },
    doctor: {
      id: 'doctor-1',
      userId: 'user-doctor-1',
      doctorName: 'BS Nguyen Van A',
      user: { id: 'user-doctor-1' },
    },
  };

  const sampleEncounter = {
    id: 'encounter-1',
    contractId: 'contract-1',
    patientId: 'patient-1',
    doctorId: 'doctor-1',
    encounterType: EncounterType.HOME_VISIT,
    category: EncounterCategory.PERIODIC_ROUTINE,
    scheduledDate: new Date('2026-12-01T00:00:00.000Z'),
    scheduledTime: new Date('1970-01-01T09:00:00.000Z'),
    rescheduleCount: 0,
    encounterStatus: EncounterStatus.REQUESTED,
    proposedDate: null,
    proposedTime: null,
    proposedBy: null,
    rescheduleReason: null,
    conflictAlert: false,
    conflictDetails: null,
    contract: {
      id: 'contract-1',
      familyId: 'fam-unit-1',
      facilityId: 'facility-1',
      familyUnit: {
        representativeUserId: 'user-family-1',
        representativeUser: { fullName: 'Gia dinh 1' },
      },
      facility: { user: { id: 'user-facility-1' } },
      doctor: { user: { id: 'user-doctor-1' } },
    },
    participants: [
      { patient: { id: 'patient-1', fullName: 'Nguyen Van Patient' } },
    ],
    doctor: {
      id: 'doctor-1',
      doctorName: 'BS Nguyen Van A',
      user: { id: 'user-doctor-1' },
    },
  };

  beforeEach(() => {
    mockSession = {
      findContract: jest.fn().mockResolvedValue(sampleContract as any),
      isPatientInContract: jest.fn().mockResolvedValue(true),
      findDoctorByUserId: jest
        .fn()
        .mockResolvedValue({ id: 'doctor-1', facilityId: 'facility-1' } as any),
      findDoctorById: jest
        .fn()
        .mockResolvedValue({ id: 'doctor-1', facilityId: 'facility-1' } as any),
      findFacilityByUserId: jest
        .fn()
        .mockResolvedValue({ id: 'facility-1' } as any),
      hasOperationalStaffingContract: jest.fn().mockResolvedValue(true),
      createEncounter: jest.fn().mockResolvedValue(sampleEncounter as any),
      findEncounter: jest.fn().mockResolvedValue(sampleEncounter as any),
      updateEncounter: jest
        .fn()
        .mockImplementation((id, data) =>
          Promise.resolve({ ...sampleEncounter, ...data }),
        ),
      decrementContractQuota: jest.fn().mockResolvedValue(undefined),
      holdTelehealthQuota: jest.fn().mockResolvedValue(undefined),
      releaseTelehealthQuota: jest.fn().mockResolvedValue(undefined),
      findDoctorOverlappingEncounters: jest.fn().mockResolvedValue([]),
      findPendingRescheduleRequestByEncounter: jest
        .fn()
        .mockResolvedValue(null),
      findRescheduleRequestById: jest.fn().mockResolvedValue(null),
      createRescheduleRequest: jest
        .fn()
        .mockImplementation((data) =>
          Promise.resolve({ id: 'req-1', ...data }),
        ),
      updateRescheduleRequest: jest
        .fn()
        .mockImplementation((id, data) => Promise.resolve({ id, ...data })),
      findPendingRescheduleRequests: jest.fn().mockResolvedValue([]),
      findEncounters: jest
        .fn()
        .mockResolvedValue([[sampleEncounter as any], 1]),
      createNotification: jest.fn().mockResolvedValue(undefined),
      createNotifications: jest.fn().mockResolvedValue(undefined),
      createAuditLog: jest.fn().mockResolvedValue(undefined),
    };

    mockRepository = {
      transaction: jest
        .fn()
        .mockImplementation((work) => work(mockSession as any)),
    };

    service = new EncountersServiceImpl(mockRepository);
  });

  describe('1. Date & Time Helpers', () => {
    it('parses valid date and time correctly', () => {
      const d = parseDateOnly('2026-11-20');
      expect(d.getUTCFullYear()).toBe(2026);
      expect(d.getUTCMonth()).toBe(10);
      expect(d.getUTCDate()).toBe(20);

      const t = parseTimeToDate('09:30:00');
      expect(t.getUTCHours()).toBe(9);
      expect(t.getUTCMinutes()).toBe(30);

      const combined = combineDateAndTime(d, t);
      expect(combined.getUTCFullYear()).toBe(2026);
      expect(combined.getUTCHours()).toBe(9);
      expect(getTimeWindowMinutes(t)).toBe(9 * 60 + 30);
    });

    it('throws BadRequestException for invalid date or time', () => {
      expect(() => parseDateOnly('2026/11/20')).toThrow(BadRequestException);
      expect(() => parseTimeToDate('99:99')).toThrow(BadRequestException);
    });
  });

  describe('2. Periodic Encounter Planning (TC-H01 & Unhappy Cases)', () => {
    it('TC-H01: Doctor plans periodic encounter successfully', async () => {
      const res = await service.createPeriodicEncounter(doctorActor, {
        contractId: 'contract-1',
        patientId: 'patient-1',
        encounterType: EncounterType.HOME_VISIT,
        scheduledDate: '2026-12-01',
        scheduledTime: '09:00:00',
        notes: 'Khám định kỳ tổng quát',
      });

      expect(mockSession.createEncounter).toHaveBeenCalledWith(
        expect.objectContaining({
          contractId: 'contract-1',
          encounterType: EncounterType.HOME_VISIT,
          category: EncounterCategory.PERIODIC_ROUTINE,
          encounterStatus: EncounterStatus.REQUESTED,
          visitScope: 'INDIVIDUAL',
          participants: { create: [{ patientId: 'patient-1' }] },
        }),
      );
      expect(mockSession.createNotification).toHaveBeenCalled();
      expect(res).toBeDefined();
    });

    it('TC-U05: Fails when home visit quota is exhausted', async () => {
      (mockSession.findContract as jest.Mock).mockResolvedValueOnce({
        ...sampleContract,
        remainingHomeVisits: 0,
      });

      await expect(
        service.createPeriodicEncounter(doctorActor, {
          contractId: 'contract-1',
          patientId: 'patient-1',
          encounterType: EncounterType.HOME_VISIT,
          scheduledDate: '2026-12-01',
          scheduledTime: '09:00:00',
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('TC-U06: Fails when contract is not active', async () => {
      (mockSession.findContract as jest.Mock).mockResolvedValueOnce({
        ...sampleContract,
        contractStatus: 'TERMINATED',
      });

      await expect(
        service.createPeriodicEncounter(doctorActor, {
          contractId: 'contract-1',
          patientId: 'patient-1',
          encounterType: EncounterType.HOME_VISIT,
          scheduledDate: '2026-12-01',
          scheduledTime: '09:00:00',
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('TC-U07: Fails when patient is not a covered contract member', async () => {
      (mockSession.isPatientInContract as jest.Mock).mockResolvedValueOnce(
        false,
      );

      await expect(
        service.createPeriodicEncounter(doctorActor, {
          contractId: 'contract-1',
          patientId: 'patient-unknown',
          encounterType: EncounterType.HOME_VISIT,
          scheduledDate: '2026-12-01',
          scheduledTime: '09:00:00',
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('Fails when non-doctor/non-admin attempts to plan periodic roadmap', async () => {
      await expect(
        service.createPeriodicEncounter(familyActor, {
          contractId: 'contract-1',
          patientId: 'patient-1',
          encounterType: EncounterType.HOME_VISIT,
          scheduledDate: '2026-12-01',
          scheduledTime: '09:00:00',
        }),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  describe('3. Ad-hoc Encounter Request (TC-H02)', () => {
    const tomorrowVnIso = new Date(Date.now() + (7 + 24) * 60 * 60 * 1000)
      .toISOString()
      .slice(0, 10);

    it('TC-H02: Family submits ad-hoc request successfully', async () => {
      const res = await service.createAdHocEncounter(familyActor, {
        contractId: 'contract-1',
        patientId: 'patient-1',
        encounterType: EncounterType.TELEHEALTH,
        desiredDate: tomorrowVnIso,
        desiredTime: '14:00:00',
        reason: 'Sốt cao cần tư vấn gấp',
      });

      expect(mockSession.createEncounter).toHaveBeenCalledWith(
        expect.objectContaining({
          category: EncounterCategory.AD_HOC_ON_DEMAND,
          encounterStatus: EncounterStatus.REQUESTED,
        }),
      );
      expect(res).toBeDefined();
    });

    it('Từ chối yêu cầu Tư vấn Video có giờ gọi đã qua', async () => {
      await expect(
        service.createAdHocEncounter(familyActor, {
          contractId: 'contract-1',
          patientId: 'patient-1',
          encounterType: EncounterType.TELEHEALTH,
          desiredDate: '2026-11-20',
          desiredTime: '14:00:00',
          reason: 'Sốt cao cần tư vấn gấp',
        }),
      ).rejects.toThrow('Giờ Tư vấn Video đã chọn đã qua');
    });

    it('Fails if actor is not the family representative', async () => {
      await expect(
        service.createAdHocEncounter(doctorActor, {
          contractId: 'contract-1',
          patientId: 'patient-1',
          encounterType: EncounterType.TELEHEALTH,
          desiredDate: '2026-11-20',
          desiredTime: '14:00:00',
          reason: 'Reason',
        }),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  describe('4. Finalize Schedule by Doctor', () => {
    it('Doctor finalizes proposed schedule and notifies family', async () => {
      const res = await service.finalizeEncounter(doctorActor, 'encounter-1', {
        scheduledDate: '2026-12-02',
        scheduledTime: '10:00:00',
        doctorNotes: 'Bác sĩ đã chốt giờ khám tại nhà',
      });

      expect(mockSession.updateEncounter).toHaveBeenCalled();
      expect(mockSession.createNotification).toHaveBeenCalled();
      expect(res).toBeDefined();
    });
  });

  describe('5. Confirmation & Duty Shift Conflict Checking (TC-H01 & TC-U03 & TC-U04)', () => {
    it('TC-H01: Family confirms schedule without conflict -> Confirmed and quota decremented', async () => {
      const res = await service.confirmEncounter(familyActor, 'encounter-1', {
        confirmed: true,
      });

      expect(mockSession.decrementContractQuota).toHaveBeenCalledWith(
        'contract-1',
        EncounterType.HOME_VISIT,
      );
      expect(mockSession.updateEncounter).toHaveBeenCalledWith(
        'encounter-1',
        expect.objectContaining({
          encounterStatus: EncounterStatus.CONFIRMED,
        }),
      );
      expect(mockSession.createNotifications).toHaveBeenCalled();
      expect((res as any).encounterStatus).toBe(EncounterStatus.CONFIRMED);
    });

    it('TC-U04: Overlaps with another confirmed appointment (Double booking) -> throws ConflictException', async () => {
      (
        mockSession.findDoctorOverlappingEncounters as jest.Mock
      ).mockResolvedValueOnce([
        {
          id: 'other-encounter-2',
          scheduledTime: new Date('1970-01-01T09:15:00.000Z'),
        },
      ]);

      await expect(
        service.confirmEncounter(familyActor, 'encounter-1', {
          confirmed: true,
        }),
      ).rejects.toThrow(ConflictException);
      expect(mockSession.decrementContractQuota).not.toHaveBeenCalled();
    });

    it('Fails if encounter is still in CADENCE_DRAFT (not finalized by doctor)', async () => {
      (mockSession.findEncounter as jest.Mock).mockResolvedValueOnce({
        ...sampleEncounter,
        encounterStatus: EncounterStatus.REQUESTED,
        cancelReason: serializeEncounterScheduleMeta(
          { stage: 'CADENCE_DRAFT', milestoneIndex: 1, totalMilestones: 4 },
          'Khung dự thảo',
        ),
      });

      await expect(
        service.confirmEncounter(familyActor, 'encounter-1', {
          confirmed: true,
        }),
      ).rejects.toThrow(BadRequestException);
      expect(mockSession.decrementContractQuota).not.toHaveBeenCalled();
    });

    it('Fails if encounter is already confirmed', async () => {
      (mockSession.findEncounter as jest.Mock).mockResolvedValueOnce({
        ...sampleEncounter,
        encounterStatus: EncounterStatus.CONFIRMED,
      });

      await expect(
        service.confirmEncounter(familyActor, 'encounter-1', {
          confirmed: true,
        }),
      ).rejects.toThrow(ConflictException);
    });
  });

  describe('6. Rescheduling & 4-Hour SLA Rule (TC-H03 & TC-U01 & TC-U08)', () => {
    it('TC-U01: Rejects reschedule request when remaining time < 4 hours', async () => {
      const twoHoursAhead = new Date(Date.now() + 2 * 3600_000);
      (mockSession.findEncounter as jest.Mock).mockResolvedValueOnce({
        ...sampleEncounter,
        encounterStatus: EncounterStatus.CONFIRMED,
        scheduledDate: twoHoursAhead,
        scheduledTime: twoHoursAhead,
      });

      await expect(
        service.requestReschedule(familyActor, 'encounter-1', {
          proposedDate: '2026-12-05',
          proposedTime: '10:00:00',
          rescheduleReason: 'Gia đình bận',
        }),
      ).rejects.toThrow(BadRequestException);

      // Không tạo dead-write thông báo trong transaction sắp bị rollback
      expect(mockSession.createNotification).not.toHaveBeenCalled();
    });

    it('TC-H03: Family creates reschedule request when >= 4 hours -> auto approves family & facility informational, pending doctor', async () => {
      const twoDaysAhead = new Date(Date.now() + 48 * 3600_000);
      (mockSession.findEncounter as jest.Mock).mockResolvedValueOnce({
        ...sampleEncounter,
        encounterStatus: EncounterStatus.CONFIRMED,
        scheduledDate: twoDaysAhead,
        scheduledTime: twoDaysAhead,
      });

      const res: any = await service.requestReschedule(
        familyActor,
        'encounter-1',
        {
          proposedDate: vnDateInDays(3),
          proposedTime: '14:00:00',
          rescheduleReason: 'Cần dời sang chiều',
        },
      );

      expect(mockSession.createRescheduleRequest).toHaveBeenCalledWith(
        expect.objectContaining({
          requestedByRole: 'FAMILY_REP',
          familyDecision: 'APPROVED',
          doctorDecision: 'PENDING',
          facilityDecision: 'PENDING',
          status: 'PENDING',
        }),
      );
      expect(mockSession.createNotifications).toHaveBeenCalled();
      expect(res.status).toBe('PENDING');
    });

    it('Doctor creates reschedule request -> auto approves doctor, pending family', async () => {
      const twoDaysAhead = new Date(Date.now() + 48 * 3600_000);
      (mockSession.findEncounter as jest.Mock).mockResolvedValueOnce({
        ...sampleEncounter,
        encounterStatus: EncounterStatus.CONFIRMED,
        scheduledDate: twoDaysAhead,
        scheduledTime: twoDaysAhead,
      });

      const res: any = await service.requestReschedule(
        doctorActor,
        'encounter-1',
        {
          proposedDate: vnDateInDays(3),
          proposedTime: '10:30:00',
          rescheduleReason: 'Bác sĩ kẹt lịch trực cấp cứu',
        },
      );

      expect(mockSession.createRescheduleRequest).toHaveBeenCalledWith(
        expect.objectContaining({
          requestedByRole: 'DOCTOR',
          doctorDecision: 'APPROVED',
          familyDecision: 'PENDING',
          facilityDecision: 'PENDING',
          status: 'PENDING',
        }),
      );
      expect(res.status).toBe('PENDING');
    });

    it('TC-U08: Chặn gia đình đổi lịch lần thứ 4 (tối đa 3 lần) và bác sĩ đổi lịch lần thứ 3 (tối đa 2 lần); không trừ lượt với yêu cầu bị từ chối và miễn khi needsReschedule', async () => {
      const twoDaysAhead = new Date(Date.now() + 48 * 3600_000);

      // Gia đình đã đổi thành công 2 lần + 1 lần bị từ chối -> vẫn được đổi lần 3
      (mockSession.findEncounter as jest.Mock).mockResolvedValueOnce({
        ...sampleEncounter,
        encounterStatus: EncounterStatus.CONFIRMED,
        scheduledDate: twoDaysAhead,
        rescheduleRequests: [
          { requestedByRole: 'FAMILY_REP', status: 'APPROVED' },
          { requestedByRole: 'FAMILY_REP', status: 'APPROVED' },
          { requestedByRole: 'FAMILY_REP', status: 'REJECTED' },
          { requestedByRole: 'DOCTOR', status: 'APPROVED' },
        ],
      });
      const thirdFamilyReq: any = await service.requestReschedule(
        familyActor,
        'encounter-1',
        {
          proposedDate: vnDateInDays(3),
          proposedTime: '10:00:00',
          rescheduleReason: 'Đổi lần thứ 3 hợp lệ',
        },
      );
      expect(thirdFamilyReq.status).toBe('PENDING');

      // Gia đình đã đủ 3 lần APPROVED -> chặn lần thứ 4 (409 Conflict)
      (mockSession.findEncounter as jest.Mock).mockResolvedValueOnce({
        ...sampleEncounter,
        encounterStatus: EncounterStatus.CONFIRMED,
        scheduledDate: twoDaysAhead,
        rescheduleRequests: [
          { requestedByRole: 'FAMILY_REP', status: 'APPROVED' },
          { requestedByRole: 'FAMILY_REP', status: 'APPROVED' },
          { requestedByRole: 'FAMILY_REP', status: 'APPROVED' },
        ],
      });
      await expect(
        service.requestReschedule(familyActor, 'encounter-1', {
          proposedDate: vnDateInDays(3),
          proposedTime: '10:00:00',
          rescheduleReason: 'Đổi lần thứ 4',
        }),
      ).rejects.toThrow(ConflictException);

      // Bác sĩ đã đủ 2 lần APPROVED -> chặn lần thứ 3 (409 Conflict)
      (mockSession.findEncounter as jest.Mock).mockResolvedValueOnce({
        ...sampleEncounter,
        encounterStatus: EncounterStatus.CONFIRMED,
        scheduledDate: twoDaysAhead,
        rescheduleRequests: [
          { requestedByRole: 'DOCTOR', status: 'APPROVED' },
          { requestedByRole: 'DOCTOR', status: 'APPROVED' },
          { requestedByRole: 'FAMILY_REP', status: 'APPROVED' },
        ],
      });
      await expect(
        service.requestReschedule(doctorActor, 'encounter-1', {
          proposedDate: vnDateInDays(3),
          proposedTime: '10:00:00',
          rescheduleReason: 'Bác sĩ đổi lần 3',
        }),
      ).rejects.toThrow(ConflictException);

      // Bác sĩ còn 2 lượt vẫn đổi được dù gia đình đã hết 3/3 lượt
      (mockSession.findEncounter as jest.Mock).mockResolvedValueOnce({
        ...sampleEncounter,
        encounterStatus: EncounterStatus.CONFIRMED,
        scheduledDate: twoDaysAhead,
        rescheduleRequests: [
          { requestedByRole: 'FAMILY_REP', status: 'APPROVED' },
          { requestedByRole: 'FAMILY_REP', status: 'APPROVED' },
          { requestedByRole: 'FAMILY_REP', status: 'APPROVED' },
        ],
      });
      const docOk: any = await service.requestReschedule(
        doctorActor,
        'encounter-1',
        {
          proposedDate: vnDateInDays(3),
          proposedTime: '10:00:00',
          rescheduleReason: 'Bác sĩ đổi lần đầu',
        },
      );
      expect(docOk.status).toBe('PENDING');

      // Miễn giới hạn nếu needsReschedule = true (trùng lịch bàn giao bác sĩ)
      (mockSession.findEncounter as jest.Mock).mockResolvedValueOnce({
        ...sampleEncounter,
        encounterStatus: EncounterStatus.REQUESTED,
        needsReschedule: true,
        scheduledDate: twoDaysAhead,
        rescheduleRequests: [
          { requestedByRole: 'DOCTOR', status: 'APPROVED' },
          { requestedByRole: 'DOCTOR', status: 'APPROVED' },
        ],
      });
      const forcedOk: any = await service.requestReschedule(
        doctorActor,
        'encounter-1',
        {
          proposedDate: vnDateInDays(3),
          proposedTime: '10:00:00',
          rescheduleReason: 'Dời lịch trùng khi bàn giao',
        },
      );
      expect(forcedOk.status).toBe('PENDING');
    });
  });

  describe('7. Bilateral Reschedule Decisions (2-Party Consensus + Facility Sync)', () => {
    it('Family request: Doctor approves -> immediately updates Encounter, sets APPROVED & notifies 3 parties', async () => {
      (mockSession.findEncounter as jest.Mock).mockResolvedValueOnce({
        ...sampleEncounter,
        encounterStatus: EncounterStatus.CONFIRMED,
      });
      (
        mockSession.findRescheduleRequestById as jest.Mock
      ).mockResolvedValueOnce({
        id: 'req-1',
        encounterId: 'encounter-1',
        requestedByRole: 'FAMILY_REP',
        proposedDate: new Date('2026-12-05T00:00:00.000Z'),
        proposedTime: new Date('1970-01-01T14:00:00.000Z'),
        familyDecision: 'APPROVED',
        doctorDecision: 'PENDING',
        facilityDecision: 'APPROVED',
        status: 'PENDING',
      });

      const finalRes: any = await service.decideRescheduleRequest(
        doctorActor,
        'encounter-1',
        'req-1',
        {
          decision: 'APPROVE',
        },
      );

      expect(finalRes.status).toBe('APPROVED');
      expect(mockSession.updateEncounter).toHaveBeenCalledWith(
        'encounter-1',
        expect.objectContaining({
          scheduledDate: new Date('2026-12-05T00:00:00.000Z'),
          scheduledTime: new Date('1970-01-01T14:00:00.000Z'),
          rescheduleCount: { increment: 1 },
          reminder24hSentAt: null,
          reminder2hSentAt: null,
        }),
      );
      expect(mockSession.createNotifications).toHaveBeenCalledWith([
        expect.objectContaining({
          userId: 'user-family-1',
          type: 'ENCOUNTER_RESCHEDULE_APPROVED',
        }),
        expect.objectContaining({
          userId: 'user-facility-1',
          type: 'ENCOUNTER_RESCHEDULE_APPROVED',
        }),
      ]);
    });

    it('Telehealth reschedule approval excludes actorId and does not notify facility', async () => {
      (mockSession.findEncounter as jest.Mock).mockResolvedValueOnce({
        ...sampleEncounter,
        encounterType: EncounterType.TELEHEALTH,
        encounterStatus: EncounterStatus.CONFIRMED,
      });
      (
        mockSession.findRescheduleRequestById as jest.Mock
      ).mockResolvedValueOnce({
        id: 'req-tele-1',
        encounterId: 'encounter-1',
        requestedByRole: 'FAMILY_REP',
        proposedDate: new Date('2026-12-05T00:00:00.000Z'),
        proposedTime: new Date('1970-01-01T14:00:00.000Z'),
        familyDecision: 'APPROVED',
        doctorDecision: 'PENDING',
        facilityDecision: 'APPROVED',
        status: 'PENDING',
      });

      const finalRes: any = await service.decideRescheduleRequest(
        doctorActor,
        'encounter-1',
        'req-tele-1',
        { decision: 'APPROVE' },
      );

      expect(finalRes.status).toBe('APPROVED');
      expect(mockSession.createNotifications).toHaveBeenCalledWith([
        expect.objectContaining({
          userId: 'user-family-1',
          type: 'ENCOUNTER_RESCHEDULE_APPROVED',
        }),
      ]);
    });

    it('Telehealth reschedule rejection excludes actorId and does not notify facility', async () => {
      (mockSession.findEncounter as jest.Mock).mockResolvedValueOnce({
        ...sampleEncounter,
        encounterType: EncounterType.TELEHEALTH,
        encounterStatus: EncounterStatus.CONFIRMED,
      });
      (
        mockSession.findRescheduleRequestById as jest.Mock
      ).mockResolvedValueOnce({
        id: 'req-tele-2',
        encounterId: 'encounter-1',
        requestedByRole: 'DOCTOR',
        proposedDate: new Date('2026-12-06T00:00:00.000Z'),
        proposedTime: new Date('1970-01-01T10:30:00.000Z'),
        familyDecision: 'PENDING',
        doctorDecision: 'APPROVED',
        facilityDecision: 'APPROVED',
        status: 'PENDING',
      });

      const rejected: any = await service.decideRescheduleRequest(
        familyActor,
        'encounter-1',
        'req-tele-2',
        { decision: 'REJECT', rejectionReason: 'Bận đột xuất' },
      );

      expect(rejected.status).toBe('REJECTED');
      expect(mockSession.createNotifications).toHaveBeenCalledWith([
        expect.objectContaining({
          userId: 'user-doctor-1',
          type: 'ENCOUNTER_RESCHEDULE_REJECTED',
        }),
      ]);
    });

    it('Doctor request: Family approves -> immediately updates Encounter & notifies 3 parties', async () => {
      (mockSession.findEncounter as jest.Mock).mockResolvedValueOnce({
        ...sampleEncounter,
        encounterStatus: EncounterStatus.CONFIRMED,
      });
      (
        mockSession.findRescheduleRequestById as jest.Mock
      ).mockResolvedValueOnce({
        id: 'req-2',
        encounterId: 'encounter-1',
        requestedByRole: 'DOCTOR',
        proposedDate: new Date('2026-12-06T00:00:00.000Z'),
        proposedTime: new Date('1970-01-01T10:30:00.000Z'),
        familyDecision: 'PENDING',
        doctorDecision: 'APPROVED',
        facilityDecision: 'APPROVED',
        status: 'PENDING',
      });

      const finalRes: any = await service.decideRescheduleRequest(
        familyActor,
        'encounter-1',
        'req-2',
        {
          decision: 'APPROVE',
        },
      );

      expect(finalRes.status).toBe('APPROVED');
      expect(mockSession.updateEncounter).toHaveBeenCalledWith(
        'encounter-1',
        expect.objectContaining({
          scheduledDate: new Date('2026-12-06T00:00:00.000Z'),
          scheduledTime: new Date('1970-01-01T10:30:00.000Z'),
          rescheduleCount: { increment: 1 },
        }),
      );
    });

    it('Responding party rejects -> request REJECTED, original CONFIRMED encounter untouched', async () => {
      (mockSession.findEncounter as jest.Mock).mockResolvedValueOnce({
        ...sampleEncounter,
        encounterStatus: EncounterStatus.CONFIRMED,
      });
      (
        mockSession.findRescheduleRequestById as jest.Mock
      ).mockResolvedValueOnce({
        id: 'req-1',
        encounterId: 'encounter-1',
        requestedByRole: 'DOCTOR',
        proposedDate: new Date('2026-12-05T00:00:00.000Z'),
        proposedTime: new Date('1970-01-01T14:00:00.000Z'),
        familyDecision: 'PENDING',
        doctorDecision: 'APPROVED',
        facilityDecision: 'APPROVED',
        status: 'PENDING',
      });

      const res: any = await service.decideRescheduleRequest(
        familyActor,
        'encounter-1',
        'req-1',
        {
          decision: 'REJECT',
          note: 'Gia đình không rảnh giờ đó',
        },
      );

      expect(res.status).toBe('REJECTED');
      expect(mockSession.updateEncounter).not.toHaveBeenCalled();
      expect(mockSession.createNotifications).toHaveBeenCalled();
    });

    it('Healthcare facility attempting to decide bilateral reschedule -> throws 403 ForbiddenException', async () => {
      await expect(
        service.decideRescheduleRequest(facilityActor, 'encounter-1', 'req-1', {
          decision: 'APPROVE',
        }),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  describe('8. Timetable & Schedule Board Queries', () => {
    it('Doctor queries timetable successfully', async () => {
      const res: any = await service.getDoctorTimetable(doctorActor, {
        page: 1,
        pageSize: 10,
      });
      expect(res.data).toHaveLength(1);
      expect(res.pagination.totalItems).toBe(1);
    });

    it('Family queries timetable successfully', async () => {
      const res: any = await service.getFamilyTimetable(familyActor, {
        page: 1,
        pageSize: 10,
      });
      expect(res.data).toHaveLength(1);
      expect(res.pagination.totalItems).toBe(1);
    });

    it('Facility queries schedule board successfully (platform encounters & pending reschedules)', async () => {
      const res: any = await service.getFacilityScheduleBoard(facilityActor);
      expect(res.facilityId).toBe('facility-1');
      expect(res.encounters).toBeDefined();
      expect(res.pendingRescheduleRequests).toBeDefined();
    });

    // A1: Admin xem được bảng điều phối của toàn nền tảng hoặc một CSYT.
    const adminActor: AuthenticatedUser = {
      id: 'user-admin-1',
      role: 'ADMIN',
      familyUnitId: null,
    };
    const otherFacilityId = '20000000-0000-4000-8000-000000000001';

    it('Admin không truyền facilityId thì xem ca của mọi CSYT', async () => {
      const res: any = await service.getFacilityScheduleBoard(adminActor);
      expect(res.facilityId).toBeNull();
      expect(mockSession.findEncounters).toHaveBeenCalledWith(
        { doctor: { facilityId: undefined } },
        0,
        200,
      );
      expect(mockSession.findFacilityByUserId).not.toHaveBeenCalled();
    });

    it('Admin truyền facilityId thì chỉ lọc CSYT đó', async () => {
      const res: any = await service.getFacilityScheduleBoard(
        adminActor,
        undefined,
        undefined,
        otherFacilityId,
      );
      expect(res.facilityId).toBe(otherFacilityId);
      expect(mockSession.findEncounters).toHaveBeenCalledWith(
        { doctor: { facilityId: otherFacilityId } },
        0,
        200,
      );
      expect(mockSession.findPendingRescheduleRequests).toHaveBeenCalledWith({
        encounter: { contract: { facilityId: otherFacilityId } },
      });
    });

    it('CSYT bỏ qua facilityId truyền lên, luôn xem cơ sở của mình', async () => {
      const res: any = await service.getFacilityScheduleBoard(
        facilityActor,
        undefined,
        undefined,
        otherFacilityId,
      );
      expect(res.facilityId).toBe('facility-1');
      expect(mockSession.findEncounters).toHaveBeenCalledWith(
        { doctor: { facilityId: 'facility-1' } },
        0,
        200,
      );
    });

    it('Admin truyền facilityId sai định dạng → 422 INVALID_UUID_FORMAT', async () => {
      await expect(
        service.getFacilityScheduleBoard(
          adminActor,
          undefined,
          undefined,
          'khong-phai-uuid',
        ),
      ).rejects.toMatchObject({
        errorCode: 'INVALID_UUID_FORMAT',
        status: 422,
      });
    });

    it('Admin truyền facilityId rỗng hoặc toàn khoảng trắng thì xem toàn nền tảng', async () => {
      const res: any = await service.getFacilityScheduleBoard(
        adminActor,
        undefined,
        undefined,
        '   ',
      );
      expect(res.facilityId).toBeNull();
      expect(mockSession.findEncounters).toHaveBeenCalledWith(
        { doctor: { facilityId: undefined } },
        0,
        200,
      );
    });

    it('Vai trò khác bị từ chối bằng BaseApiException AUTH_FORBIDDEN', async () => {
      await expect(
        service.getFacilityScheduleBoard(familyActor),
      ).rejects.toMatchObject({ errorCode: 'AUTH_FORBIDDEN', status: 403 });
    });

    it('CSYT chưa có hợp đồng B2B hiệu lực hoặc lịch sử bị từ chối với 403 AUTH_FORBIDDEN', async () => {
      (
        mockSession.hasOperationalStaffingContract as jest.Mock
      ).mockResolvedValueOnce(false);
      await expect(
        service.getFacilityScheduleBoard(facilityActor),
      ).rejects.toMatchObject({ errorCode: 'AUTH_FORBIDDEN', status: 403 });
    });

    it('ENCOUNTER_INCLUDE chỉ chọn các trường User công khai an toàn, không lộ passwordHash', () => {
      const repoModule = require('../repositories/interfaces/encounters.repository.interface');
      const repSelect =
        repoModule.ENCOUNTER_INCLUDE.contract.include.familyUnit.include
          .representativeUser.select;
      const docUserSelect = repoModule.ENCOUNTER_INCLUDE.doctor.include.user.select;
      expect(repSelect).toBeDefined();
      expect(docUserSelect).toBeDefined();
      expect(repSelect.passwordHash).toBeUndefined();
      expect(docUserSelect.passwordHash).toBeUndefined();
    });
  });

  describe('Periodic Cadence Scheduling & Doctor Review', () => {
    it('calculateCadenceDates calculates evenly spaced milestones', () => {
      const start = new Date('2026-01-01T00:00:00.000Z');
      const dates = calculateCadenceDates(start, 12, 4);
      expect(dates).toHaveLength(4);
      // First milestone: 1 month after activation (February)
      expect(dates[0].getUTCMonth()).toBe(1);
      // Last milestone later than preceding
      expect(dates[3].getTime()).toBeGreaterThan(dates[2].getTime());
    });

    it('generateContractPeriodicCadence generates draft encounters for active contract', async () => {
      const activeContract = {
        ...sampleContract,
        startDate: new Date('2026-01-01T00:00:00.000Z'),
        servicePackage: { durationMonths: 12, periodicVisitsQuota: 4 },
        members: [{ patientId: 'patient-1' }],
        doctor: { user: { id: 'user-doctor-1' } },
        contractNumber: 'HD-2026-001',
      };
      (mockSession.findContract as jest.Mock).mockResolvedValueOnce(
        activeContract,
      );
      (mockSession.findEncounters as jest.Mock).mockResolvedValueOnce([[], 0]);
      (
        mockSession.findDoctorOverlappingEncounters as jest.Mock
      ).mockResolvedValue([]);
      (mockSession.createEncounter as jest.Mock).mockImplementation((data) =>
        Promise.resolve({ id: `enc-${Math.random()}`, ...data }),
      );

      const result =
        await service.generateContractPeriodicCadence('contract-1');
      expect(result.generatedCount).toBe(4);
      expect(mockSession.createEncounter).toHaveBeenCalledTimes(4);
      expect(mockSession.createNotification).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 'user-doctor-1',
          title: expect.stringContaining('Khung lịch khám định kỳ mới'),
        }),
      );
    });

    it('generateContractPeriodicCadence returns existing encounters if already generated (idempotent)', async () => {
      (mockSession.findContract as jest.Mock).mockResolvedValueOnce({
        ...sampleContract,
        servicePackage: { durationMonths: 12, periodicVisitsQuota: 4 },
      });
      (mockSession.findEncounters as jest.Mock).mockResolvedValueOnce([
        [sampleEncounter],
        1,
      ]);

      const result =
        await service.generateContractPeriodicCadence('contract-1');
      expect(result.generatedCount).toBe(0);
      expect(result.encounters).toHaveLength(1);
      expect(mockSession.createEncounter).not.toHaveBeenCalled();
    });

    it('finalizeCadenceSchedule transitions CADENCE_DRAFT milestones to AWAITING_FAMILY_CONFIRM and notifies family', async () => {
      const draftEnc = {
        ...sampleEncounter,
        id: 'draft-1',
        encounterStatus: EncounterStatus.REQUESTED,
        cancelReason: serializeEncounterScheduleMeta(
          { stage: 'CADENCE_DRAFT', milestoneIndex: 1, totalMilestones: 4 },
          'Khám định kỳ lần 1/4',
        ),
      };
      (mockSession.findContract as jest.Mock).mockResolvedValueOnce({
        ...sampleContract,
        familyUnit: {
          representativeUserId: 'user-family-1',
          representativeUser: { id: 'user-family-1' },
        },
        doctor: { user: { fullName: 'BS Nguyễn Văn A' } },
      });
      (mockSession.findDoctorByUserId as jest.Mock).mockResolvedValueOnce({
        id: 'doctor-1',
        userId: 'user-doctor-1',
      });
      (mockSession.findEncounters as jest.Mock).mockResolvedValueOnce([
        [draftEnc],
        1,
      ]);
      (mockSession.updateEncounter as jest.Mock).mockImplementationOnce(
        (_id, data) => Promise.resolve({ ...draftEnc, ...data }),
      );

      const res: any = await service.finalizeCadenceSchedule(
        doctorActor,
        'contract-1',
      );
      expect(res.finalizedCount).toBe(1);
      expect(res.encounters[0].scheduleStage).toBe('AWAITING_FAMILY_CONFIRM');
      expect(res.encounters[0].milestoneIndex).toBe(1);
      expect(res.encounters[0].totalMilestones).toBe(4);
      expect(mockSession.createNotification).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 'user-family-1',
          type: 'ENCOUNTER_CADENCE_FINALIZED',
          referenceId: 'contract-1',
          title: expect.stringContaining('chốt kế hoạch khám định kỳ'),
        }),
      );
    });

    it('confirmCadenceSchedule bulk-confirms all AWAITING_FAMILY_CONFIRM milestones and deducts quota', async () => {
      const finalizedEncs = [1, 2].map((idx) => ({
        ...sampleEncounter,
        id: `fin-${idx}`,
        scheduledDate: new Date(`2026-0${idx + 2}-10T00:00:00.000Z`),
        scheduledTime: new Date('1970-01-01T08:30:00.000Z'),
        encounterStatus: EncounterStatus.REQUESTED,
        cancelReason: serializeEncounterScheduleMeta(
          {
            stage: 'AWAITING_FAMILY_CONFIRM',
            milestoneIndex: idx,
            totalMilestones: 2,
          },
          'Bác sĩ đã chốt',
        ),
      }));
      (mockSession.findContract as jest.Mock).mockResolvedValueOnce({
        ...sampleContract,
        remainingHomeVisits: 4,
      });
      (mockSession.findEncounters as jest.Mock).mockResolvedValueOnce([
        finalizedEncs,
        2,
      ]);
      (mockSession.updateEncounter as jest.Mock).mockImplementation(
        (id, data) =>
          Promise.resolve({
            ...finalizedEncs.find((e) => e.id === id),
            ...data,
          }),
      );

      const res: any = await service.confirmCadenceSchedule(
        familyActor,
        'contract-1',
      );
      expect(res.confirmedCount).toBe(2);
      expect(mockSession.decrementContractQuota).toHaveBeenCalledTimes(2);
      expect(mockSession.createNotifications).toHaveBeenCalledWith(
        expect.arrayContaining([
          expect.objectContaining({
            type: 'ENCOUNTER_CADENCE_CONFIRMED',
            referenceId: 'contract-1',
          }),
        ]),
      );
    });

    it('adjustCadenceMilestone updates CADENCE_DRAFT date/time and rejects conflicting slots', async () => {
      const draftEnc = {
        ...sampleEncounter,
        encounterStatus: EncounterStatus.REQUESTED,
        cancelReason: serializeEncounterScheduleMeta(
          { stage: 'CADENCE_DRAFT', milestoneIndex: 1, totalMilestones: 4 },
          'Khung dự thảo',
        ),
      };
      (mockSession.findEncounter as jest.Mock).mockResolvedValueOnce(draftEnc);
      (mockSession.findDoctorByUserId as jest.Mock).mockResolvedValueOnce({
        id: 'doctor-1',
        userId: 'user-doctor-1',
      });
      (
        mockSession.findDoctorOverlappingEncounters as jest.Mock
      ).mockResolvedValueOnce([]);
      (mockSession.updateEncounter as jest.Mock).mockImplementationOnce(
        (_id, data) => Promise.resolve({ ...draftEnc, ...data }),
      );

      const res: any = await service.adjustCadenceMilestone(
        doctorActor,
        'encounter-1',
        {
          scheduledDate: '2026-06-15',
          scheduledTime: '10:30:00',
        },
      );

      expect(res.scheduleStage).toBe('CADENCE_DRAFT');
      expect(mockSession.updateEncounter).toHaveBeenCalledWith(
        'encounter-1',
        expect.objectContaining({
          scheduledDate: new Date(Date.UTC(2026, 5, 15)),
          scheduledTime: new Date(Date.UTC(1970, 0, 1, 10, 30, 0)),
        }),
      );

      // Now test overlapping conflict -> throws ConflictException
      (mockSession.findEncounter as jest.Mock).mockResolvedValueOnce(draftEnc);
      (mockSession.findDoctorByUserId as jest.Mock).mockResolvedValueOnce({
        id: 'doctor-1',
        userId: 'user-doctor-1',
      });
      (
        mockSession.findDoctorOverlappingEncounters as jest.Mock
      ).mockResolvedValueOnce([
        {
          id: 'other-enc',
          scheduledTime: new Date('1970-01-01T10:30:00.000Z'),
        },
      ]);

      await expect(
        service.adjustCadenceMilestone(doctorActor, 'encounter-1', {
          scheduledDate: '2026-06-15',
          scheduledTime: '10:30:00',
        }),
      ).rejects.toThrow(ConflictException);
    });
  });

  describe('Contract Expiry Enforcement on Monthly Availability & Reschedule', () => {
    it('getDoctorMonthlyAvailability đánh dấu isOutOfContract=true và available=false cho ngày >= contract.endDate', async () => {
      (mockSession as any).tx = {
        encounterRescheduleRequest: {
          updateMany: jest.fn().mockResolvedValue({ count: 0 }),
          findMany: jest.fn().mockResolvedValue([]),
        },
        medicalContract: {
          findUnique: jest.fn().mockResolvedValue({
            familyId: 'family-1',
            startDate: new Date('2026-05-01T00:00:00.000Z'),
            endDate: new Date('2026-06-01T00:00:00.000Z'),
          }),
        },
        encounter: {
          findMany: jest.fn().mockResolvedValue([]),
        },
      };

      const res: any = await service.getDoctorMonthlyAvailability(
        familyActor,
        'doctor-1',
        '2026-06',
        'contract-1',
      );

      expect(res.contractEndDate).toBe('2026-06-01');
      const day1 = res.days.find((d: any) => d.date === '2026-06-01');
      expect(day1.isOutOfContract).toBe(true);
      expect(day1.morning.available).toBe(false);
      expect(day1.afternoon.available).toBe(false);
    });

    it('requestReschedule ném BadRequestException khi proposedDate >= contract.endDate', async () => {
      const futureEncounter = {
        ...sampleEncounter,
        encounterStatus: EncounterStatus.CONFIRMED,
        scheduledDate: new Date('2099-05-20T00:00:00.000Z'),
        contract: {
          ...sampleEncounter.contract,
          startDate: new Date('2099-05-01T00:00:00.000Z'),
          endDate: new Date('2099-06-01T00:00:00.000Z'),
        },
      };
      (mockSession.findEncounter as jest.Mock).mockResolvedValueOnce(
        futureEncounter,
      );
      (
        mockSession.findPendingRescheduleRequestByEncounter as jest.Mock
      ).mockResolvedValueOnce(null);

      await expect(
        service.requestReschedule(familyActor, 'encounter-1', {
          proposedDate: '2099-06-05',
          proposedTime: '08:00',
          rescheduleReason: 'Đổi lịch sang tháng sau',
        }),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('Dual-Lane EncounterStatus enum', () => {
    it('có đủ giá trị PENDING_RECORD và DISPUTED', () => {
      expect((EncounterStatus as any).PENDING_RECORD).toBe('PENDING_RECORD');
      expect((EncounterStatus as any).DISPUTED).toBe('DISPUTED');
    });
  });

  describe('confirmArrival (Dual-Lane HOME_VISIT)', () => {
    const pastConfirmedHomeVisit = {
      ...sampleEncounter,
      encounterType: EncounterType.HOME_VISIT,
      encounterStatus: EncounterStatus.CONFIRMED,
      scheduledDate: new Date('2020-01-01T00:00:00.000Z'),
      scheduledTime: new Date('1970-01-01T08:00:00.000Z'),
      clinicalEmrs: [],
    };

    it('ném BaseApiException ENCOUNTER_TYPE_INVALID nếu encounterType !== HOME_VISIT (bảo vệ TELEHEALTH)', async () => {
      (mockSession.findEncounter as jest.Mock).mockResolvedValueOnce({
        ...pastConfirmedHomeVisit,
        encounterType: EncounterType.TELEHEALTH,
      });

      await expect(
        service.confirmArrival(familyActor, 'encounter-1'),
      ).rejects.toMatchObject({
        errorCode: 'ENCOUNTER_TYPE_INVALID',
        status: HttpStatus.BAD_REQUEST,
      });
    });

    it('ném BaseApiException VISIT_NOT_STARTED nếu gia đình xác nhận trước giờ mở khung ca (VN +07:00)', async () => {
      (mockSession.findEncounter as jest.Mock).mockResolvedValueOnce({
        ...pastConfirmedHomeVisit,
        scheduledDate: new Date('2099-12-31T00:00:00.000Z'),
        scheduledTime: new Date('1970-01-01T09:00:00.000Z'),
        slotWindow: 'MORNING',
      });

      await expect(
        service.confirmArrival(familyActor, 'encounter-1'),
      ).rejects.toMatchObject({
        errorCode: 'VISIT_NOT_STARTED',
        status: HttpStatus.BAD_REQUEST,
      });
    });

    it('cho phép xác nhận trong khung ca (08:15 VN cho ca sáng 08:30) nhưng chặn trước 08:00 VN', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-11-25T07:55:00+07:00'));
      try {
        (mockSession.findEncounter as jest.Mock).mockResolvedValueOnce({
          ...pastConfirmedHomeVisit,
          scheduledDate: new Date('2026-11-25T00:00:00.000Z'),
          scheduledTime: new Date('1970-01-01T08:30:00.000Z'),
          slotWindow: 'MORNING',
        });

        await expect(
          service.confirmArrival(familyActor, 'encounter-1'),
        ).rejects.toMatchObject({
          errorCode: 'VISIT_NOT_STARTED',
          status: HttpStatus.BAD_REQUEST,
        });

        jest.setSystemTime(new Date('2026-11-25T08:15:00+07:00'));
        (mockSession.findEncounter as jest.Mock).mockResolvedValueOnce({
          ...pastConfirmedHomeVisit,
          scheduledDate: new Date('2026-11-25T00:00:00.000Z'),
          scheduledTime: new Date('1970-01-01T08:30:00.000Z'),
          slotWindow: 'MORNING',
        });

        const res = await service.confirmArrival(familyActor, 'encounter-1');
        expect(res.encounterStatus).toBe(
          (EncounterStatus as any).PENDING_RECORD,
        );
      } finally {
        jest.useRealTimers();
      }
    });

    it('ném BaseApiException ENCOUNTER_INVALID_STATUS nếu ca khám đang NO_SHOW, DISPUTED, CANCELLED hoặc COMPLETED', async () => {
      for (const status of [
        EncounterStatus.NO_SHOW,
        (EncounterStatus as any).DISPUTED,
        EncounterStatus.CANCELLED,
        EncounterStatus.COMPLETED,
      ]) {
        (mockSession.findEncounter as jest.Mock).mockResolvedValueOnce({
          ...pastConfirmedHomeVisit,
          encounterStatus: status,
        });

        await expect(
          service.confirmArrival(familyActor, 'encounter-1'),
        ).rejects.toMatchObject({
          errorCode: 'ENCOUNTER_INVALID_STATUS',
          status: HttpStatus.CONFLICT,
        });
      }
    });

    it('chuyển sang PENDING_RECORD nếu đã đến giờ hẹn và bác sĩ chưa bấm hoàn tất (dù có clinicalEmrs finalized lẻ)', async () => {
      (mockSession.findEncounter as jest.Mock).mockResolvedValueOnce({
        ...pastConfirmedHomeVisit,
        doctorCompletedAt: null,
        clinicalEmrs: [
          { id: 'emr-1', patientId: 'patient-1', isFinalized: true },
        ],
      });

      const result = await service.confirmArrival(familyActor, 'encounter-1');

      expect(mockSession.updateEncounter).toHaveBeenCalledWith(
        'encounter-1',
        expect.objectContaining({
          encounterStatus: (EncounterStatus as any).PENDING_RECORD,
          familyConfirmedArrivalAt: expect.any(Date),
        }),
      );
      expect(result.encounterStatus).toBe(
        (EncounterStatus as any).PENDING_RECORD,
      );
    });

    it('chuyển sang COMPLETED nếu đã đến giờ hẹn và bác sĩ đã bấm hoàn tất (doctorCompletedAt != null)', async () => {
      (mockSession.findEncounter as jest.Mock).mockResolvedValueOnce({
        ...pastConfirmedHomeVisit,
        doctorCompletedAt: new Date('2020-01-01T10:00:00.000Z'),
        clinicalEmrs: [
          { id: 'emr-1', patientId: 'patient-1', isFinalized: true },
        ],
      });

      const result = await service.confirmArrival(familyActor, 'encounter-1');

      expect(mockSession.updateEncounter).toHaveBeenCalledWith(
        'encounter-1',
        expect.objectContaining({
          encounterStatus: EncounterStatus.COMPLETED,
          familyConfirmedArrivalAt: expect.any(Date),
        }),
      );
      expect(result.encounterStatus).toBe(EncounterStatus.COMPLETED);
    });

    it('không chèn ngoặc () hoặc [] rỗng trong thông báo ENCOUNTER_ARRIVAL_CONFIRMED khi thiếu tên nhóm và mã hợp đồng', async () => {
      (mockSession.findEncounter as jest.Mock).mockResolvedValueOnce({
        ...pastConfirmedHomeVisit,
        contract: {
          ...pastConfirmedHomeVisit.contract,
          careGroupName: null,
          contractNumber: null,
          homeVisitAddress: null,
        },
      });

      await service.confirmArrival(familyActor, 'encounter-1');

      expect(mockSession.createNotification).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'ENCOUNTER_ARRIVAL_CONFIRMED',
          title: 'Gia đình đã xác nhận bác sĩ có mặt',
          content: expect.not.stringMatching(/\(\)|\[\]/),
        }),
      );
    });
  });

  describe('completeEncounter & updateParticipantAttendance', () => {
    const baseHomeVisit = {
      ...sampleEncounter,
      encounterType: EncounterType.HOME_VISIT,
      encounterStatus: EncounterStatus.PENDING_RECORD,
      scheduledDate: new Date('2099-12-31T00:00:00.000Z'),
      scheduledTime: new Date('1970-01-01T08:30:00.000Z'),
      slotWindow: 'MORNING',
      familyConfirmedArrivalAt: new Date('2099-12-31T01:35:00.000Z'),
      doctorCompletedAt: null,
      recordOverdueAt: null,
      participants: [
        { id: 'part-1', patientId: 'patient-1', attendanceStatus: 'EXAMINED' },
      ],
      clinicalEmrs: [
        { id: 'emr-1', patientId: 'patient-1', isFinalized: true },
      ],
    };

    it('ném BadRequestException khi chưa có thành viên nào EXAMINED hoặc còn thành viên EXAMINED chưa chốt ClinicalEmr', async () => {
      (mockSession.findEncounter as jest.Mock).mockResolvedValueOnce({
        ...baseHomeVisit,
        participants: [
          { id: 'part-1', patientId: 'patient-1', attendanceStatus: 'ABSENT' },
        ],
        clinicalEmrs: [],
      });
      await expect(
        (service as any).completeEncounter(doctorActor, 'encounter-1', {}),
      ).rejects.toMatchObject({
        status: HttpStatus.CONFLICT,
        errorCode: 'VISIT_RECORD_NOT_FINALIZED',
      });

      (mockSession.findEncounter as jest.Mock).mockResolvedValueOnce({
        ...baseHomeVisit,
        participants: [
          {
            id: 'part-1',
            patientId: 'patient-1',
            attendanceStatus: 'EXAMINED',
          },
          {
            id: 'part-2',
            patientId: 'patient-2',
            attendanceStatus: 'EXAMINED',
          },
        ],
        clinicalEmrs: [
          { id: 'emr-1', patientId: 'patient-1', isFinalized: true },
        ],
      });
      await expect(
        (service as any).completeEncounter(doctorActor, 'encounter-1', {}),
      ).rejects.toMatchObject({
        status: HttpStatus.CONFLICT,
        errorCode: 'VISIT_RECORD_NOT_FINALIZED',
      });
    });

    it('Task 7: chặn completeEncounter với BaseApiException ATTENDANCE_PENDING khi còn PLANNED, và VISIT_RECORD_NOT_FINALIZED khi còn PRESENT chưa chốt EMR', async () => {
      (mockSession.findEncounter as jest.Mock).mockResolvedValueOnce({
        ...baseHomeVisit,
        participants: [
          {
            id: 'part-1',
            patientId: 'patient-1',
            attendanceStatus: 'EXAMINED',
          },
          { id: 'part-2', patientId: 'patient-2', attendanceStatus: 'PLANNED' },
        ],
        clinicalEmrs: [
          { id: 'emr-1', patientId: 'patient-1', isFinalized: true },
        ],
      });

      let plannedErr: unknown;
      try {
        await (service as any).completeEncounter(
          doctorActor,
          'encounter-1',
          {},
        );
      } catch (e) {
        plannedErr = e;
      }
      expect(plannedErr).toBeInstanceOf(BaseApiException);
      expect(plannedErr).toMatchObject({
        status: HttpStatus.BAD_REQUEST,
        errorCode: 'ATTENDANCE_PENDING',
        conditions: [
          expect.objectContaining({
            code: 'ATTENDANCE_PENDING',
            message: 'Còn 1 thành viên chưa điểm danh (có mặt hoặc vắng).',
          }),
        ],
      });
      expect(mockSession.updateEncounter).not.toHaveBeenCalled();

      (mockSession.findEncounter as jest.Mock).mockResolvedValueOnce({
        ...baseHomeVisit,
        participants: [
          {
            id: 'part-1',
            patientId: 'patient-1',
            attendanceStatus: 'EXAMINED',
          },
          { id: 'part-2', patientId: 'patient-2', attendanceStatus: 'PRESENT' },
        ],
        clinicalEmrs: [
          { id: 'emr-1', patientId: 'patient-1', isFinalized: true },
        ],
      });

      let presentErr: unknown;
      try {
        await (service as any).completeEncounter(
          doctorActor,
          'encounter-1',
          {},
        );
      } catch (e) {
        presentErr = e;
      }
      expect(presentErr).toBeInstanceOf(BaseApiException);
      expect(presentErr).toMatchObject({
        status: HttpStatus.CONFLICT,
        errorCode: 'VISIT_RECORD_NOT_FINALIZED',
        conditions: [
          expect.objectContaining({
            code: 'VISIT_RECORD_NOT_FINALIZED',
            message: expect.stringContaining(
              'có mặt nhưng chưa khám và chốt hồ sơ',
            ),
          }),
        ],
      });
      expect(String((presentErr as BaseApiException).detail)).not.toContain(
        'chưa điểm danh',
      );

      (mockSession.findEncounter as jest.Mock).mockResolvedValueOnce({
        ...baseHomeVisit,
        participants: [
          {
            id: 'part-1',
            patientId: 'patient-1',
            attendanceStatus: 'EXAMINED',
          },
          { id: 'part-2', patientId: 'patient-2', attendanceStatus: 'ABSENT' },
        ],
        clinicalEmrs: [
          { id: 'emr-1', patientId: 'patient-1', isFinalized: true },
        ],
      });
      const res = await (service as any).completeEncounter(
        doctorActor,
        'encounter-1',
        {},
      );
      expect(res.encounterStatus).toBe(EncounterStatus.COMPLETED);
      expect(mockSession.decrementContractQuota).not.toHaveBeenCalled();
    });

    it('trong hạn + familyConfirmedArrivalAt != null -> đặt doctorCompletedAt, chuyển COMPLETED và gửi ENCOUNTER_COMPLETED', async () => {
      (mockSession.findEncounter as jest.Mock).mockResolvedValueOnce(
        baseHomeVisit,
      );

      const res = await (service as any).completeEncounter(
        doctorActor,
        'encounter-1',
        {},
      );

      expect(mockSession.updateEncounter).toHaveBeenCalledWith(
        'encounter-1',
        expect.objectContaining({
          doctorCompletedAt: expect.any(Date),
          encounterStatus: EncounterStatus.COMPLETED,
        }),
      );
      expect(mockSession.createNotification).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'ENCOUNTER_COMPLETED',
          referenceId: 'encounter-1',
        }),
      );
      expect(res.encounterStatus).toBe(EncounterStatus.COMPLETED);
      expect(mockSession.decrementContractQuota).not.toHaveBeenCalled();
    });

    it('familyConfirmedArrivalAt == null -> chặn hoàn tất với ARRIVAL_CONFIRMATION_REQUIRED', async () => {
      (mockSession.findEncounter as jest.Mock).mockResolvedValueOnce({
        ...baseHomeVisit,
        encounterStatus: EncounterStatus.CONFIRMED,
        familyConfirmedArrivalAt: null,
      });

      await expect(
        (service as any).completeEncounter(doctorActor, 'encounter-1', {}),
      ).rejects.toMatchObject({
        errorCode: 'ARRIVAL_CONFIRMATION_REQUIRED',
        status: 409,
      });
    });

    it('quá hạn (now > 23:59 ngày khám) mà thiếu lateCompletionReason -> ném BadRequestException; có lý do -> lưu recordOverdueAt và AuditLog', async () => {
      const overdueVisit = {
        ...baseHomeVisit,
        scheduledDate: new Date('2020-01-01T00:00:00.000Z'),
        recordOverdueAt: null,
      };
      (mockSession.findEncounter as jest.Mock).mockResolvedValueOnce(
        overdueVisit,
      );

      await expect(
        (service as any).completeEncounter(doctorActor, 'encounter-1', {
          lateCompletionReason: '   ',
        }),
      ).rejects.toMatchObject({
        errorCode: 'LATE_COMPLETION_REASON_REQUIRED',
        status: HttpStatus.BAD_REQUEST,
        message: 'Vui lòng nhập lý do nộp hồ sơ trễ.',
      });

      (mockSession.findEncounter as jest.Mock).mockResolvedValueOnce(
        overdueVisit,
      );
      await (service as any).completeEncounter(doctorActor, 'encounter-1', {
        lateCompletionReason: 'Mạng yếu khi đi khám vùng xa',
      });

      expect(mockSession.updateEncounter).toHaveBeenCalledWith(
        'encounter-1',
        expect.objectContaining({
          lateCompletionReason: 'Mạng yếu khi đi khám vùng xa',
          recordOverdueAt: expect.any(Date),
          doctorCompletedAt: expect.any(Date),
        }),
      );
      expect(mockSession.createAuditLog).toHaveBeenCalledWith(
        doctorActor.id,
        'COMPLETE_HOME_VISIT_ENCOUNTER',
        'encounter-1',
      );
    });

    it('Task 6: updateParticipantAttendance hỗ trợ PLANNED/ABSENT + absenceReason và chặn ca kết thúc/khóa hoặc đã finalized', async () => {
      const { plainToInstance } = await import('class-transformer');
      const { validate } = await import('class-validator');
      const { UpdateParticipantAttendanceDto } = (await import(
        '../dtos/update-participant-attendance.dto' as string
      )) as typeof import('../dtos/update-participant-attendance.dto');

      const examinedDto = plainToInstance(UpdateParticipantAttendanceDto, {
        attendanceStatus: 'EXAMINED',
      });
      expect((await validate(examinedDto)).length).toBeGreaterThan(0);

      const presentDto = plainToInstance(UpdateParticipantAttendanceDto, {
        attendanceStatus: 'PRESENT',
      });
      expect((await validate(presentDto)).length).toBe(0);

      const missingReasonDto = plainToInstance(UpdateParticipantAttendanceDto, {
        attendanceStatus: 'ABSENT',
      });
      const reasonErrs = await validate(missingReasonDto);
      expect(reasonErrs.some((e) => e.property === 'absenceReason')).toBe(true);

      (mockSession as any).upsertParticipantAttendance = jest
        .fn()
        .mockResolvedValue({
          encounterId: 'encounter-1',
          patientId: 'patient-1',
          attendanceStatus: 'ABSENT',
          absenceReason: 'Đi công tác',
        });
      (mockSession.findEncounter as jest.Mock).mockResolvedValueOnce({
        ...baseHomeVisit,
        participants: [
          { id: 'part-1', patientId: 'patient-1', attendanceStatus: 'PLANNED' },
        ],
        clinicalEmrs: [],
      });

      await (service as any).updateParticipantAttendance(
        doctorActor,
        'encounter-1',
        'patient-1',
        { attendanceStatus: 'ABSENT', absenceReason: 'Đi công tác' },
      );

      expect(
        (mockSession as any).upsertParticipantAttendance,
      ).toHaveBeenCalledWith(
        'encounter-1',
        'patient-1',
        'ABSENT',
        'Đi công tác',
      );

      (mockSession.findEncounter as jest.Mock).mockResolvedValueOnce({
        ...baseHomeVisit,
        participants: [
          { id: 'part-1', patientId: 'patient-1', attendanceStatus: 'ABSENT' },
        ],
        clinicalEmrs: [],
      });
      await (service as any).updateParticipantAttendance(
        doctorActor,
        'encounter-1',
        'patient-1',
        { attendanceStatus: 'PLANNED' },
      );
      expect(
        (mockSession as any).upsertParticipantAttendance,
      ).toHaveBeenLastCalledWith('encounter-1', 'patient-1', 'PLANNED', null);

      (mockSession.findEncounter as jest.Mock).mockResolvedValueOnce({
        ...baseHomeVisit,
        participants: [
          { id: 'part-1', patientId: 'patient-1', attendanceStatus: 'PLANNED' },
        ],
        clinicalEmrs: [],
      });
      await (service as any).updateParticipantAttendance(
        doctorActor,
        'encounter-1',
        'patient-1',
        { attendanceStatus: 'PRESENT' },
      );
      expect(
        (mockSession as any).upsertParticipantAttendance,
      ).toHaveBeenLastCalledWith('encounter-1', 'patient-1', 'PRESENT', null);

      (mockSession.findEncounter as jest.Mock).mockResolvedValueOnce({
        ...baseHomeVisit,
        encounterStatus: EncounterStatus.COMPLETED,
        clinicalEmrs: [],
      });
      await expect(
        (service as any).updateParticipantAttendance(
          doctorActor,
          'encounter-1',
          'patient-1',
          { attendanceStatus: 'ABSENT', absenceReason: 'Đi công tác' },
        ),
      ).rejects.toMatchObject({
        errorCode: 'VISIT_RECORD_LOCKED',
        status: HttpStatus.CONFLICT,
      });

      (mockSession.findEncounter as jest.Mock).mockResolvedValueOnce({
        ...baseHomeVisit,
        clinicalEmrs: [
          { id: 'emr-1', patientId: 'patient-1', isFinalized: true },
        ],
      });

      await expect(
        (service as any).updateParticipantAttendance(
          doctorActor,
          'encounter-1',
          'patient-1',
          { attendanceStatus: 'ABSENT', absenceReason: 'Đi công tác' },
        ),
      ).rejects.toMatchObject({
        errorCode: 'VISIT_RECORD_LOCKED',
        status: HttpStatus.CONFLICT,
      });

      (mockSession.findEncounter as jest.Mock).mockResolvedValueOnce({
        ...baseHomeVisit,
        participants: [
          {
            id: 'part-1',
            patientId: 'patient-1',
            attendanceStatus: 'EXAMINED',
          },
        ],
        clinicalEmrs: [],
      });

      await expect(
        (service as any).updateParticipantAttendance(
          doctorActor,
          'encounter-1',
          'patient-1',
          { attendanceStatus: 'PRESENT' },
        ),
      ).rejects.toMatchObject({
        errorCode: 'VISIT_RECORD_LOCKED',
        status: HttpStatus.CONFLICT,
      });
    });

    it('R9: chặn completeEncounter với BaseApiException VISIT_RECORD_LOCKED khi ca đã COMPLETED hoặc DISPUTED/NO_SHOW/CANCELLED', async () => {
      for (const status of [
        EncounterStatus.COMPLETED,
        EncounterStatus.CANCELLED,
        EncounterStatus.NO_SHOW,
        (EncounterStatus as any).DISPUTED,
      ]) {
        (mockSession.findEncounter as jest.Mock).mockResolvedValueOnce({
          ...baseHomeVisit,
          encounterStatus: status,
        });

        await expect(
          (service as any).completeEncounter(doctorActor, 'encounter-1', {}),
        ).rejects.toMatchObject({
          errorCode: 'VISIT_RECORD_LOCKED',
          status: HttpStatus.CONFLICT,
        });
      }
    });
  });

  describe('EncountersServiceImpl.getEncounterDetail (No implicit SELF injection)', () => {
    it('mở chi tiết buổi khám của gói đăng ký hộ (chỉ gồm Bố và Mẹ, không có SELF) giữ nguyên danh sách thành viên và không tự chèn SELF', async () => {
      const proxyMembers = [
        {
          id: 'cm-father',
          contractId: 'contract-2',
          patientId: 'patient-father',
          patient: {
            id: 'patient-father',
            fullName: 'Nguyễn Văn Bố',
            relationshipToHead: 'FATHER',
          },
        },
        {
          id: 'cm-mother',
          contractId: 'contract-2',
          patientId: 'patient-mother',
          patient: {
            id: 'patient-mother',
            fullName: 'Trần Thị Mẹ',
            relationshipToHead: 'MOTHER',
          },
        },
      ];
      (mockSession.findEncounter as jest.Mock).mockResolvedValueOnce({
        ...sampleEncounter,
        contract: {
          ...sampleEncounter.contract,
          id: 'contract-2',
          memberCount: 2,
          members: proxyMembers,
        },
        participants: [
          {
            patientId: 'patient-father',
            patient: { id: 'patient-father', fullName: 'Nguyễn Văn Bố' },
          },
          {
            patientId: 'patient-mother',
            patient: { id: 'patient-mother', fullName: 'Trần Thị Mẹ' },
          },
        ],
      });

      const result = await service.getEncounterDetail(
        doctorActor,
        'encounter-1',
      );

      expect(result.contract.members).toEqual(proxyMembers);
      expect(
        result.contract.members.some(
          (m) => m.patient?.relationshipToHead === 'SELF',
        ),
      ).toBe(false);
    });

    it('ném ForbiddenException khi bác sĩ không phụ trách gọi getEncounterDetail', async () => {
      (mockSession.findDoctorByUserId as jest.Mock).mockResolvedValueOnce({
        id: 'doctor-other',
        facilityId: 'facility-1',
      });
      (mockSession.findEncounter as jest.Mock).mockResolvedValueOnce({
        ...sampleEncounter,
        contract: {
          ...sampleEncounter.contract,
          members: [],
        },
      });

      await expect(
        service.getEncounterDetail(doctorActor, 'encounter-1'),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  describe('doctorReview isolation (X-case 6B)', () => {
    it('ENCOUNTER_INCLUDE KHÔNG chứa doctorReview; FAMILY_ENCOUNTER_INCLUDE chứa select doctorReview', () => {
      const repoModule = encountersRepoInterface as Record<string, unknown>;
      const baseInclude = repoModule.ENCOUNTER_INCLUDE as Record<
        string,
        unknown
      >;
      const familyInclude = repoModule.FAMILY_ENCOUNTER_INCLUDE as
        Record<string, unknown> | undefined;

      expect(baseInclude).toBeDefined();
      expect('doctorReview' in baseInclude).toBe(false);
      expect(familyInclude).toBeDefined();
      expect(familyInclude?.doctorReview).toEqual({
        select: {
          id: true,
          ratingStars: true,
          reviewComment: true,
          createdAt: true,
        },
      });
      // Gia đình chỉ nhận lời dặn đã chia sẻ, không nhận bản nháp.
      expect(familyInclude?.consultNotes).toEqual({
        where: { sharedAt: { not: null } },
        select: { patientId: true, sharedAt: true },
      });
    });

    it('getFamilyTimetable truyền { includeDoctorReview: true } và trả về doctorReview', async () => {
      const review = {
        id: 'rev-1',
        ratingStars: 5,
        reviewComment: 'Bác sĩ rất tận tâm',
        createdAt: new Date('2026-11-28T10:00:00.000Z'),
      };
      (mockSession.findEncounters as jest.Mock).mockResolvedValueOnce([
        [{ ...sampleEncounter, doctorReview: review }],
        1,
      ]);

      const res = await service.getFamilyTimetable(familyActor, {
        page: 1,
        pageSize: 20,
      });

      expect(mockSession.findEncounters).toHaveBeenCalledWith(
        expect.anything(),
        0,
        20,
        { includeDoctorReview: true },
      );
      expect((res.data[0] as any).doctorReview).toEqual(review);
    });

    it('getDoctorTimetable KHÔNG bật includeDoctorReview và không trả doctorReview', async () => {
      (mockSession.findEncounters as jest.Mock).mockResolvedValueOnce([
        [sampleEncounter],
        1,
      ]);

      const res = await service.getDoctorTimetable(doctorActor, {
        page: 1,
        pageSize: 20,
      });

      const calls = (mockSession.findEncounters as jest.Mock).mock.calls;
      const lastCallOptions = calls[calls.length - 1]?.[3];
      expect(lastCallOptions?.includeDoctorReview).not.toBe(true);
      expect((res.data[0] as any).doctorReview).toBeUndefined();
    });

    it('getEncounterDetail ẩn doctorReview với DOCTOR và bật includeDoctorReview cho FAMILY_REP', async () => {
      const leakedReview = {
        id: 'rev-secret',
        ratingStars: 2,
        reviewComment: 'Ẩn với bác sĩ',
        createdAt: new Date('2026-11-28T10:00:00.000Z'),
      };
      (mockSession.findEncounter as jest.Mock).mockResolvedValueOnce({
        ...sampleEncounter,
        doctorReview: leakedReview,
      });

      const docDetail = await service.getEncounterDetail(
        doctorActor,
        'encounter-1',
      );
      expect(mockSession.findEncounter).toHaveBeenCalledWith('encounter-1', {
        includeDoctorReview: false,
      });
      expect((docDetail as any).doctorReview).toBeUndefined();

      (mockSession.findEncounter as jest.Mock).mockResolvedValueOnce({
        ...sampleEncounter,
        doctorReview: leakedReview,
      });

      const famDetail = await service.getEncounterDetail(
        familyActor,
        'encounter-1',
      );
      expect(mockSession.findEncounter).toHaveBeenCalledWith('encounter-1', {
        includeDoctorReview: true,
      });
      expect((famDetail as any).doctorReview).toEqual(leakedReview);
    });
  });

  describe('PENDING_ACTIVATION mutation locks', () => {
    const pendingActivationEncounter = {
      ...sampleEncounter,
      encounterStatus: EncounterStatus.CONFIRMED,
      scheduledDate: new Date('2099-05-10T00:00:00.000Z'),
      scheduledTime: new Date('1970-01-01T08:00:00.000Z'),
      slotWindow: 'MORNING',
      needsReschedule: false,
      contract: {
        ...sampleEncounter.contract,
        contractStatus: 'PENDING_ACTIVATION',
        startDate: new Date('2099-05-01T00:00:00.000Z'),
        endDate: new Date('2099-08-01T00:00:00.000Z'),
      },
    };

    it('chặn FAMILY_REP requestReschedule khi contractStatus === PENDING_ACTIVATION và needsReschedule !== true', async () => {
      (mockSession.findEncounter as jest.Mock).mockResolvedValueOnce(
        pendingActivationEncounter,
      );

      await expect(
        service.requestReschedule(familyActor, 'encounter-1', {
          proposedDate: '2099-05-12',
          proposedTime: '08:00',
          reason: 'Bận việc gia đình',
        }),
      ).rejects.toThrow(ConflictException);
    });

    it('cho phép FAMILY_REP requestReschedule khi contractStatus === PENDING_ACTIVATION và needsReschedule === true', async () => {
      (mockSession.findEncounter as jest.Mock).mockResolvedValueOnce({
        ...pendingActivationEncounter,
        needsReschedule: true,
      });

      const result = await service.requestReschedule(
        familyActor,
        'encounter-1',
        {
          proposedDate: '2099-05-12',
          proposedTime: '08:00',
          reason: 'Dời lịch do đổi bác sĩ',
        },
      );

      expect(result).toBeDefined();
    });

    it('chặn FAMILY_REP cancelEncounter khi contractStatus === PENDING_ACTIVATION', async () => {
      (mockSession.findEncounter as jest.Mock).mockResolvedValueOnce(
        pendingActivationEncounter,
      );

      await expect(
        service.cancelEncounter(familyActor, 'encounter-1', 'Hủy buổi khám'),
      ).rejects.toThrow(ConflictException);
    });

    it('chặn cancelEncounter khi encounterType === HOME_VISIT', async () => {
      (mockSession.findEncounter as jest.Mock).mockResolvedValueOnce({
        ...sampleEncounter,
        encounterType: EncounterType.HOME_VISIT,
        encounterStatus: EncounterStatus.CONFIRMED,
        contract: {
          ...sampleEncounter.contract,
          contractStatus: 'ACTIVE',
        },
      });

      await expect(
        service.cancelEncounter(familyActor, 'encounter-1', 'Hủy buổi khám'),
      ).rejects.toThrow(ConflictException);
    });

    it('chặn confirmArrival khi contractStatus !== ACTIVE', async () => {
      (mockSession.findEncounter as jest.Mock).mockResolvedValueOnce({
        ...pendingActivationEncounter,
        scheduledDate: new Date('2020-01-01T00:00:00.000Z'),
      });

      await expect(
        service.confirmArrival(familyActor, 'encounter-1'),
      ).rejects.toThrow(ConflictException);
    });
  });

  describe('includeChildRenewals for PENDING_ACTIVATION', () => {
    it('getFamilyTimetable gộp hợp đồng con PENDING_ACTIVATION khi includeChildRenewals=true', async () => {
      const findManyMock = jest.fn().mockResolvedValueOnce([{ id: 'renewal-1' }]);
      (mockSession as any).tx = {
        medicalContract: { findMany: findManyMock },
      };
      (mockSession.findEncounters as jest.Mock).mockResolvedValueOnce([[], 0]);

      try {
        await service.getFamilyTimetable(familyActor, {
          contractId: 'active-1',
          includeChildRenewals: true,
        } as any);

        expect(findManyMock).toHaveBeenCalledWith({
          where: {
            upgradedFromId: 'active-1',
            contractStatus: 'PENDING_ACTIVATION',
            familyUnit: { representativeUserId: familyActor.id },
          },
          select: { id: true },
        });
        expect(mockSession.findEncounters).toHaveBeenCalledWith(
          expect.objectContaining({
            contractId: { in: ['active-1', 'renewal-1'] },
          }),
          0,
          20,
          { includeDoctorReview: true },
        );
      } finally {
        delete (mockSession as any).tx;
      }
    });

    it('getFamilyTimetable giữ nguyên contractId đơn khi includeChildRenewals=false', async () => {
      const findManyMock = jest.fn();
      (mockSession as any).tx = {
        medicalContract: { findMany: findManyMock },
      };
      (mockSession.findEncounters as jest.Mock).mockResolvedValueOnce([[], 0]);

      try {
        await service.getFamilyTimetable(familyActor, {
          contractId: 'active-1',
          includeChildRenewals: false,
        } as any);

        expect(findManyMock).not.toHaveBeenCalled();
        expect(mockSession.findEncounters).toHaveBeenCalledWith(
          expect.objectContaining({
            contractId: 'active-1',
          }),
          0,
          20,
          { includeDoctorReview: true },
        );
      } finally {
        delete (mockSession as any).tx;
      }
    });

    it('getPendingRescheduleRequests gộp hợp đồng con PENDING_ACTIVATION khi includeChildRenewals=true', async () => {
      const findManyMock = jest.fn().mockResolvedValueOnce([{ id: 'renewal-1' }]);
      (mockSession as any).tx = {
        medicalContract: { findMany: findManyMock },
        encounterRescheduleRequest: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
      };
      (mockSession.findPendingRescheduleRequests as jest.Mock).mockResolvedValueOnce([]);

      try {
        await (service as any).getPendingRescheduleRequests(
          familyActor,
          'active-1',
          true,
        );

        expect(mockSession.findPendingRescheduleRequests).toHaveBeenCalledWith(
          expect.objectContaining({
            encounter: expect.objectContaining({
              contractId: { in: ['active-1', 'renewal-1'] },
            }),
          }),
        );
      } finally {
        delete (mockSession as any).tx;
      }
    });

    it('không lỗi khi session mock không có tx', async () => {
      delete (mockSession as any).tx;
      (mockSession.findEncounters as jest.Mock).mockResolvedValueOnce([[], 0]);

      await service.getFamilyTimetable(familyActor, {
        contractId: 'active-1',
        includeChildRenewals: true,
      } as any);

      expect(mockSession.findEncounters).toHaveBeenCalledWith(
        expect.objectContaining({
          contractId: 'active-1',
        }),
        0,
        20,
        { includeDoctorReview: true },
      );
    });
  });
});
