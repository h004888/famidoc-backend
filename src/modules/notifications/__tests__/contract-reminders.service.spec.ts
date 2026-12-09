import { ContractRemindersService } from '../services/contract-reminders.service';

describe('ContractRemindersService (R1 — nhắc hạn trước 7 ngày)', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-11-26T05:00:00.000Z')); // today = 2026-11-26
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('chỉ lấy hợp đồng ACTIVE sắp hết hạn trong 7 ngày và chưa có kỳ gia hạn PENDING_ACTIVATION/ACTIVE, tạo thông báo CONTRACT_EXPIRY_7D', async () => {
    const prisma: any = {
      medicalContract: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'ctr-1',
            endDate: new Date('2026-12-01T00:00:00.000Z'),
            familyUnit: { representativeUserId: 'user-fam-1' },
          },
        ]),
      },
      notification: {
        createMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    };

    const service = new ContractRemindersService(prisma);
    const res = await service.runExpiryReminders();

    expect(res).toEqual({ created: 1 });
    expect(prisma.medicalContract.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          contractStatus: 'ACTIVE',
          isDemo: false,
          endDate: {
            gt: new Date('2026-11-26T00:00:00.000Z'),
            lte: new Date('2026-12-03T00:00:00.000Z'),
          },
          upgrades: {
            none: {
              contractStatus: { in: ['PENDING_ACTIVATION', 'ACTIVE'] },
            },
          },
        },
      }),
    );
    expect(prisma.notification.createMany).toHaveBeenCalledWith({
      data: [
        {
          userId: 'user-fam-1',
          title: 'Hợp đồng sắp hết hạn – Gia hạn ngay',
          content:
            'Hợp đồng hết hạn ngày 2026-12-01. Vui lòng gia hạn để duy trì dịch vụ không gián đoạn.',
          type: 'CONTRACT_EXPIRY_7D',
          referenceId: 'ctr-1',
        },
      ],
      skipDuplicates: true,
    });
  });

  it('nhắc hợp đồng B2B ACTIVE sắp hết hạn trong 30 ngày cho Admin và CSYT đúng 1 lần mỗi hợp đồng', async () => {
    const prisma: any = {
      medicalContract: {
        findMany: jest.fn().mockResolvedValue([]),
      },
      b2bStaffingContract: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'b2b-1',
            contractCode: 'STF-2026-001',
            endDate: new Date('2026-12-20T00:00:00.000Z'),
            facility: { facilityName: 'BV An Sinh', userId: 'user-fac-1' },
          },
          {
            id: 'b2b-2',
            contractCode: 'STF-2026-002',
            endDate: new Date('2026-12-21T00:00:00.000Z'),
            facility: { facilityName: 'PK Bình An', userId: 'user-fac-2' },
          },
        ]),
      },
      user: {
        findMany: jest.fn().mockResolvedValue([{ id: 'admin-1' }]),
      },
      notification: {
        findMany: jest.fn().mockResolvedValue([
          { userId: 'admin-1', referenceId: 'b2b-2' },
          { userId: 'user-fac-2', referenceId: 'b2b-2' },
        ]),
        createMany: jest.fn().mockResolvedValue({ count: 2 }),
      },
    };

    const service = new ContractRemindersService(prisma);
    const res = await service.runExpiryReminders();

    expect(res).toEqual({ created: 2 });
    expect(prisma.b2bStaffingContract.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          status: 'ACTIVE',
          endDate: {
            gt: new Date('2026-11-26T00:00:00.000Z'),
            lte: new Date('2026-12-26T00:00:00.000Z'),
          },
        },
      }),
    );
    expect(prisma.notification.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          userId: 'user-fac-1',
          type: 'B2B_CONTRACT_EXPIRING_30D',
          referenceId: 'b2b-1',
        }),
        expect.objectContaining({
          userId: 'admin-1',
          type: 'B2B_CONTRACT_EXPIRING_30D',
          referenceId: 'b2b-1',
        }),
      ],
      skipDuplicates: true,
    });
  });
});
