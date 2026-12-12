import { AvatarService } from '../services/avatar.service';

const jpeg = () =>
  ({
    buffer: Buffer.from('ffd8ffe000104a464946', 'hex'),
    originalname: 'me.jpg',
    mimetype: 'image/jpeg',
    size: 10,
  }) as Express.Multer.File;

describe('AvatarService.updateMyAvatar', () => {
  let prisma: any;
  let storage: any;
  let service: AvatarService;

  beforeEach(() => {
    prisma = {
      user: {
        findUnique: jest.fn().mockResolvedValue({
          avatarUrl: 'avatars/u1/old.jpg',
          doctor: { onboardingStatus: 'ACTIVE' },
          healthcareFacility: null,
        }),
        update: jest.fn().mockResolvedValue({}),
      },
      auditLog: { create: jest.fn().mockResolvedValue({}) },
      $transaction: jest.fn((ops: Promise<unknown>[]) => Promise.all(ops)),
    };
    storage = {
      uploadFile: jest.fn().mockResolvedValue('avatars/u1/new.jpg'),
      deleteFile: jest.fn().mockResolvedValue(undefined),
    };
    service = new AvatarService(prisma, storage);
  });

  it('lưu key mới, dọn ảnh cũ và không đụng tới trạng thái hồ sơ', async () => {
    const result = await service.updateMyAvatar('u1', jpeg());

    expect(storage.uploadFile.mock.calls[0][1]).toBe('avatars/u1');
    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: 'u1' },
      data: { avatarUrl: 'avatars/u1/new.jpg' },
    });
    expect(storage.deleteFile).toHaveBeenCalledWith('avatars/u1/old.jpg');
    expect(result.avatarUrl).toContain('avatars/u1/new.jpg');
  });

  it('không xóa ảnh ngoài hệ thống (Google, seed)', async () => {
    prisma.user.findUnique.mockResolvedValue({
      avatarUrl: 'https://lh3.google.com/a.jpg',
    });
    await service.updateMyAvatar('u1', jpeg());
    expect(storage.deleteFile).not.toHaveBeenCalled();
  });

  it('từ chối sai định dạng mà không tải gì lên', async () => {
    await expect(
      service.updateMyAvatar('u1', {
        buffer: Buffer.from('%PDF-1.4'),
      } as Express.Multer.File),
    ).rejects.toThrow('JPEG, PNG hoặc WebP');
    expect(storage.uploadFile).not.toHaveBeenCalled();
  });

  it('xóa tệp vừa tải khi ghi DB lỗi và giữ ảnh cũ', async () => {
    prisma.$transaction.mockRejectedValue(new Error('db down'));
    await expect(service.updateMyAvatar('u1', jpeg())).rejects.toThrow(
      'db down',
    );
    expect(storage.deleteFile).toHaveBeenCalledTimes(1);
    expect(storage.deleteFile).toHaveBeenCalledWith('avatars/u1/new.jpg');
  });

  it('chặn hồ sơ đang bị đình chỉ', async () => {
    prisma.user.findUnique.mockResolvedValue({
      avatarUrl: null,
      healthcareFacility: { verificationStatus: 'SUSPENDED' },
    });
    await expect(service.updateMyAvatar('u1', jpeg())).rejects.toThrow(
      'đình chỉ',
    );
    expect(storage.uploadFile).not.toHaveBeenCalled();
  });
});
