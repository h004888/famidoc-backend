import { FinanceRepositoryImpl } from '../repositories/impl/finance.repository.impl';
import { buildSettlementNotification } from '../notifications/settlement-notification';
import type { PrismaService } from '../../../core/database/prisma.service';
import type { FacilitySettlement } from '@prisma/client';

const settlement = {
  id: 'a0000000-0000-4000-8000-000000000001',
  settlementCode: 'STTEST01',
  facilityId: 'f0000000-0000-4000-8000-000000000001',
  month: 11,
  year: 2026,
  facilityPayoutAmount: 1277446,
  disbursementStatus: 'PENDING',
  reviewDisputeReason: 'Thiếu hóa đơn của hộ Nguyễn',
  failureReason: 'Sai số tài khoản nhận',
  bankTransferOrderId: 'FT123',
} as unknown as FacilitySettlement;

describe('buildSettlementNotification', () => {
  it('CSYT thao tác thì gửi Admin, kèm lý do sai lệch', () => {
    const dispute = buildSettlementNotification(
      'FACILITY_DISPUTED_SETTLEMENT',
      settlement,
      'Phòng khám A',
    );
    expect(dispute.audience).toBe('ADMIN');
    expect(dispute.content).toContain('Phòng khám A');
    expect(dispute.content).toContain('Thiếu hóa đơn của hộ Nguyễn');
    expect(
      buildSettlementNotification(
        'FACILITY_CONFIRMED_SETTLEMENT',
        settlement,
        'Phòng khám A',
      ).audience,
    ).toBe('ADMIN');
  });

  it.each([
    ['PREPARE_MONTHLY_SETTLEMENT', '1.277.446'],
    ['REOPEN_SETTLEMENT_REVIEW', 'gửi lại'],
    ['MARK_SETTLEMENT_FAILED', 'Sai số tài khoản nhận'],
    ['CONFIRM_SETTLEMENT_TRANSFER', 'FT123'],
  ])('Admin thao tác %s thì gửi CSYT bằng tiếng Việt', (action, expected) => {
    const message = buildSettlementNotification(action, settlement, 'X');
    expect(message.audience).toBe('FACILITY');
    expect(message.content).toContain(expected);
    expect(message.content).toContain('tháng 11/2026');
    expect(message.content).not.toMatch(/PENDING|FAILED|SETTLED|CONFIRMED/);
  });
});

describe('FinanceRepositoryImpl.recordFinanceEvent – người nhận', () => {
  function setup() {
    const tx = {
      auditLog: { create: jest.fn() },
      healthcareFacility: {
        findUniqueOrThrow: jest.fn().mockResolvedValue({
          userId: 'facility-user',
          facilityName: 'Phòng khám A',
        }),
      },
      user: {
        findMany: jest
          .fn()
          .mockResolvedValue([{ id: 'admin-1' }, { id: 'admin-2' }]),
      },
      notification: { createMany: jest.fn() },
    };
    const prisma = {
      $transaction: (work: (client: typeof tx) => unknown) => work(tx),
    } as unknown as PrismaService;
    return { tx, repo: new FinanceRepositoryImpl(prisma) };
  }

  it('CSYT báo sai lệch → thông báo cho mọi Admin, không gửi lại CSYT', async () => {
    const { tx, repo } = setup();
    await repo.transaction((session) =>
      session.recordFinanceEvent(
        'facility-user',
        settlement,
        'FACILITY_DISPUTED_SETTLEMENT',
      ),
    );
    const rows = tx.notification.createMany.mock.calls[0][0].data;
    expect(rows.map((r: { userId: string }) => r.userId)).toEqual([
      'admin-1',
      'admin-2',
    ]);
    expect(rows[0].type).toBe('SETTLEMENT');
    expect(rows[0].content).toContain('Thiếu hóa đơn của hộ Nguyễn');
  });

  it('Admin ghi chi trả thất bại → chỉ thông báo cho CSYT', async () => {
    const { tx, repo } = setup();
    await repo.transaction((session) =>
      session.recordFinanceEvent('admin-1', settlement, 'MARK_SETTLEMENT_FAILED'),
    );
    expect(tx.user.findMany).not.toHaveBeenCalled();
    const rows = tx.notification.createMany.mock.calls[0][0].data;
    expect(rows).toHaveLength(1);
    expect(rows[0].userId).toBe('facility-user');
  });
});
