import { ForbiddenException } from '@nestjs/common';
import { EncounterStatus, EncounterType } from '@prisma/client';
import { TelehealthErrorCode } from '../../../core/constants/error-codes.constant';
import { BaseApiException } from '../../../core/exceptions/api.exception';
import { StorageService } from '../../../core/services/storage.service';
import { ITelehealthRepository } from '../repositories/interfaces/telehealth.repository.interface';
import { LivekitClientService } from '../services/livekit-client.service';
import { TelehealthService } from '../services/telehealth.service';

const doctorActor = { id: 'doc-user-1', role: 'DOCTOR' };
const familyActor = {
  id: 'fam-user-1',
  role: 'FAMILY_REP',
  familyUnitId: 'family-1',
};

function toVnDateAndTime(utcMs: number) {
  const vn = new Date(utcMs + 7 * 60 * 60 * 1000);
  const date = new Date(`${vn.toISOString().slice(0, 10)}T00:00:00.000Z`);
  const time = new Date(`1970-01-01T${vn.toISOString().slice(11, 19)}.000Z`);
  return { date, time };
}

function buildEncounter(overrides: Record<string, unknown> = {}) {
  return {
    id: 'enc-1',
    contractId: 'contract-1',
    encounterType: EncounterType.TELEHEALTH,
    encounterStatus: EncounterStatus.IN_PROGRESS,
    scheduledDate: null,
    scheduledTime: null,
    contract: {
      contractStatus: 'ACTIVE',
      familyUnit: {
        id: 'family-1',
        representativeUserId: 'fam-user-1',
        representativeUser: { id: 'fam-user-1', fullName: 'Nguyễn Thị Lan' },
      },
    },
    doctor: { userId: 'doc-user-1', user: { fullName: 'Trần Minh' } },
    participants: [
      {
        patient: {
          id: 'patient-1',
          fullName: 'Nguyễn Văn Bố',
          familyId: 'family-1',
          dateOfBirth: null,
          gender: 'MALE',
          relationshipToHead: 'SELF',
        },
      },
    ],
    telehealthSession: {
      id: 'sess-1',
      roomSid: 'telehealth-enc-1',
      startedAt: new Date(Date.now() - 10 * 60 * 1000),
      endedAt: null,
    },
    ...overrides,
  } as any;
}

function buildNoteRecord(overrides: Record<string, unknown> = {}) {
  return {
    id: 'note-1',
    encounterId: 'enc-1',
    patientId: 'patient-1',
    authorUserId: 'doc-user-1',
    conditionSummary: 'Viêm họng cấp',
    medicationAdvice: 'Paracetamol 500mg khi sốt > 38.5°C',
    dietAdvice: 'Uống nhiều nước ấm',
    exerciseAdvice: null,
    warningSigns: 'Khó thở, sốt cao kéo dài',
    followUpAdvice: null,
    sharedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    patient: {
      id: 'patient-1',
      fullName: 'Nguyễn Văn Bố',
      relationshipToHead: 'SELF',
    },
    encounter: {
      id: 'enc-1',
      scheduledDate: new Date('2026-12-04T00:00:00Z'),
      doctor: { id: 'doctor-1', user: { fullName: 'Trần Minh' } },
    },
    ...overrides,
  } as any;
}

