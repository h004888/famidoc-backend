import { EncounterStatus } from '@prisma/client';
import { VideoSlaScheduler } from '../services/impl/video-sla.scheduler';

describe('VideoSlaScheduler', () => {
  it('tự động hủy REQUESTED quá hạn SLA và nhả heldTelehealth (idempotent)', async () => {
    const prisma: any = {
      encounter: {
        findMany: jest
          .fn()
          .mockResolvedValueOnce([
            {
              id: 'enc-exp',
              contractId: 'ctr-1',
              contract: { servicePackage: { videoQuotaPolicy: 'FIXED' } },
            },
          ])
          .mockResolvedValueOnce([]),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      medicalContract: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    };
    prisma.$transaction = jest.fn((cb: any) => cb(prisma));
    const ledger = { releaseEncounter: jest.fn().mockResolvedValue(undefined) };

    const scheduler = new VideoSlaScheduler(prisma, undefined, ledger as any);
    const res = await scheduler.runVideoLifecycleSweep(
      new Date('2026-11-24T10:00:00.000Z'),
    );

    expect(res.expiredRequests).toBe(1);
    expect(prisma.medicalContract.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'ctr-1', heldTelehealth: { gt: 0 } },
        data: { heldTelehealth: { decrement: 1 } },
      }),
    );
    // Yêu cầu bị hủy phải nhả ca khỏi sổ cái (tránh slot "ma").
    expect(ledger.releaseEncounter).toHaveBeenCalledWith(prisma, 'enc-exp');
  });

  it('KHÔNG đóng NO_SHOW tại T+15p hoặc trong 24h sau hết khung ca để BS vào muộn vẫn mở được và GD có thể báo vắng mặt', async () => {
    const prisma: any = {
      encounter: {
        findMany: jest
          .fn()
          .mockResolvedValueOnce([])
          .mockResolvedValueOnce([
            {
              id: 'enc-ns-early',
              contractId: 'ctr-1',
              scheduledDate: new Date('2026-11-24T00:00:00.000Z'),
              scheduledTime: new Date('1970-01-01T09:00:00.000Z'),
              slotWindow: 'MORNING',
              telehealthSession: {
                doctorJoinedAt: null,
                familyJoinedAt: null,
              },
              complaints: [],
              contract: { servicePackage: { videoQuotaPolicy: 'FIXED' } },
            },
          ]),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      medicalContract: {
        update: jest.fn().mockResolvedValue({}),
      },
    };

    const scheduler = new VideoSlaScheduler(prisma);
    // 09:20 UTC+7 = 02:20 UTC
    const resAt15m = await scheduler.runVideoLifecycleSweep(
      new Date('2026-11-24T02:20:00.000Z'),
    );

    expect(resAt15m.noShows).toBe(0);
    expect(prisma.encounter.updateMany).not.toHaveBeenCalled();
  });

  it('chỉ dọn NO_SHOW & hoàn 100% lượt khi quá >24h sau khi hết khung ca mà BS chưa mở phòng và không có khiếu nại mở', async () => {
    const prisma: any = {
      encounter: {
        findMany: jest
          .fn()
          .mockResolvedValueOnce([])
          .mockResolvedValueOnce([
            {
              id: 'enc-ns-stale',
              contractId: 'ctr-1',
              scheduledDate: new Date('2026-11-24T00:00:00.000Z'),
              scheduledTime: new Date('1970-01-01T09:00:00.000Z'),
              slotWindow: 'MORNING',
              telehealthSession: {
                doctorJoinedAt: null,
                familyJoinedAt: null,
              },
              complaints: [],
              contract: {
                servicePackage: { videoQuotaPolicy: 'FIXED' },
                familyUnit: {
                  representativeUserId: 'fam-1',
                  representativeUser: { email: 'fam1@example.com' },
                },
              },
            },
          ]),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      medicalContract: {
        update: jest.fn().mockResolvedValue({}),
      },
      notification: {
        create: jest.fn().mockResolvedValue({}),
      },
    };
    const mailer = { sendMail: jest.fn().mockResolvedValue({ messageId: 'm1' }) };
    const ledger = { releaseEncounter: jest.fn().mockResolvedValue(undefined) };

    const scheduler = new VideoSlaScheduler(prisma, mailer, ledger as any);
    // Morning ends 11:30 VN -> +24h = 2026-11-25 11:30 VN = 04:30 UTC; sweep at 05:00 UTC
    const res = await scheduler.runVideoLifecycleSweep(
      new Date('2026-11-25T05:00:00.000Z'),
    );

    expect(res.noShows).toBe(1);
    expect(ledger.releaseEncounter).toHaveBeenCalledWith(prisma, 'enc-ns-stale');
    expect(prisma.encounter.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { encounterStatus: EncounterStatus.NO_SHOW },
      }),
    );
    expect(prisma.medicalContract.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'ctr-1' },
        data: { remainingTelehealth: { increment: 1 } },
      }),
    );
    expect(mailer.sendMail).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'fam1@example.com' }),
    );
  });
});
