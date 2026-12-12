import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { EncounterStatus, EncounterType } from '@prisma/client';
import { StorageService } from '../../../core/services/storage.service';
import { ITelehealthRepository } from '../repositories/interfaces/telehealth.repository.interface';
import { LivekitClientService } from '../services/livekit-client.service';
import { TelehealthService } from '../services/telehealth.service';

describe('TelehealthService - Session Lifecycle', () => {
  let service: TelehealthService;
  let repo: jest.Mocked<ITelehealthRepository>;
  let livekit: jest.Mocked<LivekitClientService>;
  let storage: jest.Mocked<StorageService>;
  let mailer: { sendMail: jest.Mock };

  const baseEncounter = {
    id: 'enc-1',
    encounterType: EncounterType.TELEHEALTH,
    encounterStatus: EncounterStatus.CONFIRMED,
    contract: {
      familyUnit: {
        representativeUserId: 'fam-user-1',
        representativeUser: {
          id: 'fam-user-1',
          fullName: 'Nguyễn Văn A',
          email: 'family@example.com',
        },
      },
    },
    doctor: {
      userId: 'doc-user-1',
      user: { fullName: 'BS. Minh', email: 'doctor@example.com' },
    },
    telehealthSession: null,
  } as any;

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
      findContractMemberPatients: jest.fn().mockResolvedValue([]),
      completeTelehealthEncounter: jest.fn(),
      getClinicalSnapshotForPatients: jest.fn().mockResolvedValue([]),
      createNotification: jest.fn().mockResolvedValue(undefined),
    };
    livekit = {
      createParticipantToken: jest.fn().mockResolvedValue('jwt-token-123'),
      getPublicUrl: jest.fn().mockReturnValue('wss://rtc.famidoc.online'),
      sendRoomData: jest.fn(),
      deleteRoom: jest.fn().mockResolvedValue(undefined),
      receiveWebhook: jest.fn(),
    } as any;
    storage = {
      uploadFile: jest.fn(),
      downloadFile: jest.fn(),
    } as any;
    mailer = {
      sendMail: jest.fn().mockResolvedValue({ messageId: 'msg-1' }),
    };

    service = new TelehealthService(repo, livekit, storage, mailer);
  });

  it('bác sĩ mở cuộc gọi chuyển CONFIRMED -> IN_PROGRESS, tạo thông báo & gửi email mời gia đình', async () => {
    repo.findEncounterForTelehealth.mockResolvedValue(baseEncounter);
    repo.upsertSessionAndStartEncounter.mockResolvedValue({
      id: 'sess-1',
      encounterId: 'enc-1',
      roomSid: 'telehealth-enc-1',
      startedAt: new Date('2026-11-22T08:00:00Z'),
      endedAt: null,
      durationSeconds: 0,
      networkQualityScore: null,
      isFallbackChat: false,
      doctorJoinedAt: new Date('2026-11-22T08:00:00Z'),
      familyJoinedAt: null,
      closedByRole: null,
    });

    const result = await service.issueSessionToken('enc-1', {
      id: 'doc-user-1',
      role: 'DOCTOR',
      fullName: 'BS. Minh',
    });

    expect(result.token).toBe('jwt-token-123');
    expect(result.url).toBe('wss://rtc.famidoc.online');
    expect(result.roomName).toBe('telehealth-enc-1');
    expect(repo.upsertSessionAndStartEncounter).toHaveBeenCalledWith(
      expect.objectContaining({
        encounterId: 'enc-1',
        roomSid: 'telehealth-enc-1',
        shouldStartEncounter: true,
        actorRole: 'DOCTOR',
      }),
    );
    expect(repo.createNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'fam-user-1',
        type: 'TELEHEALTH_ROOM_OPENED',
        referenceId: 'enc-1',
      }),
    );
    expect(mailer.sendMail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'family@example.com',
        subject: expect.stringContaining('Bác sĩ đã mở phòng Tư vấn Video'),
      }),
    );
  });

  it('cho phép FAMILY_REP vào phòng chờ trước khi bác sĩ mở, không tự chuyển ca sang IN_PROGRESS', async () => {
    repo.findEncounterForTelehealth.mockResolvedValue(baseEncounter);
    repo.upsertSessionAndStartEncounter.mockResolvedValue({
      id: 'sess-1',
      encounterId: 'enc-1',
      roomSid: 'telehealth-enc-1',
      startedAt: new Date('2026-11-22T08:00:00Z'),
      endedAt: null,
      durationSeconds: 0,
      networkQualityScore: null,
      isFallbackChat: false,
      doctorJoinedAt: null,
      familyJoinedAt: new Date('2026-11-22T08:00:00Z'),
      closedByRole: null,
    } as any);

    const result = await service.issueSessionToken('enc-1', {
      id: 'fam-user-1',
      role: 'FAMILY_REP',
      fullName: 'Nguyễn Văn A',
    });

    expect(result.roomName).toBe('telehealth-enc-1');
    expect(repo.upsertSessionAndStartEncounter).toHaveBeenCalledWith(
      expect.objectContaining({
        encounterId: 'enc-1',
        shouldStartEncounter: false,
        actorRole: 'FAMILY_REP',
      }),
    );
    // Bác sĩ được nhắc gia đình đang chờ; gia đình không nhận thông báo "phòng đã mở".
    expect(repo.createNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'doc-user-1',
        type: 'TELEHEALTH_FAMILY_WAITING',
        referenceId: 'enc-1',
      }),
    );
    expect(mailer.sendMail).not.toHaveBeenCalled();
  });

  it('cấp token cho FAMILY_REP khi bác sĩ đã mở phòng (IN_PROGRESS)', async () => {
    repo.findEncounterForTelehealth.mockResolvedValue({
      ...baseEncounter,
      encounterStatus: EncounterStatus.IN_PROGRESS,
      telehealthSession: {
        id: 'sess-1',
        encounterId: 'enc-1',
        roomSid: 'telehealth-enc-1',
        doctorJoinedAt: new Date('2026-11-22T08:00:00Z'),
      },
    });
    repo.upsertSessionAndStartEncounter.mockResolvedValue({
      id: 'sess-1',
      encounterId: 'enc-1',
      roomSid: 'telehealth-enc-1',
      startedAt: new Date('2026-11-22T08:00:00Z'),
      endedAt: null,
      durationSeconds: 0,
      networkQualityScore: null,
      isFallbackChat: false,
      doctorJoinedAt: new Date('2026-11-22T08:00:00Z'),
      familyJoinedAt: new Date('2026-11-22T08:01:00Z'),
      closedByRole: null,
    });

    const result = await service.issueSessionToken('enc-1', {
      id: 'fam-user-1',
      role: 'FAMILY_REP',
      fullName: 'Nguyễn Văn A',
    });

    expect(result.token).toBe('jwt-token-123');
    expect(repo.upsertSessionAndStartEncounter).toHaveBeenCalledWith(
      expect.objectContaining({
        encounterId: 'enc-1',
        shouldStartEncounter: false,
        actorRole: 'FAMILY_REP',
      }),
    );
  });

  it('từ chối 404 nếu không tìm thấy encounter', async () => {
    repo.findEncounterForTelehealth.mockResolvedValue(null);
    await expect(
      service.issueSessionToken('missing', {
        id: 'fam-user-1',
        role: 'FAMILY_REP',
      }),
    ).rejects.toThrow(NotFoundException);
  });

  it('từ chối 403 nếu người dùng không thuộc hợp đồng hoặc không phải bác sĩ phụ trách', async () => {
    repo.findEncounterForTelehealth.mockResolvedValue(baseEncounter);
    await expect(
      service.issueSessionToken('enc-1', {
        id: 'other-user',
        role: 'FAMILY_REP',
      }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('từ chối 400 nếu encounter không phải TELEHEALTH', async () => {
    repo.findEncounterForTelehealth.mockResolvedValue({
      ...baseEncounter,
      encounterType: EncounterType.HOME_VISIT,
    });
    await expect(
      service.issueSessionToken('enc-1', { id: 'doc-user-1', role: 'DOCTOR' }),
    ).rejects.toThrow(BadRequestException);
  });

  it('từ chối 409 nếu encounter đã COMPLETED hoặc CANCELLED', async () => {
    repo.findEncounterForTelehealth.mockResolvedValue({
      ...baseEncounter,
      encounterStatus: EncounterStatus.COMPLETED,
    });
    await expect(
      service.issueSessionToken('enc-1', { id: 'doc-user-1', role: 'DOCTOR' }),
    ).rejects.toThrow(ConflictException);
  });

  it('kết thúc phiên idempotent và tính durationSeconds', async () => {
    const startedAt = new Date(Date.now() - 65_000);
    repo.findEncounterForTelehealth.mockResolvedValue({
      ...baseEncounter,
      encounterStatus: EncounterStatus.IN_PROGRESS,
      telehealthSession: {
        id: 'sess-1',
        encounterId: 'enc-1',
        roomSid: 'telehealth-enc-1',
        startedAt,
        endedAt: null,
        durationSeconds: 0,
      },
    });
    repo.endSessionIdempotent.mockResolvedValue({
      id: 'sess-1',
      encounterId: 'enc-1',
      roomSid: 'telehealth-enc-1',
      startedAt,
      endedAt: new Date(),
      durationSeconds: 65,
      networkQualityScore: null,
      isFallbackChat: false,
      doctorJoinedAt: null,
      familyJoinedAt: null,
      closedByRole: null,
    });

    const ended = await service.endSession('enc-1', {
      id: 'doc-user-1',
      role: 'DOCTOR',
    });
    expect(ended.durationSeconds).toBe(65);
    expect(repo.endSessionIdempotent).toHaveBeenCalled();
  });

  describe('ca Video bị bỏ dở (không ai bấm Kết thúc)', () => {
    const startedAt = new Date('2026-12-05T01:00:00Z');
    const openSession = {
      id: 'sess-1',
      encounterId: 'enc-1',
      roomSid: 'telehealth-enc-1',
      startedAt,
      endedAt: null,
    };
    const inProgress = {
      ...baseEncounter,
      encounterStatus: EncounterStatus.IN_PROGRESS,
      telehealthSession: openSession,
    };

    beforeEach(() => {
      (livekit as any).countParticipants = jest.fn();
      repo.endSessionIdempotent.mockResolvedValue(openSession as any);
    });

    it('webhook room_finished KHÔNG đóng phiên → hai bên vẫn vào lại được', async () => {
      livekit.receiveWebhook.mockResolvedValue({
        event: 'room_finished',
        room: { name: 'telehealth-enc-1' },
      } as any);

      await expect(service.handleWebhookEvent('{}', 'auth')).resolves.toEqual({
        received: true,
      });
      expect(repo.endSessionIdempotent).not.toHaveBeenCalled();
    });

    it('tự đóng ca treo khi phòng trống: WRAP_UP, chia sẻ ghi chú, báo bác sĩ', async () => {
      const now = new Date('2026-12-05T05:00:00Z');
      repo.findStaleInProgressTelehealthIds.mockResolvedValue(['enc-1']);
      repo.findEncounterForTelehealth.mockResolvedValue(inProgress);
      (livekit as any).countParticipants.mockResolvedValue(0);

      // Lần đầu thấy trống: chỉ ghi nhận, chưa đóng.
      await expect(service.autoCloseStaleSessions(now)).resolves.toBe(0);
      expect(repo.endSessionIdempotent).not.toHaveBeenCalled();
      // Vẫn trống sau ≥ 10 phút → đóng.
      const later = new Date(now.getTime() + 10 * 60 * 1000);
      await expect(service.autoCloseStaleSessions(later)).resolves.toBe(1);

      // Mặc định 180 phút kể từ lúc phiên bắt đầu.
      expect(repo.findStaleInProgressTelehealthIds).toHaveBeenCalledWith(
        new Date('2026-12-05T02:00:00Z'),
      );
      expect(repo.findStaleInProgressTelehealthIds).toHaveBeenLastCalledWith(
        new Date('2026-12-05T02:10:00Z'),
      );
      expect(repo.endSessionIdempotent).toHaveBeenCalledWith(
        expect.objectContaining({
          sessionId: 'sess-1',
          closedByRole: 'SYSTEM',
          transitionToWrapUp: true,
        }),
      );
      expect(repo.shareConsultNotes).toHaveBeenCalledWith(
        'enc-1',
        expect.any(Date),
      );
      expect(repo.createNotification).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 'doc-user-1',
          type: 'TELEHEALTH_SESSION_AUTO_CLOSED',
          referenceId: 'enc-1',
        }),
      );
    });

    it('phòng trống rồi có người vào lại → đếm lại từ đầu, không đóng', async () => {
      const t0 = new Date('2026-12-05T05:00:00Z');
      repo.findStaleInProgressTelehealthIds.mockResolvedValue(['enc-1']);
      repo.findEncounterForTelehealth.mockResolvedValue(inProgress);
      const count = (livekit as any).countParticipants;

      count.mockResolvedValueOnce(0);
      await service.autoCloseStaleSessions(t0);
      count.mockResolvedValueOnce(1);
      await service.autoCloseStaleSessions(
        new Date(t0.getTime() + 5 * 60 * 1000),
      );
      count.mockResolvedValueOnce(0);
      await expect(
        service.autoCloseStaleSessions(new Date(t0.getTime() + 15 * 60 * 1000)),
      ).resolves.toBe(0);
      expect(repo.endSessionIdempotent).not.toHaveBeenCalled();
    });

    it.each([
      ['còn người trong phòng', 2],
      ['không đọc được LiveKit', null],
    ])('không tự đóng khi %s', async (_label, count) => {
      repo.findStaleInProgressTelehealthIds.mockResolvedValue(['enc-1']);
      repo.findEncounterForTelehealth.mockResolvedValue(inProgress);
      (livekit as any).countParticipants.mockResolvedValue(count);

      await expect(service.autoCloseStaleSessions()).resolves.toBe(0);
      expect(repo.endSessionIdempotent).not.toHaveBeenCalled();
    });

    it('sửa dữ liệu cũ: phiên đã đóng nhưng ca vẫn IN_PROGRESS → vẫn chuyển WRAP_UP khi bác sĩ kết thúc', async () => {
      const endedAt = new Date('2026-12-05T01:30:00Z');
      repo.findEncounterForTelehealth.mockResolvedValue({
        ...inProgress,
        telehealthSession: { ...openSession, endedAt },
      });

      await service.endSession('enc-1', { id: 'doc-user-1', role: 'DOCTOR' });

      expect(repo.endSessionIdempotent).toHaveBeenCalledWith(
        expect.objectContaining({ endedAt, transitionToWrapUp: true }),
      );
      expect(repo.shareConsultNotes).toHaveBeenCalledWith('enc-1', endedAt);
    });

    it('ca đã WRAP_UP và phiên đã đóng → kết thúc lại là no-op', async () => {
      repo.findEncounterForTelehealth.mockResolvedValue({
        ...inProgress,
        encounterStatus: EncounterStatus.WRAP_UP,
        telehealthSession: { ...openSession, endedAt: startedAt },
      });

      await service.endSession('enc-1', { id: 'doc-user-1', role: 'DOCTOR' });
      expect(repo.endSessionIdempotent).not.toHaveBeenCalled();
    });
  });
});