describe('TelehealthService - phòng Video, ghi chú bác sĩ & hoàn tất ca', () => {
  let service: TelehealthService;
  let repo: jest.Mocked<ITelehealthRepository>;
  let livekit: jest.Mocked<LivekitClientService>;

  beforeEach(() => {
    repo = {
      findEncounterForTelehealth: jest.fn(),
      upsertSessionAndStartEncounter: jest.fn(),
      updateSessionTelemetry: jest.fn(),
      endSessionIdempotent: jest.fn(),
      findSessionByRoomSid: jest.fn(),
      findStaleInProgressTelehealthIds: jest.fn(),
      ensureSessionStartedByRoomSid: jest.fn(),
      listMessages: jest.fn(),
      createMessage: jest.fn(),
      findMessageById: jest.fn(),
      listConsultNotes: jest.fn().mockResolvedValue([]),
      upsertConsultNote: jest.fn(),
      shareConsultNotes: jest.fn().mockResolvedValue(0),
      listSharedConsultNotesForFamily: jest.fn().mockResolvedValue([]),
      findContractMemberPatients: jest.fn().mockResolvedValue([
        {
          id: 'patient-2',
          fullName: 'Nguyễn Thị Con',
          familyId: 'family-1',
          dateOfBirth: null,
          gender: 'FEMALE',
          relationshipToHead: 'CHILD',
        },
      ]),
      completeTelehealthEncounter: jest
        .fn()
        .mockResolvedValue({ id: 'enc-1', encounterStatus: 'COMPLETED' }),
      getClinicalSnapshotForPatients: jest.fn().mockResolvedValue([]),
      createNotification: jest.fn().mockResolvedValue(undefined),
    };
    livekit = {
      createParticipantToken: jest.fn().mockResolvedValue('jwt'),
      getPublicUrl: jest.fn().mockReturnValue('wss://rtc.example'),
      sendRoomData: jest.fn().mockResolvedValue(undefined),
      deleteRoom: jest.fn().mockResolvedValue(undefined),
      receiveWebhook: jest.fn(),
    } as any;
    service = new TelehealthService(repo, livekit, {} as StorageService);
  });

  afterEach(() => {
    delete process.env.TELEHEALTH_JOIN_EARLY_MINUTES;
    delete process.env.TELEHEALTH_JOIN_LATE_MINUTES;
  });

  describe('Blocker 1 — không tạo phiên song song khi đọc chat', () => {
    it('listMessages trả [] và KHÔNG tạo phiên khi chưa ai vào phòng', async () => {
      repo.findEncounterForTelehealth.mockResolvedValue(
        buildEncounter({
          encounterStatus: EncounterStatus.CONFIRMED,
          telehealthSession: null,
        }),
      );

      await expect(service.listMessages('enc-1', familyActor)).resolves.toEqual(
        [],
      );
      expect(repo.upsertSessionAndStartEncounter).not.toHaveBeenCalled();
    });
  });

  describe('Blocker 3 — cửa sổ vào phòng cấu hình được', () => {
    it('báo rõ giờ mở phòng khi vào quá sớm', async () => {
      const { date, time } = toVnDateAndTime(Date.now() + 3 * 60 * 60 * 1000);
      repo.findEncounterForTelehealth.mockResolvedValue(
        buildEncounter({
          encounterStatus: EncounterStatus.CONFIRMED,
          scheduledDate: date,
          scheduledTime: time,
          telehealthSession: null,
        }),
      );

      const err = await service
        .issueSessionToken('enc-1', familyActor)
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(BaseApiException);
      expect((err as BaseApiException).errorCode).toBe(
        TelehealthErrorCode.TELEHEALTH_ROOM_NOT_OPEN_YET,
      );
      expect((err as BaseApiException).getStatus()).toBe(409);
    });

    it('bác sĩ mở sớm khi tăng TELEHEALTH_JOIN_EARLY_MINUTES (chế độ demo) và thông báo mời gia đình', async () => {
      process.env.TELEHEALTH_JOIN_EARLY_MINUTES = '600';
      const { date, time } = toVnDateAndTime(Date.now() + 3 * 60 * 60 * 1000);
      repo.findEncounterForTelehealth.mockResolvedValue(
        buildEncounter({
          encounterStatus: EncounterStatus.CONFIRMED,
          scheduledDate: date,
          scheduledTime: time,
          telehealthSession: null,
        }),
      );
      repo.upsertSessionAndStartEncounter.mockResolvedValue({
        id: 'sess-1',
      } as any);

      const res = await service.issueSessionToken('enc-1', doctorActor);
      expect(res.token).toBe('jwt');
      expect(livekit.createParticipantToken).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'BS. Trần Minh' }),
      );
      expect(repo.createNotification).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'TELEHEALTH_ROOM_OPENED' }),
      );
    });

    it('từ chối khi đã quá thời gian cho phép vào trễ', async () => {
      const { date, time } = toVnDateAndTime(Date.now() - 5 * 60 * 60 * 1000);
      repo.findEncounterForTelehealth.mockResolvedValue(
        buildEncounter({
          encounterStatus: EncounterStatus.CONFIRMED,
          scheduledDate: date,
          scheduledTime: time,
        }),
      );

      const err = await service
        .issueSessionToken('enc-1', doctorActor)
        .catch((e: unknown) => e);
      expect((err as BaseApiException).errorCode).toBe(
        TelehealthErrorCode.TELEHEALTH_ROOM_JOIN_WINDOW_CLOSED,
      );
    });
  });

  describe('Ghi chú tư vấn của bác sĩ', () => {
    it('bác sĩ lưu ghi chú cho thành viên thuộc hợp đồng', async () => {
      repo.findEncounterForTelehealth.mockResolvedValue(buildEncounter());
      repo.upsertConsultNote.mockResolvedValue(buildNoteRecord());

      const view = await service.upsertConsultNote('enc-1', doctorActor, {
        patientId: 'patient-1',
        conditionSummary: 'Viêm họng cấp',
        medicationAdvice: 'Paracetamol 500mg khi sốt > 38.5°C',
        exerciseAdvice: '',
      });

      expect(repo.upsertConsultNote).toHaveBeenCalledWith(
        expect.objectContaining({
          encounterId: 'enc-1',
          patientId: 'patient-1',
          authorUserId: 'doc-user-1',
          share: false,
          content: {
            conditionSummary: 'Viêm họng cấp',
            medicationAdvice: 'Paracetamol 500mg khi sốt > 38.5°C',
            exerciseAdvice: null,
          },
        }),
      );
      expect(view.patientName).toBe('Nguyễn Văn Bố');
      expect(view.doctorName).toBe('Trần Minh');
    });

    it('"Gửi ngay cho gia đình" lần đầu → báo vào chuông của gia đình (kể cả khi họ không ở trong phòng)', async () => {
      repo.findEncounterForTelehealth.mockResolvedValue(buildEncounter());
      repo.upsertConsultNote.mockResolvedValue(
        buildNoteRecord({ sharedAt: new Date() }),
      );

      await service.upsertConsultNote('enc-1', doctorActor, {
        patientId: 'patient-1',
        conditionSummary: 'Viêm họng cấp',
        share: true,
      });

      expect(livekit.sendRoomData).toHaveBeenCalledWith(
        'telehealth-enc-1',
        expect.objectContaining({ type: 'CONSULT_NOTE_SHARED' }),
      );
      expect(repo.createNotification).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 'fam-user-1',
          type: 'TELEHEALTH_CONSULT_NOTE_SHARED',
          referenceId: 'enc-1',
          title: 'Bác sĩ đã gửi lời dặn cho Nguyễn Văn Bố',
        }),
      );
    });

    it('cập nhật lại ghi chú đã gửi KHÔNG báo trùng vào chuông', async () => {
      repo.findEncounterForTelehealth.mockResolvedValue(buildEncounter());
      repo.listConsultNotes.mockResolvedValue([
        buildNoteRecord({ sharedAt: new Date(Date.now() - 60_000) }),
      ]);
      repo.upsertConsultNote.mockResolvedValue(
        buildNoteRecord({ sharedAt: new Date() }),
      );

      await service.upsertConsultNote('enc-1', doctorActor, {
        patientId: 'patient-1',
        conditionSummary: 'Viêm họng cấp — đã đỡ sốt',
        share: true,
      });

      expect(repo.createNotification).not.toHaveBeenCalled();
    });

    it('lưu nháp (không chia sẻ) không báo cho gia đình', async () => {
      repo.findEncounterForTelehealth.mockResolvedValue(buildEncounter());
      repo.upsertConsultNote.mockResolvedValue(buildNoteRecord());

      await service.upsertConsultNote('enc-1', doctorActor, {
        patientId: 'patient-1',
        conditionSummary: 'Viêm họng cấp',
      });

      expect(repo.createNotification).not.toHaveBeenCalled();
    });

    it('cho phép ghi chú cho thành viên khác trong hợp đồng (không chỉ người tham gia)', async () => {
      repo.findEncounterForTelehealth.mockResolvedValue(buildEncounter());
      repo.upsertConsultNote.mockResolvedValue(
        buildNoteRecord({ patientId: 'patient-2' }),
      );

      await service.upsertConsultNote('enc-1', doctorActor, {
        patientId: 'patient-2',
        conditionSummary: 'Ho khan',
      });
      expect(repo.upsertConsultNote).toHaveBeenCalled();
    });

    it('từ chối thành viên không thuộc hợp đồng', async () => {
      repo.findEncounterForTelehealth.mockResolvedValue(buildEncounter());

      const err = await service
        .upsertConsultNote('enc-1', doctorActor, {
          patientId: 'patient-outsider',
          conditionSummary: 'x',
        })
        .catch((e: unknown) => e);
      expect((err as BaseApiException).errorCode).toBe(
        TelehealthErrorCode.TELEHEALTH_NOTE_PATIENT_INVALID,
      );
      expect(repo.upsertConsultNote).not.toHaveBeenCalled();
    });

    it('gia đình không được sửa ghi chú', async () => {
      await expect(
        service.upsertConsultNote('enc-1', familyActor, {
          patientId: 'patient-1',
          conditionSummary: 'x',
        }),
      ).rejects.toThrow(ForbiddenException);
    });

    it('không cho chia sẻ ghi chú khi chưa có tình trạng ghi nhận', async () => {
      repo.findEncounterForTelehealth.mockResolvedValue(buildEncounter());

      const err = await service
        .upsertConsultNote('enc-1', doctorActor, {
          patientId: 'patient-1',
          dietAdvice: 'Ăn nhạt',
          share: true,
        })
        .catch((e: unknown) => e);
      expect((err as BaseApiException).errorCode).toBe(
        TelehealthErrorCode.TELEHEALTH_NOTE_EMPTY,
      );
    });

    it('khóa ghi chú khi ca đã COMPLETED', async () => {
      repo.findEncounterForTelehealth.mockResolvedValue(
        buildEncounter({ encounterStatus: EncounterStatus.COMPLETED }),
      );

      const err = await service
        .upsertConsultNote('enc-1', doctorActor, {
          patientId: 'patient-1',
          conditionSummary: 'x',
        })
        .catch((e: unknown) => e);
      expect((err as BaseApiException).errorCode).toBe(
        TelehealthErrorCode.TELEHEALTH_NOTE_LOCKED,
      );
    });

    it('gia đình chỉ thấy ghi chú đã được chia sẻ', async () => {
      repo.findEncounterForTelehealth.mockResolvedValue(buildEncounter());
      repo.listConsultNotes.mockResolvedValue([
        buildNoteRecord({ id: 'draft', sharedAt: null }),
        buildNoteRecord({ id: 'shared', sharedAt: new Date() }),
      ]);

      const familyView = await service.listConsultNotes('enc-1', familyActor);
      const doctorView = await service.listConsultNotes('enc-1', doctorActor);
      expect(familyView.map((n) => n.id)).toEqual(['shared']);
      expect(doctorView).toHaveLength(2);
    });

    it('lời dặn của gia đình được lọc theo family của người đăng nhập', async () => {
      repo.listSharedConsultNotesForFamily.mockResolvedValue([
        buildNoteRecord({ sharedAt: new Date() }),
      ]);

      const notes = await service.listFamilyConsultNotes(familyActor, {
        patientId: 'patient-1',
      });
      expect(repo.listSharedConsultNotesForFamily).toHaveBeenCalledWith({
        familyId: 'family-1',
        patientId: 'patient-1',
        encounterId: undefined,
        take: 100,
      });
      expect(notes[0].medicationAdvice).toContain('Paracetamol');
    });

    it('lời dặn của gia đình lọc theo contractId khi được truyền vào', async () => {
      repo.listSharedConsultNotesForFamily.mockResolvedValue([
        buildNoteRecord({ sharedAt: new Date() }),
      ]);

      await service.listFamilyConsultNotes(familyActor, {
        contractId: 'contract-b',
      });
      expect(repo.listSharedConsultNotesForFamily).toHaveBeenCalledWith({
        familyId: 'family-1',
        patientId: undefined,
        encounterId: undefined,
        contractId: 'contract-b',
        take: 100,
      });
    });
  });

  describe('Kết thúc & hoàn tất ca Video', () => {
    it('kết thúc phiên tự chia sẻ ghi chú và thông báo cho gia đình', async () => {
      repo.findEncounterForTelehealth.mockResolvedValue(buildEncounter());
      repo.endSessionIdempotent.mockResolvedValue({ id: 'sess-1' } as any);
      repo.shareConsultNotes.mockResolvedValue(2);

      await service.endSession('enc-1', doctorActor);

      expect(livekit.sendRoomData).toHaveBeenCalledWith(
        'telehealth-enc-1',
        expect.objectContaining({ type: 'SESSION_ENDED' }),
      );
      expect(repo.shareConsultNotes).toHaveBeenCalledWith(
        'enc-1',
        expect.any(Date),
      );
      expect(repo.createNotification).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 'fam-user-1',
          type: 'TELEHEALTH_CONSULT_NOTE_SHARED',
        }),
      );
    });

    it('hoàn tất WRAP_UP → COMPLETED với thành viên hợp lệ', async () => {
      repo.findEncounterForTelehealth.mockResolvedValue(
        buildEncounter({
          encounterStatus: EncounterStatus.WRAP_UP,
          telehealthSession: {
            id: 'sess-1',
            roomSid: 'telehealth-enc-1',
            endedAt: new Date(),
          },
        }),
      );

      const res = await service.completeEncounter('enc-1', doctorActor, {
        attendedPatientIds: ['patient-1', 'patient-2'],
      });

      expect(repo.completeTelehealthEncounter).toHaveBeenCalledWith(
        expect.objectContaining({
          encounterId: 'enc-1',
          attendedPatientIds: ['patient-1', 'patient-2'],
          notifyUserId: 'fam-user-1',
        }),
      );
      expect(res.encounterStatus).toBe('COMPLETED');
      expect(repo.endSessionIdempotent).not.toHaveBeenCalled();
    });

    it('tự đóng phiên nếu bác sĩ hoàn tất khi phòng vẫn mở', async () => {
      repo.findEncounterForTelehealth.mockResolvedValue(buildEncounter());
      repo.endSessionIdempotent.mockResolvedValue({ id: 'sess-1' } as any);

      await service.completeEncounter('enc-1', doctorActor, {
        attendedPatientIds: ['patient-1'],
      });

      expect(repo.endSessionIdempotent).toHaveBeenCalled();
      expect(repo.completeTelehealthEncounter).toHaveBeenCalled();
    });

    it('từ chối hoàn tất với thành viên ngoài hợp đồng', async () => {
      repo.findEncounterForTelehealth.mockResolvedValue(
        buildEncounter({ encounterStatus: EncounterStatus.WRAP_UP }),
      );

      const err = await service
        .completeEncounter('enc-1', doctorActor, {
          attendedPatientIds: ['patient-outsider'],
        })
        .catch((e: unknown) => e);
      expect((err as BaseApiException).errorCode).toBe(
        TelehealthErrorCode.TELEHEALTH_COMPLETE_MEMBERS_REQUIRED,
      );
      expect(repo.completeTelehealthEncounter).not.toHaveBeenCalled();
    });

    it('từ chối hoàn tất khi ca chưa đến giờ mở phòng hoặc đã hủy', async () => {
      const future = toVnDateAndTime(Date.now() + 2 * 60 * 60 * 1000);
      repo.findEncounterForTelehealth.mockResolvedValue(
        buildEncounter({
          encounterStatus: EncounterStatus.CONFIRMED,
          scheduledDate: future.date,
          scheduledTime: future.time,
        }),
      );

      const err = await service
        .completeEncounter('enc-1', doctorActor, {
          attendedPatientIds: ['patient-1'],
        })
        .catch((e: unknown) => e);
      expect((err as BaseApiException).errorCode).toBe(
        TelehealthErrorCode.TELEHEALTH_COMPLETE_INVALID_STATUS,
      );
    });

    it('cho phép hoàn tất ca CONFIRMED khi đã đến giờ mở phòng (dù Video lỗi)', async () => {
      const past = toVnDateAndTime(Date.now() - 10 * 60 * 1000);
      repo.findEncounterForTelehealth.mockResolvedValue(
        buildEncounter({
          encounterStatus: EncounterStatus.CONFIRMED,
          scheduledDate: past.date,
          scheduledTime: past.time,
          telehealthSession: null,
        }),
      );
      repo.completeTelehealthEncounter.mockResolvedValue({
        id: 'enc-1',
        encounterStatus: 'COMPLETED',
      });
      repo.listConsultNotes.mockResolvedValue([]);

      const res = await service.completeEncounter('enc-1', doctorActor, {
        attendedPatientIds: ['patient-1'],
      });
      expect(res.encounterStatus).toBe('COMPLETED');
      expect(repo.completeTelehealthEncounter).toHaveBeenCalled();
    });
  });

  it('snapshot sức khỏe gia đình ưu tiên thành viên tham gia ca khám', async () => {
    repo.findEncounterForTelehealth.mockResolvedValue(buildEncounter());
    repo.getClinicalSnapshotForPatients.mockResolvedValue([
      {
        id: 'patient-2',
        fullName: 'Nguyễn Thị Con',
        dateOfBirth: null,
        gender: 'FEMALE',
        relationshipToHead: 'CHILD',
        bloodType: null,
        heightCm: null,
        weightKg: null,
        allergies: [],
        chronicConditions: [],
        vitalSigns: [],
      },
      {
        id: 'patient-1',
        fullName: 'Nguyễn Văn Bố',
        dateOfBirth: null,
        gender: 'MALE',
        relationshipToHead: 'SELF',
        bloodType: 'O+',
        heightCm: null,
        weightKg: null,
        allergies: [
          {
            allergenName: 'Penicillin',
            allergenType: 'DRUG',
            severity: 'SEVERE',
          },
        ],
        chronicConditions: [],
        vitalSigns: [],
      },
    ] as any);

    const snap = await service.getFamilyClinicalSnapshot('enc-1', doctorActor);
    expect(snap.members.map((m) => m.patientId)).toEqual([
      'patient-1',
      'patient-2',
    ]);
    expect(snap.members[0].isParticipant).toBe(true);
    expect(snap.members[0].allergies[0].allergenName).toBe('Penicillin');
  });
});
