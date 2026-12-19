import { EncounterRemindersService } from '../services/impl/encounter-reminders.service';
import type { PrismaService } from '../../../core/database/prisma.service';
import { computeVideoSessionDeadlines } from '../utils/encounter-session-window.util';
import { EncounterType } from '@prisma/client';

describe('EncounterRemindersService', () => {
  let service: EncounterRemindersService;
  let mockPrisma: any;
  let mockMailer: { sendMail: jest.Mock };

  beforeEach(() => {
    mockPrisma = {
      encounter: {
        findMany: jest.fn(),
        update: jest.fn().mockResolvedValue({}),
      },
      user: {
        findMany: jest.fn().mockResolvedValue([{ id: 'admin-user-1' }]),
      },
      notification: {
        createMany: jest.fn().mockResolvedValue({ count: 2 }),
      },
      referralOrder: {
        findMany: jest.fn().mockResolvedValue([]),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    };
    mockMailer = {
      sendMail: jest.fn().mockResolvedValue({ messageId: 'm1' }),
    };

    service = new EncounterRemindersService(
      mockPrisma as unknown as PrismaService,
      undefined,
      mockMailer,
    );
  });

  afterEach(() => {
    service.onModuleDestroy();
  });

  it('runs reminder checks using Vietnam timezone (UTC+7) and creates Vietnamese 24h & 2h notifications', async () => {
    // 09:00 ngày 25/11/2026 giờ Việt Nam (UTC+7) = 02:00Z
    const now = new Date('2026-11-25T02:00:00.000Z');

    const mockEncounters = [
      {
        // Đúng 24h sau (09:00 ngày 26/11/2026 giờ VN)
        id: 'enc-24h',
        scheduledDate: new Date('2026-11-26T00:00:00.000Z'),
        scheduledTime: new Date('1970-01-01T09:00:00.000Z'),
        encounterType: EncounterType.HOME_VISIT,
        contract: {
          familyUnit: {
            representativeUserId: 'fam-user-1',
            representativeUser: { fullName: 'Fam 1' },
          },
        },
        participants: [{ patient: { fullName: 'Patient 24H' } }],
        doctor: {
          user: { id: 'doc-user-1' },
        },
      },
      {
        // Đúng 2h sau (11:00 ngày 25/11/2026 giờ VN)
        id: 'enc-2h',
        scheduledDate: new Date('2026-11-25T00:00:00.000Z'),
        scheduledTime: new Date('1970-01-01T11:00:00.000Z'),
        encounterType: EncounterType.TELEHEALTH,
        contract: {
          familyUnit: {
            representativeUserId: 'fam-user-2',
            representativeUser: { fullName: 'Fam 2' },
          },
        },
        participants: [{ patient: { fullName: 'Patient 2H' } }],
        doctor: {
          user: { id: 'doc-user-2' },
        },
      },
      {
        // Nếu bị lệch +7h (tính theo UTC) sẽ tưởng còn 24h, nhưng thực tế theo giờ VN là 02:00 ngày 26/11 (chỉ còn 17h -> KHÔNG gửi)
        id: 'enc-utc-shifted-trap',
        scheduledDate: new Date('2026-11-26T00:00:00.000Z'),
        scheduledTime: new Date('1970-01-01T02:00:00.000Z'),
        encounterType: EncounterType.HOME_VISIT,
        contract: {
          familyUnit: {
            representativeUserId: 'fam-user-3',
            representativeUser: { fullName: 'Fam 3' },
          },
        },
        participants: [{ patient: { fullName: 'Patient Trap' } }],
        doctor: {
          user: { id: 'doc-user-3' },
        },
      },
    ];

    mockPrisma.encounter.findMany
      .mockResolvedValueOnce(mockEncounters)
      .mockResolvedValueOnce([]);

    const res = await service.runReminders(now);

    expect(mockPrisma.encounter.findMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ encounterStatus: 'CONFIRMED' }),
      include: expect.any(Object),
    });

    const createdPayload = mockPrisma.notification.createMany.mock.calls[0][0];
    expect(createdPayload.skipDuplicates).toBe(true);
    expect(createdPayload.data).toHaveLength(4);
    expect(createdPayload.data).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          userId: 'fam-user-1',
          type: 'ENCOUNTER_REMINDER_24H',
          referenceId: 'enc-24h',
          content: expect.stringContaining('Khám tại nhà'),
        }),
        expect.objectContaining({
          userId: 'doc-user-1',
          type: 'ENCOUNTER_REMINDER_24H',
          referenceId: 'enc-24h',
          content: expect.stringContaining('Khám tại nhà'),
        }),
        expect.objectContaining({
          userId: 'fam-user-2',
          type: 'ENCOUNTER_REMINDER_2H',
          referenceId: 'enc-2h',
          content: expect.stringContaining('Tư vấn Video'),
        }),
        expect.objectContaining({
          userId: 'doc-user-2',
          type: 'ENCOUNTER_REMINDER_2H',
          referenceId: 'enc-2h',
          content: expect.stringContaining('Tư vấn Video'),
        }),
      ]),
    );
    for (const row of createdPayload.data) {
      expect(row.content).not.toContain('HOME_VISIT');
      expect(row.content).not.toContain('TELEHEALTH');
    }

    expect(res.processed).toBe(4);
  });

  it('gửi ENCOUNTER_VIDEO_DUE_NOW (in-app + email) trong cửa sổ [-15p..+5p] khi bác sĩ chưa mở phòng', async () => {
    const now = new Date('2026-11-25T08:50:00+07:00');
    mockPrisma.encounter.findMany
      .mockResolvedValueOnce([
        {
          id: 'enc-due-now',
          scheduledDate: new Date('2026-11-25T00:00:00.000Z'),
          scheduledTime: new Date('1970-01-01T09:00:00.000Z'),
          encounterType: EncounterType.TELEHEALTH,
          telehealthSession: null,
          contract: {
            contractNumber: 'HD-VIDEO-01',
            familyUnit: {
              representativeUserId: 'fam-user-due',
              representativeUser: {
                fullName: 'Fam Due',
                email: 'fam-due@example.com',
              },
            },
          },
          participants: [{ patient: { fullName: 'Patient Due' } }],
          doctor: {
            user: {
              id: 'doc-user-due',
              fullName: 'BS Due',
              email: 'doc-due@example.com',
            },
          },
        },
        {
          id: 'enc-due-opened',
          scheduledDate: new Date('2026-11-25T00:00:00.000Z'),
          scheduledTime: new Date('1970-01-01T09:00:00.000Z'),
          encounterType: EncounterType.TELEHEALTH,
          telehealthSession: { doctorJoinedAt: new Date('2026-11-25T08:48:00+07:00') },
          contract: {
            familyUnit: {
              representativeUserId: 'fam-user-opened',
              representativeUser: { fullName: 'Fam Opened' },
            },
          },
          participants: [{ patient: { fullName: 'Patient Opened' } }],
          doctor: { user: { id: 'doc-user-opened' } },
        },
      ])
      .mockResolvedValueOnce([]);

    const res = await service.runReminders(now);

    const createdPayload = mockPrisma.notification.createMany.mock.calls[0][0];
    expect(createdPayload.data).toHaveLength(2);
    expect(createdPayload.data).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          userId: 'doc-user-due',
          type: 'ENCOUNTER_VIDEO_DUE_NOW',
          referenceId: 'enc-due-now',
        }),
        expect.objectContaining({
          userId: 'fam-user-due',
          type: 'ENCOUNTER_VIDEO_DUE_NOW',
          referenceId: 'enc-due-now',
        }),
      ]),
    );
    expect(mockMailer.sendMail).toHaveBeenCalledTimes(2);
    expect(mockMailer.sendMail).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'doc-due@example.com' }),
    );
    expect(mockMailer.sendMail).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'fam-due@example.com' }),
    );
    expect(res.processed).toBe(2);
  });

  it('gửi ENCOUNTER_START_OVERDUE_30M (in-app + email) 1 lần cho ca Video và Khám tại nhà quá ~30p chưa bắt đầu', async () => {
    const now = new Date('2026-11-25T09:32:00+07:00');
    mockPrisma.encounter.findMany
      .mockResolvedValueOnce([
        {
          id: 'enc-vid-late-30',
          scheduledDate: new Date('2026-11-25T00:00:00.000Z'),
          scheduledTime: new Date('1970-01-01T09:00:00.000Z'),
          encounterType: EncounterType.TELEHEALTH,
          reminder30mOverdueSentAt: null,
          telehealthSession: null,
          contract: {
            contractNumber: 'HD-VID-30',
            familyUnit: {
              representativeUserId: 'fam-vid',
              representativeUser: {
                fullName: 'Gia dinh Video',
                email: 'fam-vid@example.com',
              },
            },
          },
          participants: [{ patient: { fullName: 'BN Video' } }],
          doctor: {
            user: {
              id: 'doc-vid',
              fullName: 'BS Video',
              email: 'doc-vid@example.com',
            },
          },
        },
        {
          id: 'enc-home-late-30',
          scheduledDate: new Date('2026-11-25T00:00:00.000Z'),
          scheduledTime: new Date('1970-01-01T09:00:00.000Z'),
          encounterType: EncounterType.HOME_VISIT,
          arrivedAt: null,
          familyConfirmedArrivalAt: null,
          reminder30mOverdueSentAt: null,
          contract: {
            contractNumber: 'HD-HOME-30',
            familyUnit: {
              representativeUserId: 'fam-home',
              representativeUser: {
                fullName: 'Gia dinh Home',
                email: 'fam-home@example.com',
              },
            },
          },
          participants: [{ patient: { fullName: 'BN Home' } }],
          doctor: {
            user: {
              id: 'doc-home',
              fullName: 'BS Home',
              email: 'doc-home@example.com',
            },
          },
        },
      ])
      .mockResolvedValueOnce([]);

    const res = await service.runReminders(now);

    expect(mockPrisma.encounter.update).toHaveBeenCalledWith({
      where: { id: 'enc-vid-late-30' },
      data: { reminder30mOverdueSentAt: now },
    });
    expect(mockPrisma.encounter.update).toHaveBeenCalledWith({
      where: { id: 'enc-home-late-30' },
      data: { reminder30mOverdueSentAt: now },
    });
    const createdPayload = mockPrisma.notification.createMany.mock.calls[0][0];
    expect(createdPayload.data).toHaveLength(4);
    expect(createdPayload.data).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          userId: 'doc-vid',
          type: 'ENCOUNTER_START_OVERDUE_30M',
        }),
        expect.objectContaining({
          userId: 'fam-home',
          type: 'ENCOUNTER_START_OVERDUE_30M',
        }),
      ]),
    );
    expect(mockMailer.sendMail).toHaveBeenCalledTimes(4);
    expect(res.processed).toBe(4);
  });

  it('computeVideoSessionDeadlines tính windowEndAt = max(slotWindowEndAt, scheduledStart + 120m) và staleCleanupAt = +24h', () => {
    const morning = computeVideoSessionDeadlines(
      {
        scheduledDate: '2026-11-25',
        scheduledTime: '09:00',
        slotWindow: 'MORNING',
      },
      120,
    );
    // 09:00 + 120p = 11:00 < 11:30 => windowEndAt = 11:30 (+07:00 = 04:30Z)
    expect(morning.windowEndAt.toISOString()).toBe('2026-11-25T04:30:00.000Z');
    expect(morning.staleCleanupAt.toISOString()).toBe('2026-11-26T04:30:00.000Z');

    const lateAfternoon = computeVideoSessionDeadlines(
      {
        scheduledDate: '2026-11-25',
        scheduledTime: '16:30',
        slotWindow: 'AFTERNOON',
      },
      120,
    );
    // 16:30 + 120p = 18:30 > 17:30 => windowEndAt = 18:30 (+07:00 = 11:30Z)
    expect(lateAfternoon.windowEndAt.toISOString()).toBe('2026-11-25T11:30:00.000Z');

    const evening = computeVideoSessionDeadlines(
      {
        scheduledDate: '2026-11-25',
        scheduledTime: '19:30',
        slotWindow: 'EVENING',
      },
      120,
    );
    // 22:00 +07:00 = 15:00Z
    expect(evening.windowEndAt.toISOString()).toBe('2026-11-25T15:00:00.000Z');

    const lateEvening = computeVideoSessionDeadlines(
      {
        scheduledDate: '2026-11-25',
        scheduledTime: '21:30',
        slotWindow: 'EVENING',
      },
      120,
    );
    // 21:30 + 120p = 23:30 > 22:00 => windowEndAt = 23:30 (+07:00 = 16:30Z)
    expect(lateEvening.windowEndAt.toISOString()).toBe(
      '2026-11-25T16:30:00.000Z',
    );
  });

  describe('Post-visit reconciliation (4-milestone SLA & Mức 1 overdue)', () => {
    it('Mốc 21:00 cùng ngày: gửi ENCOUNTER_RECORD_DUE_SOON cho bác sĩ và đánh dấu reminder21hSentAt', async () => {
      const now = new Date('2026-11-25T21:10:00+07:00');
      mockPrisma.encounter.findMany
        .mockResolvedValueOnce([]) // upcomingEncounters
        .mockResolvedValueOnce([
          {
            id: 'enc-21h-1',
            encounterType: 'HOME_VISIT',
            encounterStatus: 'PENDING_RECORD',
            scheduledDate: new Date('2026-11-25T00:00:00.000Z'),
            scheduledTime: new Date('1970-01-01T08:30:00.000Z'),
            slotWindow: 'MORNING',
            doctorCompletedAt: null,
            reminder21hSentAt: null,
            recordOverdueAt: null,
            overdueEscalatedAt: null,
            familyConfirmedArrivalAt: new Date('2026-11-25T01:35:00.000Z'),
            doctor: {
              user: { id: 'doc-user-1' },
              facility: { userId: 'fac-user-1' },
            },
            contract: { familyUnit: { representativeUserId: 'fam-user-1' } },
            clinicalEmrs: [],
          },
        ]);

      await (service as any).runReminders(now);

      expect(mockPrisma.notification.createMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.arrayContaining([
            expect.objectContaining({
              userId: 'doc-user-1',
              type: 'ENCOUNTER_RECORD_DUE_SOON',
              referenceId: 'enc-21h-1',
            }),
          ]),
        }),
      );
      expect(mockPrisma.encounter.update).toHaveBeenCalledWith({
        where: { id: 'enc-21h-1' },
        data: expect.objectContaining({ reminder21hSentAt: now }),
      });
    });

    it('Mốc 00:00 ngày T+1: cập nhật recordOverdueAt, gửi ENCOUNTER_RECORD_OVERDUE cho bác sĩ và ENCOUNTER_RECORD_OVERDUE_ESCALATION cho CSYT', async () => {
      const now = new Date('2026-11-26T00:05:00+07:00');
      mockPrisma.encounter.findMany
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([
          {
            id: 'enc-overdue-1',
            encounterType: 'HOME_VISIT',
            encounterStatus: 'PENDING_RECORD',
            scheduledDate: new Date('2026-11-25T00:00:00.000Z'),
            scheduledTime: new Date('1970-01-01T08:30:00.000Z'),
            slotWindow: 'MORNING',
            doctorCompletedAt: null,
            reminder21hSentAt: new Date('2026-11-25T21:05:00+07:00'),
            recordOverdueAt: null,
            overdueEscalatedAt: null,
            familyConfirmedArrivalAt: new Date('2026-11-25T01:35:00.000Z'),
            doctor: {
              user: { id: 'doc-user-1' },
              facility: { userId: 'fac-user-1' },
            },
            contract: { familyUnit: { representativeUserId: 'fam-user-1' } },
            clinicalEmrs: [],
          },
        ]);

      await (service as any).runReminders(now);

      expect(mockPrisma.encounter.update).toHaveBeenCalledWith({
        where: { id: 'enc-overdue-1' },
        data: expect.objectContaining({ recordOverdueAt: now }),
      });
      expect(mockPrisma.notification.createMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.arrayContaining([
            expect.objectContaining({
              userId: 'doc-user-1',
              type: 'ENCOUNTER_RECORD_OVERDUE',
              referenceId: 'enc-overdue-1',
            }),
            expect.objectContaining({
              userId: 'fac-user-1',
              type: 'ENCOUNTER_RECORD_OVERDUE_ESCALATION',
              referenceId: 'enc-overdue-1',
            }),
          ]),
        }),
      );
    });

    it('Mốc 23:59 ngày T+1: leo thang Admin & CSYT nếu gia đình đã xác nhận, hoặc hỏi Gia đình ENCOUNTER_ATTENDANCE_CHECK nếu chưa xác nhận', async () => {
      const now = new Date('2026-11-27T00:10:00+07:00');
      mockPrisma.encounter.findMany
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([
          {
            id: 'enc-esc-confirmed',
            encounterType: 'HOME_VISIT',
            encounterStatus: 'PENDING_RECORD',
            scheduledDate: new Date('2026-11-25T00:00:00.000Z'),
            scheduledTime: new Date('1970-01-01T08:30:00.000Z'),
            slotWindow: 'MORNING',
            doctorCompletedAt: null,
            reminder21hSentAt: new Date('2026-11-25T21:05:00+07:00'),
            recordOverdueAt: new Date('2026-11-26T00:05:00+07:00'),
            overdueEscalatedAt: null,
            familyConfirmedArrivalAt: new Date('2026-11-25T01:35:00.000Z'),
            doctor: {
              user: { id: 'doc-user-1' },
              facility: { userId: 'fac-user-1' },
            },
            contract: { familyUnit: { representativeUserId: 'fam-user-1' } },
            clinicalEmrs: [],
          },
          {
            id: 'enc-esc-unconfirmed',
            encounterType: 'HOME_VISIT',
            encounterStatus: 'CONFIRMED',
            scheduledDate: new Date('2026-11-25T00:00:00.000Z'),
            scheduledTime: new Date('1970-01-01T08:30:00.000Z'),
            slotWindow: 'MORNING',
            doctorCompletedAt: null,
            reminder21hSentAt: new Date('2026-11-25T21:05:00+07:00'),
            recordOverdueAt: new Date('2026-11-26T00:05:00+07:00'),
            overdueEscalatedAt: null,
            familyConfirmedArrivalAt: null,
            doctor: {
              user: { id: 'doc-user-1' },
              facility: { userId: 'fac-user-1' },
            },
            contract: { familyUnit: { representativeUserId: 'fam-user-2' } },
            clinicalEmrs: [],
          },
        ]);

      await (service as any).runReminders(now);

      expect(mockPrisma.notification.createMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.arrayContaining([
            expect.objectContaining({
              userId: 'fac-user-1',
              type: 'ENCOUNTER_RECORD_OVERDUE_ESCALATION',
              referenceId: 'enc-esc-confirmed',
            }),
            expect.objectContaining({
              userId: 'admin-user-1',
              type: 'ENCOUNTER_RECORD_OVERDUE_ESCALATION',
              referenceId: 'enc-esc-confirmed',
            }),
            expect.objectContaining({
              userId: 'fam-user-2',
              type: 'ENCOUNTER_ATTENDANCE_CHECK',
              referenceId: 'enc-esc-unconfirmed',
            }),
          ]),
        }),
      );
      expect(mockPrisma.encounter.update).toHaveBeenCalledWith({
        where: { id: 'enc-esc-confirmed' },
        data: expect.objectContaining({ overdueEscalatedAt: now }),
      });
      expect(mockPrisma.encounter.update).toHaveBeenCalledWith({
        where: { id: 'enc-esc-unconfirmed' },
        data: expect.objectContaining({ overdueEscalatedAt: now }),
      });
    });

    it('Mốc 48h sau hết khung ca: KHÔNG tự động chuyển CONFIRMED -> COMPLETED (bỏ autoClose48h theo cổng tuần tự mới)', async () => {
      const now = new Date('2026-11-27T11:35:00+07:00');
      mockPrisma.encounter.findMany
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([
          {
            id: 'enc-auto-complete-1',
            encounterType: 'HOME_VISIT',
            encounterStatus: 'CONFIRMED',
            scheduledDate: new Date('2026-11-25T00:00:00.000Z'),
            scheduledTime: new Date('1970-01-01T08:30:00.000Z'),
            slotWindow: 'MORNING',
            doctorCompletedAt: new Date('2026-11-25T11:20:00+07:00'),
            familyConfirmedArrivalAt: null,
            doctor: {
              user: { id: 'doc-user-1' },
              facility: { userId: 'fac-user-1' },
            },
            contract: { familyUnit: { representativeUserId: 'fam-user-1' } },
            clinicalEmrs: [{ id: 'emr-1', isFinalized: true }],
          },
        ]);

      await (service as any).runReminders(now);

      expect(mockPrisma.encounter.update).not.toHaveBeenCalledWith({
        where: { id: 'enc-auto-complete-1' },
        data: { encounterStatus: 'COMPLETED' },
      });
    });

    it('KHÔNG tự chuyển DISPUTED hoặc NO_SHOW quá 48h sang COMPLETED', async () => {
      const now = new Date('2026-11-27T11:35:00+07:00');
      mockPrisma.encounter.findMany
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([
          {
            id: 'enc-disputed-1',
            encounterType: 'HOME_VISIT',
            encounterStatus: 'DISPUTED',
            scheduledDate: new Date('2026-11-25T00:00:00.000Z'),
            scheduledTime: new Date('1970-01-01T08:30:00.000Z'),
            slotWindow: 'MORNING',
            doctorCompletedAt: new Date('2026-11-25T11:20:00+07:00'),
            familyConfirmedArrivalAt: null,
            doctor: { user: { id: 'doc-user-1' } },
            clinicalEmrs: [{ id: 'emr-1', isFinalized: true }],
          },
          {
            id: 'enc-noshow-1',
            encounterType: 'HOME_VISIT',
            encounterStatus: 'NO_SHOW',
            scheduledDate: new Date('2026-11-25T00:00:00.000Z'),
            scheduledTime: new Date('1970-01-01T08:30:00.000Z'),
            slotWindow: 'MORNING',
            doctorCompletedAt: new Date('2026-11-25T11:20:00+07:00'),
            familyConfirmedArrivalAt: null,
            doctor: { user: { id: 'doc-user-2' } },
            clinicalEmrs: [{ id: 'emr-2', isFinalized: true }],
          },
        ]);

      await (service as any).runReminders(now);

      expect(mockPrisma.encounter.update).not.toHaveBeenCalled();
    });

    it('R13: reconcilePostVisitEncounters lọc ca tại nhà chờ hồ sơ VÀ ca Video chưa hoàn tất, không còn handleAutoClose48h', async () => {
      const now = new Date('2026-11-26T00:05:00+07:00');
      mockPrisma.encounter.findMany
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([]);

      await (service as any).runReminders(now);

      expect(mockPrisma.encounter.findMany).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          where: expect.objectContaining({
            OR: [
              {
                encounterType: 'HOME_VISIT',
                encounterStatus: { in: ['PENDING_RECORD', 'CONFIRMED'] },
              },
              {
                encounterType: 'TELEHEALTH',
                encounterStatus: { in: ['IN_PROGRESS', 'WRAP_UP'] },
              },
            ],
          }),
        }),
      );
      expect((service as any).handleAutoClose48h).toBeUndefined();
    });

    it('Ca Video chưa bấm Hoàn tất: đánh dấu quá hạn sau 23:59 nhưng KHÔNG leo thang kiểu ca tại nhà', async () => {
      const now = new Date('2026-11-27T11:35:00+07:00');
      const escalation = jest.spyOn(service as any, 'handleEscalation');
      mockPrisma.encounter.findMany
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([
          {
            id: 'enc-video-stuck',
            encounterType: 'TELEHEALTH',
            encounterStatus: 'IN_PROGRESS',
            scheduledDate: new Date('2026-11-25T00:00:00.000Z'),
            scheduledTime: new Date('1970-01-01T09:00:00.000Z'),
            slotWindow: null,
            doctorCompletedAt: null,
            recordOverdueAt: null,
            reminder21hSentAt: null,
            familyConfirmedArrivalAt: null,
            doctor: {
              user: { id: 'doc-user-1' },
              facility: { userId: 'fac-user-1' },
            },
            contract: { familyUnit: { representativeUserId: 'fam-user-1' } },
            clinicalEmrs: [],
          },
        ]);

      await (service as any).runReminders(now);

      expect(mockPrisma.encounter.update).toHaveBeenCalledWith({
        where: { id: 'enc-video-stuck' },
        data: expect.objectContaining({ recordOverdueAt: now }),
      });
      expect(mockPrisma.notification.createMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.arrayContaining([
            expect.objectContaining({
              userId: 'fac-user-1',
              type: 'ENCOUNTER_RECORD_OVERDUE_ESCALATION',
              content: expect.stringContaining('tư vấn video'),
            }),
          ]),
        }),
      );
      expect(escalation).not.toHaveBeenCalled();
    });
  });

  describe('5-day referral order reminder', () => {
    const makeReferral = (overrides: Record<string, any> = {}) => ({
      id: 'ref-1',
      emrId: 'emr-1',
      referralCode: 'REF-20261120',
      targetFacilityName: 'Bệnh viện Chợ Rẫy - Khoa Tim mạch',
      reasonForReferral: 'Siêu âm tim và đo điện tâm đồ gắng sức',
      status: 'ISSUED',
      patientProgress: 'PENDING',
      issuedAt: new Date('2026-11-20T02:00:00.000Z'), // 09:00 20/11/2026 giờ VN
      reminderSentAt: null,
      clinicalEmr: {
        encounterId: 'enc-ref-1',
        patient: { fullName: 'Nguyễn Văn An' },
        encounter: {
          contract: {
            contractStatus: 'ACTIVE',
            familyUnit: {
              representativeUserId: 'fam-user-1',
              representativeUser: {
                id: 'fam-user-1',
                email: 'daidien@example.com',
                fullName: 'Nguyễn Thị Bình',
              },
            },
          },
        },
      },
      ...overrides,
    });

    it('gửi 1 email + 1 thông báo in-app và cập nhật reminderSentAt khi phiếu ISSUED + PENDING >= 5 ngày (kể cả hợp đồng EXPIRED)', async () => {
      const now = new Date('2026-11-25T02:00:00.000Z'); // đúng 5 ngày sau
      mockPrisma.encounter.findMany.mockResolvedValue([]);
      mockPrisma.referralOrder.findMany.mockResolvedValue([
        makeReferral(),
        makeReferral({
          id: 'ref-expired-contract',
          referralCode: 'REF-EXPIRED1',
          clinicalEmr: {
            encounterId: 'enc-ref-2',
            patient: { fullName: 'Trần Minh Châu' },
            encounter: {
              contract: {
                contractStatus: 'EXPIRED',
                familyUnit: {
                  representativeUserId: 'fam-user-2',
                  representativeUser: {
                    id: 'fam-user-2',
                    email: 'fam2@example.com',
                    fullName: 'Trần Văn Dũng',
                  },
                },
              },
            },
          },
        }),
      ]);

      await service.runReminders(now);

      const expectedCutoff = new Date(now.getTime() - 5 * 86_400_000);
      expect(mockPrisma.referralOrder.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            status: 'ISSUED',
            patientProgress: 'PENDING',
            reminderSentAt: null,
            issuedAt: { lte: expectedCutoff },
            clinicalEmr: {
              encounter: {
                contract: {
                  contractStatus: { notIn: ['CANCELLED', 'TERMINATED'] },
                },
              },
            },
          },
        }),
      );

      expect(mockPrisma.referralOrder.updateMany).toHaveBeenCalledTimes(2);
      expect(mockPrisma.referralOrder.updateMany).toHaveBeenNthCalledWith(1, {
        where: {
          id: 'ref-1',
          reminderSentAt: null,
          status: 'ISSUED',
          patientProgress: 'PENDING',
        },
        data: { reminderSentAt: now },
      });

      expect(mockPrisma.notification.createMany).toHaveBeenCalledWith({
        skipDuplicates: true,
        data: expect.arrayContaining([
          expect.objectContaining({
            userId: 'fam-user-1',
            type: 'REFERRAL_ORDER_REMINDER_5D',
            referenceId: 'enc-ref-1',
          }),
          expect.objectContaining({
            userId: 'fam-user-2',
            type: 'REFERRAL_ORDER_REMINDER_5D',
            referenceId: 'enc-ref-2',
          }),
        ]),
      });

      expect(mockMailer.sendMail).toHaveBeenCalledTimes(2);
      const firstMail = mockMailer.sendMail.mock.calls[0][0];
      expect(firstMail.to).toBe('daidien@example.com');
      expect(firstMail.text).toContain('Nguyễn Văn An');
      expect(firstMail.text).toContain('REF-20261120');
      expect(firstMail.text).toContain('Bệnh viện Chợ Rẫy - Khoa Tim mạch');
      expect(firstMail.text).toContain('Siêu âm tim và đo điện tâm đồ gắng sức');
      expect(firstMail.text).toContain('20/11/2026');
      expect(firstMail.text).toContain('/family/medical-book');
    });

    it('không gửi lại email hoặc thông báo nếu claim updateMany trả về count = 0 (đã gửi hoặc race condition)', async () => {
      const now = new Date('2026-11-26T02:00:00.000Z');
      mockPrisma.encounter.findMany.mockResolvedValue([]);
      mockPrisma.referralOrder.findMany.mockResolvedValue([makeReferral()]);
      mockPrisma.referralOrder.updateMany.mockResolvedValue({ count: 0 });

      await service.runReminders(now);

      expect(mockPrisma.notification.createMany).not.toHaveBeenCalled();
      expect(mockMailer.sendMail).not.toHaveBeenCalled();
    });

    it('không gửi khi truy vấn không trả về phiếu (< 5 ngày, RESULT_SUBMITTED, REVIEWED, UNABLE_TO_ATTEND, hoặc hợp đồng CANCELLED/TERMINATED)', async () => {
      const now = new Date('2026-11-24T02:00:00.000Z');
      mockPrisma.encounter.findMany.mockResolvedValue([]);
      mockPrisma.referralOrder.findMany.mockResolvedValue([]);

      await service.runReminders(now);

      expect(mockPrisma.referralOrder.updateMany).not.toHaveBeenCalled();
      expect(mockPrisma.notification.createMany).not.toHaveBeenCalled();
      expect(mockMailer.sendMail).not.toHaveBeenCalled();
    });

    it('vẫn đánh dấu reminderSentAt, tạo thông báo in-app và không crash khi người đại diện thiếu email', async () => {
      const now = new Date('2026-11-26T02:00:00.000Z');
      mockPrisma.encounter.findMany.mockResolvedValue([]);
      mockPrisma.referralOrder.findMany.mockResolvedValue([
        makeReferral({
          clinicalEmr: {
            encounterId: 'enc-no-email',
            patient: { fullName: 'Nguyễn Văn An' },
            encounter: {
              contract: {
                contractStatus: 'ACTIVE',
                familyUnit: {
                  representativeUserId: 'fam-no-email',
                  representativeUser: {
                    id: 'fam-no-email',
                    email: null,
                    fullName: 'Người đại diện',
                  },
                },
              },
            },
          },
        }),
      ]);

      await expect(service.runReminders(now)).resolves.toEqual({ processed: 1 });
      expect(mockPrisma.referralOrder.updateMany).toHaveBeenCalledTimes(1);
      expect(mockPrisma.notification.createMany).toHaveBeenCalledTimes(1);
      expect(mockMailer.sendMail).not.toHaveBeenCalled();
    });

    it('vẫn đánh dấu reminderSentAt, tạo thông báo in-app và không crash khi MAILER_SERVICE chưa cấu hình', async () => {
      const noMailerService = new EncounterRemindersService(
        mockPrisma as unknown as PrismaService,
        undefined,
        undefined,
      );
      const now = new Date('2026-11-26T02:00:00.000Z');
      mockPrisma.encounter.findMany.mockResolvedValue([]);
      mockPrisma.referralOrder.findMany.mockResolvedValue([makeReferral()]);

      await expect(noMailerService.runReminders(now)).resolves.toEqual({
        processed: 1,
      });
      expect(mockPrisma.referralOrder.updateMany).toHaveBeenCalledTimes(1);
      expect(mockPrisma.notification.createMany).toHaveBeenCalledTimes(1);
      noMailerService.onModuleDestroy();
    });
  });
});
