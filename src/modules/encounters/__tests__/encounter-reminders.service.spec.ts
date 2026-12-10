import { EncounterRemindersService } from '../services/impl/encounter-reminders.service';
import type { PrismaService } from '../../../core/database/prisma.service';
import { EncounterType } from '@prisma/client';

describe('EncounterRemindersService', () => {
  let service: EncounterRemindersService;
  let mockPrisma: any;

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
    };

    service = new EncounterRemindersService(
      mockPrisma as unknown as PrismaService,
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
});
