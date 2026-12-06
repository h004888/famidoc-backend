import { ConflictException } from '@nestjs/common';
import { BillingContractStatus } from '../entities/payment.entity';
import { PrismaPaymentsSession } from '../repositories/impl/payments.repository.impl';

function buildBaseContractRow(overrides: Record<string, unknown> = {}) {
  const now = new Date();
  const future = new Date(now.getTime() + 30 * 86_400_000);
  return {
    id: 'ctr-1',
    familyId: 'fam-1',
    facilityId: 'fac-1',
    doctorId: 'doc-1',
    packageId: 'pkg-1',
    totalAmount: 150000,
    memberCount: 2,
    contractStatus: 'PENDING_PAYMENT',
    isDemo: false,
    upgradedFromId: null,
    holdExpiresAt: null,
    startDate: new Date(now.getTime() - 86_400_000),
    endDate: future,
    createdAt: now,
    updatedAt: now,
    billingSnapshot: {
      package: { id: 'pkg-1', name: 'Gói Gia Đình' },
      pricing: { totalPriceVnd: 150000 },
    },
    signatures: [],
    familyUnit: {
      status: 'ACTIVE',
      representativeUserId: 'rep-1',
      representativeUser: { fullName: 'Nguyễn Văn A' },
    },
    facility: {
      verificationStatus: 'ACTIVE',
      userId: 'fac-user-1',
      user: { status: 'ACTIVE' },
    },
    doctor: {
      id: 'doc-1',
      facilityId: 'fac-1',
      userId: 'doc-user-1',
      onboardingStatus: 'ACTIVE',
      acceptingNewContracts: true,
      maxPanelCapacity: 5,
      user: { status: 'ACTIVE' },
    },
    members: [
      { patientId: 'pat-1', patient: { status: 'ACTIVE' } },
      { patientId: 'pat-2', patient: { status: 'ACTIVE' } },
    ],
    ...overrides,
  };
}

describe('PrismaPaymentsSession pre-demo hardening', () => {
  it('cho phép familyCoverageComplete = true khi gia đình có 4 hồ sơ ACTIVE nhưng hợp đồng đã chọn đúng 2 thành viên (memberCount = 2)', async () => {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: 'ctr-1' }]),
      medicalContract: {
        findUnique: jest.fn().mockResolvedValue(buildBaseContractRow()),
        count: jest.fn().mockResolvedValue(1),
      },
      b2bStaffingContract: {
        findFirst: jest.fn().mockResolvedValue({ id: 'b2b-1' }),
      },
      patient: {
        count: jest.fn().mockResolvedValue(4),
      },
    };
    const session = new PrismaPaymentsSession(tx as any, 'LIVE');

    const contract = await session.findContract('ctr-1');
    expect(contract).not.toBeNull();
    expect(contract?.requirements.familyCoverageComplete).toBe(true);
    expect(contract?.requirements.doctorVerified).toBe(true);
    expect(tx.patient.count).not.toHaveBeenCalled();
  });

  it('ánh xạ PENDING_DOCTOR_REVIEW, APPROVAL_REJECTED, APPROVAL_EXPIRED sang CANCELLED và chặn saveContract ghi đè', async () => {
    for (const status of [
      'PENDING_DOCTOR_REVIEW',
      'APPROVAL_REJECTED',
      'APPROVAL_EXPIRED',
    ]) {
      const row = buildBaseContractRow({ contractStatus: status });
      const tx = {
        $queryRaw: jest.fn().mockResolvedValue([{ id: 'ctr-1' }]),
        medicalContract: {
          findUnique: jest.fn().mockResolvedValue(row),
          count: jest.fn().mockResolvedValue(0),
          update: jest.fn(),
        },
        b2bStaffingContract: {
          findFirst: jest.fn().mockResolvedValue({ id: 'b2b-1' }),
        },
        patient: { count: jest.fn().mockResolvedValue(2) },
      };
      const session = new PrismaPaymentsSession(tx as any, 'LIVE');

      const mapped = await session.findContract('ctr-1');
      expect(mapped?.status).toBe(BillingContractStatus.CANCELLED);

      await expect(
        session.saveContract({
          ...mapped!,
          status: BillingContractStatus.ACTIVE,
        }),
      ).rejects.toThrow(ConflictException);
      expect(tx.medicalContract.update).not.toHaveBeenCalled();
    }
  });

  it('đặt doctorVerified = false khi bác sĩ đang tạm ngừng tiếp nhận hợp đồng mới (acceptingNewContracts = false)', async () => {
    const row = buildBaseContractRow({
      doctor: {
        ...buildBaseContractRow().doctor,
        acceptingNewContracts: false,
      },
    });
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: 'ctr-1' }]),
      medicalContract: {
        findUnique: jest.fn().mockResolvedValue(row),
        count: jest.fn().mockResolvedValue(0),
      },
      b2bStaffingContract: {
        findFirst: jest.fn().mockResolvedValue({ id: 'b2b-1' }),
      },
      patient: { count: jest.fn().mockResolvedValue(2) },
    };
    const session = new PrismaPaymentsSession(tx as any, 'LIVE');

    const mapped = await session.findContract('ctr-1');
    expect(mapped?.requirements.doctorVerified).toBe(false);
  });

  it('vẫn giữ doctorVerified = true cho hợp đồng đã ACTIVE khi bác sĩ tạm ngừng nhận hợp đồng mới (để không chặn thanh toán phụ lục MEMBER_EXTENSION)', async () => {
    const row = buildBaseContractRow({
      contractStatus: 'ACTIVE',
      doctor: {
        ...buildBaseContractRow().doctor,
        acceptingNewContracts: false,
      },
    });
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: 'ctr-1' }]),
      medicalContract: {
        findUnique: jest.fn().mockResolvedValue(row),
        count: jest.fn().mockResolvedValue(0),
      },
      b2bStaffingContract: {
        findFirst: jest.fn().mockResolvedValue({ id: 'b2b-1' }),
      },
      patient: { count: jest.fn().mockResolvedValue(2) },
    };
    const session = new PrismaPaymentsSession(tx as any, 'LIVE');

    const mapped = await session.findContract('ctr-1');
    expect(mapped?.requirements.doctorVerified).toBe(true);
  });

  it('saveContract bảo toàn PENDING_APPROVAL thay vì ghi đè sang PENDING_PAYMENT khi lưu trạng thái PENDING', async () => {
    const row = buildBaseContractRow({ contractStatus: 'PENDING_APPROVAL' });
    const updateMock = jest.fn().mockResolvedValue({});
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: 'ctr-1' }]),
      medicalContract: {
        findUnique: jest.fn().mockResolvedValue(row),
        count: jest.fn().mockResolvedValue(0),
        update: updateMock,
      },
      b2bStaffingContract: {
        findFirst: jest.fn().mockResolvedValue({ id: 'b2b-1' }),
      },
      patient: { count: jest.fn().mockResolvedValue(2) },
    };
    const session = new PrismaPaymentsSession(tx as any, 'LIVE');
    const mapped = await session.findContract('ctr-1');

    await session.saveContract({
      ...mapped!,
      status: BillingContractStatus.PENDING,
    });

    expect(updateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'ctr-1' },
        data: expect.objectContaining({
          contractStatus: 'PENDING_APPROVAL',
        }),
      }),
    );
  });
});
