import { Prisma } from '@prisma/client';
import { verifyContractMembersOnActivation } from '../activation/verify-contract-members';

describe('verifyContractMembersOnActivation', () => {
  it('cập nhật VERIFIED, verifiedAt, verifiedByUserId và xóa verificationNote cho thành viên ACTIVE chưa VERIFIED', async () => {
    const updateMany = jest.fn().mockResolvedValue({ count: 2 });
    const findUnique = jest.fn().mockResolvedValue({ userId: 'doc-user-1' });
    const now = new Date('2026-12-09T05:00:00.000Z');

    const tx = {
      patient: { updateMany },
      doctor: { findUnique },
    } as unknown as Prisma.TransactionClient;

    const count = await verifyContractMembersOnActivation(tx, {
      contractId: 'ctr-1',
      doctorId: 'doc-1',
      now,
    });

    expect(count).toBe(2);
    expect(findUnique).toHaveBeenCalledWith({
      where: { id: 'doc-1' },
      select: { userId: true },
    });
    expect(updateMany).toHaveBeenCalledWith({
      where: {
        status: 'ACTIVE',
        verificationStatus: { not: 'VERIFIED' },
        contractMembers: {
          some: { contractId: 'ctr-1' },
        },
      },
      data: {
        verificationStatus: 'VERIFIED',
        verifiedAt: now,
        verificationNote: null,
        verifiedByUserId: 'doc-user-1',
      },
    });
  });

  it('ưu tiên dùng doctorUserId trực tiếp mà không truy vấn lại bảng doctor', async () => {
    const updateMany = jest.fn().mockResolvedValue({ count: 1 });
    const findUnique = jest.fn();
    const now = new Date('2026-12-09T05:00:00.000Z');

    const tx = {
      patient: { updateMany },
      doctor: { findUnique },
    } as unknown as Prisma.TransactionClient;

    const count = await verifyContractMembersOnActivation(tx, {
      contractId: 'ctr-2',
      doctorId: 'doc-2',
      doctorUserId: 'doc-user-2',
      now,
    });

    expect(count).toBe(1);
    expect(findUnique).not.toHaveBeenCalled();
    expect(updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          verifiedByUserId: 'doc-user-2',
        }),
      }),
    );
  });

  it('bỏ qua an toàn khi mock transaction không có patient.updateMany', async () => {
    const tx = {} as Prisma.TransactionClient;
    const count = await verifyContractMembersOnActivation(tx, {
      contractId: 'ctr-3',
    });
    expect(count).toBe(0);
  });
});
