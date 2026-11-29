import { isVisitDayReached } from '../utils/visit-day.util';

describe('isVisitDayReached', () => {
  const scheduledDate = new Date('2026-11-29T00:00:00.000Z');

  it('trả về false khi chưa tới 00:00 giờ VN ngày khám (23:59:59 VN ngày 28/11)', () => {
    expect(
      isVisitDayReached(scheduledDate, new Date('2026-11-28T16:59:59.000Z')),
    ).toBe(false);
  });

  it('trả về true đúng 00:00:00 giờ VN ngày khám (2026-11-28T17:00:00Z)', () => {
    expect(
      isVisitDayReached(scheduledDate, new Date('2026-11-28T17:00:00.000Z')),
    ).toBe(true);
  });

  it('trả về true khi ngày khám đã qua (2026-11-30T03:00:00Z)', () => {
    expect(
      isVisitDayReached(scheduledDate, new Date('2026-11-30T03:00:00.000Z')),
    ).toBe(true);
  });
});
