import { AdminService } from '../admin.service';

describe('AdminService.changeStatus và bản chỉnh sửa hồ sơ', () => {
  const build = (status: string) => {
    const tx = {
      user: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'doc-user',
          role: 'DOCTOR',
          status,
          doctor: { onboardingStatus: 'ACTIVE' },
        }),
        update: jest.fn().mockResolvedValue({ id: 'doc-user' }),
      },
      auditLog: {
        findFirst: jest
          .fn()
          .mockResolvedValue({ action: 'ADMIN_SUSPEND_USER' }),
        create: jest.fn(),
      },
      profileRevisionRequest: {
        findMany: jest
          .fn()
          .mockResolvedValue([
            { id: 'rev-1', proposedFiles: [{ fileKey: 'rev/a.pdf' }] },
          ]),
        updateMany: jest.fn(),
      },
    };
    const db = { $transaction: jest.fn((fn: any) => fn(tx)) };
    const storage = { deleteFile: jest.fn().mockResolvedValue(undefined) };
    const service = new AdminService(db as any, {} as any, storage as any);
    return { tx, storage, service };
  };
  const admin = { id: 'admin-1', role: 'ADMIN' } as any;

  it('đình chỉ tài khoản → hủy bản đang chờ và dọn tệp', async () => {
    const { tx, storage, service } = build('ACTIVE');

    await service.changeStatus(admin, 'doc-user', {
      status: 'SUSPENDED',
      reason: 'Vi phạm',
    } as any);

    expect(tx.profileRevisionRequest.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: { in: ['rev-1'] } },
        data: expect.objectContaining({ status: 'CANCELLED' }),
      }),
    );
    expect(storage.deleteFile).toHaveBeenCalledWith('rev/a.pdf');
  });

  it('khôi phục tài khoản không đụng tới bản chỉnh sửa', async () => {
    const { tx, storage, service } = build('SUSPENDED');

    await service.changeStatus(admin, 'doc-user', {
      status: 'ACTIVE',
      reason: 'Khôi phục',
    } as any);

    expect(tx.profileRevisionRequest.findMany).not.toHaveBeenCalled();
    expect(storage.deleteFile).not.toHaveBeenCalled();
  });
});
