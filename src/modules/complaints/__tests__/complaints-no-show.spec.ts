import { HttpStatus } from '@nestjs/common';
import { BaseApiException } from '../../../core/exceptions/api.exception';
import { ComplaintsServiceImpl } from '../services/impl/complaints.service.impl';
import type {
  ComplaintsSession,
  IComplaintsRepository,
} from '../repositories/interfaces/complaints.repository.interface';
import type { AuthenticatedUser } from '../../../core/auth/authenticated-request';

describe('ComplaintsServiceImpl (DOCTOR_ABSENT -> DISPUTED)', () => {
  let service: ComplaintsServiceImpl;
  let mockSession: jest.Mocked<ComplaintsSession>;

  const familyActor: AuthenticatedUser = {
    id: 'user-family-1',
    role: 'FAMILY_REP',
    familyUnitId: 'fam-1',
  };

  const doctorActor: AuthenticatedUser = {
    id: 'user-doctor-1',
    role: 'DOCTOR',
    familyUnitId: null,
  };

  const sampleContract: any = {
    id: 'contract-1',
    familyUnit: { representativeUserId: 'user-family-1' },
    facility: { userId: 'user-facility-1' },
    doctor: { userId: 'user-doctor-1' },
  };

  beforeEach(() => {
    mockSession = {
      findContract: jest.fn().mockResolvedValue(sampleContract),
      encounterBelongsToContract: jest.fn().mockResolvedValue(true),
      createComplaint: jest
        .fn()
        .mockResolvedValue({ id: 'complaint-1' } as any),
      findComplaint: jest.fn(),
      listComplaints: jest.fn(),
      updateComplaint: jest.fn(),
      recordComplaintEvent: jest.fn().mockResolvedValue(undefined),
      markEncounterDisputed: jest.fn().mockResolvedValue(undefined),
    } as any;

    const mockRepo: IComplaintsRepository = {
      transaction: jest.fn().mockImplementation((work) => work(mockSession)),
    };
    const mockStorage: any = {
      objectExists: jest.fn().mockResolvedValue(true),
    };

    service = new ComplaintsServiceImpl(mockRepo, mockStorage);
  });

  it('gọi markEncounterDisputed khi FAMILY_REP gửi complaint DOCTOR_ABSENT có encounterId', async () => {
    await service.submitIncidentComplaint(familyActor, {
      contractId: 'contract-1',
      encounterId: 'enc-1',
      category: 'DOCTOR_ABSENT' as any,
      description: 'Bác sĩ không đến khám theo lịch hẹn',
      evidenceKeys: [],
    });

    expect((mockSession as any).markEncounterDisputed).toHaveBeenCalledWith(
      'enc-1',
    );
  });

  it('KHÔNG gọi markEncounterDisputed khi category !== DOCTOR_ABSENT, thiếu encounterId, hoặc actor là DOCTOR', async () => {
    await service.submitIncidentComplaint(familyActor, {
      contractId: 'contract-1',
      encounterId: 'enc-1',
      category: 'OTHER' as any,
      description: 'Phản ánh khác',
      evidenceKeys: [],
    });

    await service.submitIncidentComplaint(familyActor, {
      contractId: 'contract-1',
      category: 'DOCTOR_ABSENT' as any,
      description: 'Thiếu encounterId',
      evidenceKeys: [],
    });

    await service.submitIncidentComplaint(doctorActor, {
      contractId: 'contract-1',
      encounterId: 'enc-1',
      category: 'FAMILY_NO_SHOW' as any,
      description: 'Bác sĩ gửi',
      evidenceKeys: [],
    });

    expect((mockSession as any).markEncounterDisputed).not.toHaveBeenCalled();
  });

  it('R6: chặn DOCTOR_ABSENT cho HOME_VISIT với 409 VISIT_RECORD_LOCKED nếu trạng thái không phải CONFIRMED (CANCELLED/NO_SHOW/DISPUTED/COMPLETED)', async () => {
    for (const status of ['CANCELLED', 'NO_SHOW', 'DISPUTED', 'COMPLETED']) {
      (mockSession as any).findEncounterForNoShowCheck = jest
        .fn()
        .mockResolvedValueOnce({
          id: 'enc-1',
          encounterType: 'HOME_VISIT',
          encounterStatus: status,
          scheduledDate: new Date('2020-01-01T00:00:00.000Z'),
          scheduledTime: new Date('1970-01-01T08:30:00.000Z'),
          slotWindow: 'MORNING',
          familyConfirmedArrivalAt: null,
        });

      let caught: unknown;
      try {
        await service.submitIncidentComplaint(familyActor, {
          contractId: 'contract-1',
          encounterId: 'enc-1',
          category: 'DOCTOR_ABSENT' as any,
          description: 'Bác sĩ không đến khám',
          evidenceKeys: [],
        });
      } catch (e) {
        caught = e;
      }

      expect(caught).toBeInstanceOf(BaseApiException);
      expect(caught).toMatchObject({
        errorCode: 'VISIT_RECORD_LOCKED',
        status: HttpStatus.CONFLICT,
      });
    }
    expect((mockSession as any).markEncounterDisputed).not.toHaveBeenCalled();
  });

  it('R6: cho phép DOCTOR_ABSENT cho HOME_VISIT khi CONFIRMED, chưa xác nhận đến và đã quá giờ kết thúc khung ca', async () => {
    (mockSession as any).findEncounterForNoShowCheck = jest
      .fn()
      .mockResolvedValueOnce({
        id: 'enc-1',
        encounterType: 'HOME_VISIT',
        encounterStatus: 'CONFIRMED',
        scheduledDate: new Date('2020-01-01T00:00:00.000Z'),
        scheduledTime: new Date('1970-01-01T08:30:00.000Z'),
        slotWindow: 'MORNING',
        familyConfirmedArrivalAt: null,
      });

    await service.submitIncidentComplaint(familyActor, {
      contractId: 'contract-1',
      encounterId: 'enc-1',
      category: 'DOCTOR_ABSENT' as any,
      description: 'Bác sĩ không đến khám',
      evidenceKeys: [],
    });

    expect((mockSession as any).markEncounterDisputed).toHaveBeenCalledWith(
      'enc-1',
    );
  });

  it('TELEHEALTH: chặn DOCTOR_ABSENT nếu chưa hết khung mở phòng (400) hoặc bác sĩ đã mở phòng (409), và cho phép sau khi hết khung mà doctorJoinedAt == null', async () => {
    const futureDate = new Date('2099-12-12T00:00:00.000Z');
    (mockSession as any).findEncounterForNoShowCheck = jest
      .fn()
      .mockResolvedValueOnce({
        id: 'enc-vid-open',
        encounterType: 'TELEHEALTH',
        encounterStatus: 'CONFIRMED',
        scheduledDate: futureDate,
        scheduledTime: new Date('1970-01-01T09:00:00.000Z'),
        slotWindow: 'MORNING',
        telehealthSession: { doctorJoinedAt: null },
      });

    let errBeforeEnd: unknown;
    try {
      await service.submitIncidentComplaint(familyActor, {
        contractId: 'contract-1',
        encounterId: 'enc-vid-open',
        category: 'DOCTOR_ABSENT' as any,
        description: 'Chưa hết giờ nhưng báo trước',
      });
    } catch (e) {
      errBeforeEnd = e;
    }
    expect(errBeforeEnd).toMatchObject({
      errorCode: 'DOCTOR_ABSENT_BEFORE_SESSION_END',
      status: HttpStatus.BAD_REQUEST,
    });

    (mockSession as any).findEncounterForNoShowCheck.mockResolvedValueOnce({
      id: 'enc-vid-joined',
      encounterType: 'TELEHEALTH',
      encounterStatus: 'IN_PROGRESS',
      scheduledDate: new Date('2020-01-01T00:00:00.000Z'),
      scheduledTime: new Date('1970-01-01T09:00:00.000Z'),
      slotWindow: 'MORNING',
      telehealthSession: { doctorJoinedAt: new Date('2020-01-01T02:02:00.000Z') },
    });
    let errJoined: unknown;
    try {
      await service.submitIncidentComplaint(familyActor, {
        contractId: 'contract-1',
        encounterId: 'enc-vid-joined',
        category: 'DOCTOR_ABSENT' as any,
        description: 'Bác sĩ có vào phòng nhưng vẫn báo',
      });
    } catch (e) {
      errJoined = e;
    }
    expect(errJoined).toMatchObject({
      errorCode: 'VISIT_RECORD_LOCKED',
      status: HttpStatus.CONFLICT,
    });

    (mockSession as any).findEncounterForNoShowCheck.mockResolvedValueOnce({
      id: 'enc-vid-absent',
      encounterType: 'TELEHEALTH',
      encounterStatus: 'CONFIRMED',
      scheduledDate: new Date('2020-01-01T00:00:00.000Z'),
      scheduledTime: new Date('1970-01-01T09:00:00.000Z'),
      slotWindow: 'MORNING',
      telehealthSession: null,
    });
    await service.submitIncidentComplaint(familyActor, {
      contractId: 'contract-1',
      encounterId: 'enc-vid-absent',
      category: 'DOCTOR_ABSENT' as any,
      description: 'Hết giờ mở phòng mà bác sĩ không vào',
    });
    expect((mockSession as any).markEncounterDisputed).toHaveBeenCalledWith(
      'enc-vid-absent',
    );
  });
});
