import { EncountersServiceImpl } from '../services/impl/encounters.service.impl';
import type { SlotLedgerService } from '../../scheduling/slot-ledger.service';
import type { AuthenticatedUser } from '../../../core/auth/authenticated-request';

type Occupied = {
  date: string;
  slotWindow: 'MORNING' | 'AFTERNOON' | 'EVENING';
  contractId: string;
  status: 'BOOKED' | 'HELD';
};

function buildService(occupied: Occupied[] = []) {
  const ledger = {
    listOccupied: jest.fn().mockResolvedValue(occupied),
  } as unknown as jest.Mocked<SlotLedgerService>;
  const tx = {
    medicalContract: {
      findUnique: jest.fn().mockResolvedValue({
        familyId: 'fam-1',
        startDate: new Date('2020-01-01T00:00:00.000Z'),
        endDate: new Date('2099-12-31T00:00:00.000Z'),
      }),
    },
  };
  const repo = {
    transaction: jest.fn(async (cb: (s: any) => Promise<any>) => cb({ tx })),
  };
  const service = new EncountersServiceImpl(repo as any, ledger);
  return { service, ledger, tx };
}

const familyActor: AuthenticatedUser = {
  id: 'user-fam-1',
  role: 'FAMILY_REP',
  familyUnitId: null,
} as AuthenticatedUser;

describe('getDoctorVideoAvailability (3 ca trọn khung từ SlotLedger)', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('trả về 3 ca trọn khung (Sáng/Chiều/Tối) đọc từ 1 lần listOccupied', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-12-14T02:05:00.000Z')); // 09:05 VN
    const { service, ledger } = buildService([
      {
        date: '2026-12-14',
        slotWindow: 'MORNING',
        contractId: 'other-contract',
        status: 'BOOKED',
      },
    ]);

    const res = await service.getDoctorVideoAvailability(
      familyActor,
      'doc-1',
      '2026-12',
      'my-contract',
    );

    expect(ledger.listOccupied).toHaveBeenCalledTimes(1);
    const day = res.days.find((d: any) => d.date === '2026-12-14')!;
    expect(day.morning).toMatchObject({
      available: false,
      reasonCode: 'TAKEN',
      label: 'Đã có lịch',
    });
    expect(day.afternoon).toMatchObject({
      available: true,
      reasonCode: 'AVAILABLE',
      label: 'Còn trống',
    });
    expect(day.evening).toMatchObject({
      available: true,
      reasonCode: 'AVAILABLE',
      label: 'Còn trống',
      candidateTimes: ['19:00'],
    });
    // Không còn danh sách nhiều mốc 30 phút (08:30, 09:00, ...)
    expect((day.afternoon as any).candidateTimes ?? []).not.toContain('14:00');
  });

  it('ca Tối hôm nay đóng sau 20:00 và nearestAvailableSlot rơi xuống ca Tối ngày kế tiếp', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-12-14T13:10:00.000Z')); // 20:10 VN
    const { service } = buildService([
      {
        date: '2026-12-15',
        slotWindow: 'MORNING',
        contractId: 'other-contract',
        status: 'BOOKED',
      },
      {
        date: '2026-12-15',
        slotWindow: 'AFTERNOON',
        contractId: 'other-contract',
        status: 'BOOKED',
      },
    ]);

    const res = await service.getDoctorVideoAvailability(
      familyActor,
      'doc-1',
      '2026-12',
      'my-contract',
    );

    const today = res.days.find((d: any) => d.date === '2026-12-14')!;
    expect(today.evening.available).toBe(false);
    expect(today.evening.reason).toContain('chốt 20:00');
    expect(res.nearestAvailableSlot).toEqual({
      date: '2026-12-15',
      slotWindow: 'EVENING',
      suggestedTime: '19:00',
    });
  });

  it('ca Tối hôm nay vẫn mở trước 20:00 (gợi ý 19:00 khi sáng sớm)', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-12-14T10:05:00.000Z')); // 17:05 VN
    const { service } = buildService();

    const res = await service.getDoctorVideoAvailability(
      familyActor,
      'doc-1',
      '2026-12',
    );

    const today = res.days.find((d: any) => d.date === '2026-12-14')!;
    expect(today.evening.available).toBe(true);
    expect(today.evening.candidateTimes).toEqual(['19:00']);
  });
});
