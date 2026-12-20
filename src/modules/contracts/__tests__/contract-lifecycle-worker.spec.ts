import { ContractLifecycleWorkerService } from '../services/contract-lifecycle-worker.service';

describe('ContractLifecycleWorkerService (R1, R2, R3)', () => {
  it('chuyển kỳ cũ hết hạn sang EXPIRED, kích hoạt PENDING_ACTIVATION khi tới startDate và giữ nguyên ACTIVE nếu endDate === today', async () => {
    const now = new Date('2026-12-11T00:30:00.000Z'); // 07:30 VN ngày 2026-12-11

    const tx: any = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      medicalContract: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'old-ctr-1',
          contractStatus: 'ACTIVE',
          doctorId: 'doc-1',
        }),
        update: jest.fn().mockResolvedValue({}),
        count: jest.fn().mockResolvedValue(1),
      },
      encounter: {
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      doctor: {
        update: jest.fn().mockResolvedValue({}),
      },
      patient: {
        updateMany: jest.fn().mockResolvedValue({ count: 2 }),
      },
      notification: {
        createMany: jest.fn().mockResolvedValue({ count: 3 }),
      },
    };

    const prisma: any = {
      medicalContract: {
        findMany: jest
          .fn()
          // Lần 1: PENDING_ACTIVATION có startDate <= today
          .mockResolvedValueOnce([
            {
              id: 'ren-1',
              upgradedFromId: 'old-ctr-1',
              doctorId: 'doc-1',
              startDate: new Date('2026-12-11T00:00:00.000Z'),
              endDate: new Date('2027-03-11T00:00:00.000Z'),
              familyUnit: { representativeUserId: 'u-fam-1' },
              facility: { userId: 'u-fac-1' },
              doctor: { userId: 'u-doc-1' },
            },
          ])
          // Lần 2: ACTIVE có endDate < today (không bao gồm endDate === today)
          .mockResolvedValueOnce([
            {
              id: 'old-expired-2',
              doctorId: 'doc-2',
              endDate: new Date('2026-12-10T00:00:00.000Z'),
            },
          ]),
      },
      $transaction: jest.fn(async (cb: (client: typeof tx) => Promise<void>) =>
        cb(tx),
      ),
    };

    const autoScheduleFirstVisit: any = {
      scheduleOnContractActivated: jest.fn().mockResolvedValue(undefined),
    };

    const worker = new ContractLifecycleWorkerService(
      prisma,
      autoScheduleFirstVisit,
    );
    const result = await worker.runDailyLifecycleTransitions(now);

    expect(result).toEqual({ activatedRenewals: 1, expiredContracts: 1 });
    // Kiểm tra query ACTIVE hết hạn dùng lt: today (endDate < today -> endDate === today được giữ nguyên)
    expect(prisma.medicalContract.findMany).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        where: {
          contractStatus: 'ACTIVE',
          endDate: { lt: new Date('2026-12-11T00:00:00.000Z') },
          OR: [
            { makeupGraceUntil: null },
            { makeupGraceUntil: { lt: new Date('2026-12-11T00:00:00.000Z') } },
          ],
        },
      }),
    );
    // Kỳ cũ old-ctr-1 chuyển EXPIRED trước, kỳ mới ren-1 chuyển ACTIVE
    expect(tx.medicalContract.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'old-ctr-1' },
        data: { contractStatus: 'EXPIRED' },
      }),
    );
    expect(tx.medicalContract.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'ren-1' },
        data: { contractStatus: 'ACTIVE' },
      }),
    );
    expect(tx.patient.updateMany).toHaveBeenCalledWith({
      where: {
        status: 'ACTIVE',
        verificationStatus: { not: 'VERIFIED' },
        contractMembers: {
          some: { contractId: 'ren-1' },
        },
      },
      data: expect.objectContaining({
        verificationStatus: 'VERIFIED',
        verificationNote: null,
        verifiedByUserId: 'u-doc-1',
      }),
    });
    expect(
      autoScheduleFirstVisit.scheduleOnContractActivated,
    ).toHaveBeenCalledWith(tx, 'ren-1');
    expect(tx.medicalContract.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'old-expired-2' },
        data: { contractStatus: 'EXPIRED' },
      }),
    );
  });

  it('vẫn kích hoạt PENDING_ACTIVATION khi bác sĩ tạm ngừng nhận mới (acceptingNewContracts=false), chỉ chặn khi user SUSPENDED hoặc onboardingStatus !== ACTIVE, và đóng sự cố mở khi hết hạn hợp đồng', async () => {
    const now = new Date('2026-12-11T00:30:00.000Z');
    const tx: any = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      doctor: {
        findUnique: jest
          .fn()
          .mockResolvedValueOnce({
            onboardingStatus: 'ACTIVE',
            acceptingNewContracts: false,
            user: { status: 'ACTIVE' },
          })
          .mockResolvedValueOnce({
            onboardingStatus: 'ACTIVE',
            acceptingNewContracts: true,
            user: { status: 'SUSPENDED' },
          }),
        update: jest.fn().mockResolvedValue({}),
      },
      medicalContract: {
        findUnique: jest.fn().mockResolvedValue(null),
        update: jest.fn().mockResolvedValue({}),
        count: jest.fn().mockResolvedValue(1),
      },
      contractMember: {
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      doctorContinuityIncident: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      encounter: {
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      user: {
        findMany: jest.fn().mockResolvedValue([{ id: 'admin-1' }]),
      },
      notification: {
        findFirst: jest.fn().mockResolvedValue(null),
        createMany: jest.fn().mockResolvedValue({ count: 2 }),
      },
    };

    const prisma: any = {
      medicalContract: {
        findMany: jest
          .fn()
          .mockResolvedValueOnce([
            {
              id: 'ren-paused',
              contractNumber: 'HD-4P-2026-0099',
              upgradedFromId: 'old-1',
              doctorId: 'doc-paused',
              startDate: new Date('2026-12-11T00:00:00.000Z'),
              endDate: new Date('2027-03-11T00:00:00.000Z'),
              familyUnit: { representativeUserId: 'u-fam-1' },
              facility: { userId: 'u-fac-1' },
              doctor: { userId: 'u-doc-1' },
            },
            {
              id: 'ren-suspended',
              upgradedFromId: 'old-2',
              doctorId: 'doc-suspended',
              startDate: new Date('2026-12-11T00:00:00.000Z'),
              endDate: new Date('2027-03-11T00:00:00.000Z'),
              familyUnit: { representativeUserId: 'u-fam-2' },
              facility: { userId: 'u-fac-2' },
              doctor: { userId: 'u-doc-2' },
            },
          ])
          .mockResolvedValueOnce([
            {
              id: 'expired-with-incident',
              doctorId: 'doc-3',
              endDate: new Date('2026-12-10T00:00:00.000Z'),
            },
          ]),
      },
      $transaction: jest.fn(async (cb: (client: typeof tx) => Promise<any>) =>
        cb(tx),
      ),
    };

    const worker = new ContractLifecycleWorkerService(prisma);
    const result = await worker.runDailyLifecycleTransitions(now);

    expect(result).toEqual({ activatedRenewals: 1, expiredContracts: 1 });
    expect(tx.medicalContract.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'ren-paused' },
        data: { contractStatus: 'ACTIVE' },
      }),
    );
    expect(tx.notification.createMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.arrayContaining([
          expect.objectContaining({
            userId: 'u-fac-2',
            type: 'RENEWAL_ACTIVATION_BLOCKED',
            referenceId: 'ren-suspended',
          }),
          expect.objectContaining({
            userId: 'admin-1',
            type: 'RENEWAL_ACTIVATION_BLOCKED',
            referenceId: 'ren-suspended',
          }),
        ]),
      }),
    );
    expect(tx.doctorContinuityIncident.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          contractId: 'expired-with-incident',
          status: expect.objectContaining({
            in: expect.arrayContaining(['AWAITING_FAMILY_CHOICE']),
          }),
        }),
        data: expect.objectContaining({
          status: 'CANCELLED',
        }),
      }),
    );
  });
});
