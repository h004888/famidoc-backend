import { buildShiftStatus } from '../services/impl/encounters.service.impl';

describe('buildShiftStatus — Tư vấn Video trong ngày', () => {
  const baseCtx = {
    todayIso: '2026-12-04',
    isDayOff: false,
    isOutOfContract: false,
    familyBusyDays: new Set<string>(),
  };

  it('mặc định (khám tại nhà) vẫn khóa ngày hôm nay', () => {
    const s = buildShiftStatus('2026-12-04', 'AFTERNOON', new Map(), baseCtx);
    expect(s.reasonCode).toBe('PAST');
  });

  it('mở khung còn hiệu lực của hôm nay khi được truyền openTodayWindows', () => {
    const ctx = {
      ...baseCtx,
      openTodayWindows: new Set(['AFTERNOON'] as const),
    };
    expect(
      buildShiftStatus('2026-12-04', 'AFTERNOON', new Map(), ctx).available,
    ).toBe(true);
    expect(
      buildShiftStatus('2026-12-04', 'MORNING', new Map(), ctx).reasonCode,
    ).toBe('PAST');
    expect(
      buildShiftStatus('2026-12-03', 'AFTERNOON', new Map(), ctx).reasonCode,
    ).toBe('PAST');
  });
});
