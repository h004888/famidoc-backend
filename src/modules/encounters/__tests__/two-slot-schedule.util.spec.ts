import {
  TELEHEALTH_DEFAULT_DURATION_MINUTES,
  VIDEO_CONSULTATION_DURATION_MINUTES,
  evaluateSlotWindowAvailability,
  getSameDayLastStartMinutes,
  getSlotWindowBounds,
  mapTimeToSlotWindow,
  pickPreferredVideoSlotWindow,
} from '../utils/two-slot-schedule.util';

describe('two-slot-schedule.util (Unified Video 30m & Anti-Fragmentation)', () => {
  it('đồng nhất TELEHEALTH_DEFAULT_DURATION_MINUTES bằng VIDEO_CONSULTATION_DURATION_MINUTES (30 phút)', () => {
    expect(VIDEO_CONSULTATION_DURATION_MINUTES).toBe(30);
    expect(TELEHEALTH_DEFAULT_DURATION_MINUTES).toBe(
      VIDEO_CONSULTATION_DURATION_MINUTES,
    );
  });

  it('tính chính xác khoảng trống liên tục 180 phút sau 1 ca TELEHEALTH 08:00 (30 phút) trong khung Sáng', () => {
    const res = evaluateSlotWindowAvailability('MORNING', [
      {
        encounterType: 'TELEHEALTH',
        scheduledTime: '1970-01-01T08:00:00.000Z',
      },
    ]);
    expect(res.available).toBe(true);
    expect(res.hasTelehealth).toBe(true);
    expect(res.maxContinuousGapMinutes).toBe(180);
  });

  it('pickPreferredVideoSlotWindow ưu tiên gom ca Video mới vào khung đã có Video nếu khung đó còn chỗ, giữ nguyên khung trống cho HOME_VISIT', () => {
    const encountersInDay = [
      {
        encounterType: 'TELEHEALTH',
        scheduledTime: '1970-01-01T08:00:00.000Z',
      },
    ];
    const preferred = pickPreferredVideoSlotWindow(
      { available: true, candidateTimes: ['08:30', '09:00'] },
      { available: true, candidateTimes: ['13:30', '14:00'] },
      encountersInDay,
    );
    expect(preferred).toBe('MORNING');
  });

  it('pickPreferredVideoSlotWindow chọn khung còn trống nếu khung kia không khả dụng cho Video', () => {
    const preferred = pickPreferredVideoSlotWindow(
      { available: false, candidateTimes: [] },
      { available: true, candidateTimes: ['13:30'] },
      [
        {
          encounterType: 'HOME_VISIT',
          scheduledTime: '1970-01-01T08:00:00.000Z',
        },
      ],
    );
    expect(preferred).toBe('AFTERNOON');
  });

  it('mapTimeToSlotWindow chia ngày thành Sáng (<12:00), Chiều (<18:00) và Tối (>=18:00)', () => {
    expect(mapTimeToSlotWindow('08:30:00')).toBe('MORNING');
    expect(mapTimeToSlotWindow('11:59:00')).toBe('MORNING');
    expect(mapTimeToSlotWindow('13:45:00')).toBe('AFTERNOON');
    expect(mapTimeToSlotWindow('17:59:00')).toBe('AFTERNOON');
    expect(mapTimeToSlotWindow('18:30:00')).toBe('EVENING');
    expect(mapTimeToSlotWindow('19:00:00')).toBe('EVENING');
    expect(mapTimeToSlotWindow(new Date('1970-01-01T21:30:00.000Z'))).toBe(
      'EVENING',
    );
  });

  it('khung Tối chạy 19:00 - 22:00 và có nhãn tiếng Việt', () => {
    const evening = getSlotWindowBounds('EVENING');
    expect(evening.startMinutes).toBe(19 * 60);
    expect(evening.endMinutes).toBe(22 * 60);
    expect(evening.startTime).toBe('19:00:00');
    expect(evening.endTime).toBe('22:00:00');
    expect(evening.label).toBe('Khung Tối (19:00 - 22:00)');
  });

  it('mốc chốt đặt trong ngày dùng chung một nguồn cho cả BE và FE', () => {
    expect(getSameDayLastStartMinutes('MORNING')).toBe(11 * 60 + 30);
    expect(getSameDayLastStartMinutes('AFTERNOON')).toBe(17 * 60);
    expect(getSameDayLastStartMinutes('EVENING')).toBe(20 * 60);
  });
});
