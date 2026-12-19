import type { Prisma } from '@prisma/client';
import { notifyAdmins } from '../business-helpers';

describe('notifyAdmins', () => {
  it('tạo thông báo cho toàn bộ ADMIN ACTIVE với tag hợp đồng và referenceId', async () => {
    const findMany = jest.fn().mockResolvedValue([
      { id: 'admin-1' },
      { id: 'admin-2' },
    ]);
    const createMany = jest.fn().mockResolvedValue({ count: 2 });
    const tx = {
      user: { findMany },
      notification: { createMany },
    } as unknown as Prisma.TransactionClient;

    await notifyAdmins(
      tx,
      'Hợp đồng 4 bên chờ Admin ký duyệt',
      'Hợp đồng đang chờ quản trị viên ký duyệt.',
      'CONTRACT_PENDING_ADMIN_SIGN',
      {
        referenceId: 'contract-123',
        contractNumber: 'HD-001',
        careGroupName: 'Gia đình Nguyễn',
      },
    );

    expect(findMany).toHaveBeenCalledWith({
      where: { role: 'ADMIN', status: 'ACTIVE' },
      select: { id: true },
    });
    expect(createMany).toHaveBeenCalledWith({
      data: [
        {
          userId: 'admin-1',
          title: 'Hợp đồng 4 bên chờ Admin ký duyệt',
          content: '[Gia đình Nguyễn / HD-001] Hợp đồng đang chờ quản trị viên ký duyệt.',
          type: 'CONTRACT_PENDING_ADMIN_SIGN',
          referenceId: 'contract-123',
        },
        {
          userId: 'admin-2',
          title: 'Hợp đồng 4 bên chờ Admin ký duyệt',
          content: '[Gia đình Nguyễn / HD-001] Hợp đồng đang chờ quản trị viên ký duyệt.',
          type: 'CONTRACT_PENDING_ADMIN_SIGN',
          referenceId: 'contract-123',
        },
      ],
    });
  });

  it('bỏ qua nếu không có ADMIN ACTIVE hoặc bị exclude hết', async () => {
    const findMany = jest.fn().mockResolvedValue([{ id: 'admin-1' }]);
    const createMany = jest.fn();
    const tx = {
      user: { findMany },
      notification: { createMany },
    } as unknown as Prisma.TransactionClient;

    await notifyAdmins(tx, 'Title', 'Content', 'CONTRACT_ACTIVATED', {
      excludeUserIds: ['admin-1'],
      referenceId: 'contract-123',
    });

    expect(createMany).not.toHaveBeenCalled();
  });
});
