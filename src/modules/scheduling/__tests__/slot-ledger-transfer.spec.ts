import { ConflictException } from '@nestjs/common';
import { SlotLedgerService } from '../slot-ledger.service';

describe('SlotLedgerService.transferContractFutureBookings', () => {
  it('xóa slot tương lai bác sĩ cũ, đặt thành công ca trống và gom ca trùng vào conflictEncounterIds', async () => {
    const service = new SlotLedgerService();
    const executedSql: Array<{ sql: string; params: unknown[] }> = [];

    const tx = {
      $executeRawUnsafe: jest.fn(async (sql: string, ...params: unknown[]) => {
        executedSql.push({ sql, params });
        // Giả lập ca ngày 2026-12-20 MORNING của bác sĩ mới đã có người đặt (P2002)
        if (
          sql.includes('INSERT INTO doctor_slot_bookings') &&
          params[1] === '2026-12-20' &&
          params[2] === 'MORNING'
        ) {
          const err: any = new Error('duplicate key value violates unique constraint');
          err.code = 'P2002';
          throw err;
        }
        return 1;
      }),
    } as any;

    const result = await service.transferContractFutureBookings(tx, {
      contractId: '11111111-1111-4111-8111-111111111111',
      fromDoctorId: '22222222-2222-4222-8222-222222222222',
      toDoctorId: '33333333-3333-4333-8333-333333333333',
      fromDate: '2026-12-10',
      encounters: [
        {
          encounterId: '44444444-4444-4444-8444-444444444441',
          date: '2026-12-15',
          slotWindow: 'MORNING',
          visitType: 'HOME_VISIT',
        },
        {
          encounterId: '44444444-4444-4444-8444-444444444442',
          date: '2026-12-20',
          slotWindow: 'MORNING',
          visitType: 'HOME_VISIT',
        },
      ],
    });

    expect(result).toEqual({
      transferredEncounterIds: ['44444444-4444-4444-8444-444444444441'],
      conflictEncounterIds: ['44444444-4444-4444-8444-444444444442'],
    });
    expect(executedSql[0].sql).toContain('DELETE FROM doctor_slot_bookings');
    expect(executedSql[0].sql).toContain('encounter_id = ANY($3::uuid[])');
    expect(executedSql[0].params).toEqual([
      '11111111-1111-4111-8111-111111111111',
      '22222222-2222-4222-8222-222222222222',
      [
        '44444444-4444-4444-8444-444444444441',
        '44444444-4444-4444-8444-444444444442',
      ],
      '2026-12-10',
    ]);
    expect(
      executedSql.some((entry) =>
        entry.sql.includes('ROLLBACK TO SAVEPOINT slot_ledger_insert'),
      ),
    ).toBe(true);
    expect(
      executedSql.some((entry) =>
        entry.sql.includes('RELEASE SAVEPOINT slot_ledger_insert'),
      ),
    ).toBe(true);
  });

  it('khi không có lịch hẹn tương lai nào cần chuyển thì chỉ dọn HELD không gắn encounter, không xóa booking đã đặt cùng ngày', async () => {
    const service = new SlotLedgerService();
    const executedSql: Array<{ sql: string; params: unknown[] }> = [];
    const tx = {
      $executeRawUnsafe: jest.fn(async (sql: string, ...params: unknown[]) => {
        executedSql.push({ sql, params });
        return 0;
      }),
    } as any;

    const result = await service.transferContractFutureBookings(tx, {
      contractId: '11111111-1111-4111-8111-111111111111',
      fromDoctorId: '22222222-2222-4222-8222-222222222222',
      toDoctorId: '33333333-3333-4333-8333-333333333333',
      fromDate: '2026-12-10',
      encounters: [],
    });

    expect(result).toEqual({
      transferredEncounterIds: [],
      conflictEncounterIds: [],
    });
    expect(executedSql).toHaveLength(1);
    expect(executedSql[0].sql).toContain("status = 'HELD'");
    expect(executedSql[0].sql).toContain('encounter_id IS NULL');
  });

  it('ném lại lỗi không phải ConflictException nếu DB gặp sự cố khác', async () => {
    const service = new SlotLedgerService();
    const tx = {
      $executeRawUnsafe: jest.fn(async (sql: string) => {
        if (sql.includes('INSERT INTO doctor_slot_bookings')) {
          throw new Error('connection lost');
        }
        return 1;
      }),
    } as any;

    await expect(
      service.transferContractFutureBookings(tx, {
        contractId: '11111111-1111-4111-8111-111111111111',
        fromDoctorId: '22222222-2222-4222-8222-222222222222',
        toDoctorId: '33333333-3333-4333-8333-333333333333',
        fromDate: '2026-12-10',
        encounters: [
          {
            encounterId: '44444444-4444-4444-8444-444444444441',
            date: '2026-12-15',
            slotWindow: 'AFTERNOON',
            visitType: 'VIDEO',
          },
        ],
      }),
    ).rejects.toThrow('connection lost');
    expect(ConflictException).toBeDefined();
  });
});
