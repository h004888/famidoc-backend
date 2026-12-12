import {
  computeHomeVisitDeadlines,
  computeVideoSessionDeadlines,
  isRecordOverdue,
} from '../utils/encounter-session-window.util';

describe('encounter-session-window.util', () => {
  it('computes MORNING session deadlines for 08:30 / MORNING slot', () => {
    const deadlines = computeHomeVisitDeadlines({
      scheduledDate: new Date('2026-11-25T00:00:00.000Z'),
      scheduledTime: '08:30:00',
      slotWindow: 'MORNING',
    });

    expect(deadlines.sessionWindow).toBe('MORNING');
    expect(deadlines.sessionEndAt.toISOString()).toBe(
      new Date('2026-11-25T11:30:00+07:00').toISOString(),
    );
    expect(deadlines.reminder21hAt.toISOString()).toBe(
      new Date('2026-11-25T21:00:00+07:00').toISOString(),
    );
    expect(deadlines.recordDeadlineAt.toISOString()).toBe(
      new Date('2026-11-25T23:59:59+07:00').toISOString(),
    );
    expect(deadlines.escalationAt.toISOString()).toBe(
      new Date('2026-11-26T23:59:59+07:00').toISOString(),
    );
    expect(deadlines.autoCloseAt.toISOString()).toBe(
      new Date('2026-11-27T11:30:00+07:00').toISOString(),
    );
  });

  it('computes AFTERNOON session deadlines for 14:00 / AFTERNOON slot', () => {
    const deadlines = computeHomeVisitDeadlines({
      scheduledDate: new Date('2026-11-25T00:00:00.000Z'),
      scheduledTime: '14:00:00',
      slotWindow: 'AFTERNOON',
    });

    expect(deadlines.sessionWindow).toBe('AFTERNOON');
    expect(deadlines.sessionEndAt.toISOString()).toBe(
      new Date('2026-11-25T17:30:00+07:00').toISOString(),
    );
    expect(deadlines.reminder21hAt.toISOString()).toBe(
      new Date('2026-11-25T21:00:00+07:00').toISOString(),
    );
    expect(deadlines.recordDeadlineAt.toISOString()).toBe(
      new Date('2026-11-25T23:59:59+07:00').toISOString(),
    );
    expect(deadlines.escalationAt.toISOString()).toBe(
      new Date('2026-11-26T23:59:59+07:00').toISOString(),
    );
    expect(deadlines.autoCloseAt.toISOString()).toBe(
      new Date('2026-11-27T17:30:00+07:00').toISOString(),
    );
  });

  it('computes EVENING session deadlines for 19:30 / EVENING slot', () => {
    const deadlines = computeHomeVisitDeadlines({
      scheduledDate: '2026-12-15',
      scheduledTime: '19:30:00',
      slotWindow: 'EVENING',
    });

    expect(deadlines.sessionWindow).toBe('EVENING');
    expect(deadlines.sessionStartAt.toISOString()).toBe(
      new Date('2026-12-15T19:00:00+07:00').toISOString(),
    );
    expect(deadlines.sessionEndAt.toISOString()).toBe(
      new Date('2026-12-15T22:00:00+07:00').toISOString(),
    );
    expect(deadlines.autoCloseAt.toISOString()).toBe(
      new Date('2026-12-17T22:00:00+07:00').toISOString(),
    );
  });

  it('Video ca Tối dùng mốc kết thúc khung 22:00 và nới join window khi bắt đầu 21:30', () => {
    const early = computeVideoSessionDeadlines({
      scheduledDate: '2026-12-15',
      scheduledTime: '19:30:00',
      slotWindow: 'EVENING',
    });
    expect(early.sessionWindow).toBe('EVENING');
    expect(early.slotWindowEndAt.toISOString()).toBe(
      new Date('2026-12-15T22:00:00+07:00').toISOString(),
    );
    expect(early.windowEndAt.toISOString()).toBe(
      new Date('2026-12-15T22:00:00+07:00').toISOString(),
    );

    const late = computeVideoSessionDeadlines({
      scheduledDate: '2026-12-15',
      scheduledTime: '21:30:00',
      slotWindow: 'EVENING',
    });
    expect(late.joinWindowEndAt.toISOString()).toBe(
      new Date('2026-12-15T23:30:00+07:00').toISOString(),
    );
    expect(late.windowEndAt.toISOString()).toBe(
      new Date('2026-12-15T23:30:00+07:00').toISOString(),
    );
  });

  it('evaluates isRecordOverdue accurately at 23:59:59 vs 00:00:00 next day', () => {
    const deadlines = computeHomeVisitDeadlines({
      scheduledDate: '2026-11-25',
      scheduledTime: '09:00:00',
    });

    expect(
      isRecordOverdue(deadlines, new Date('2026-11-25T23:59:59+07:00')),
    ).toBe(false);
    expect(
      isRecordOverdue(deadlines, new Date('2026-11-26T00:00:00+07:00')),
    ).toBe(true);
  });

  it('uses devSessionStart and devSessionEnd override from cancelReason when not in production', () => {
    const deadlines = computeHomeVisitDeadlines({
      scheduledDate: '2026-12-12',
      scheduledTime: '00:00:00',
      slotWindow: 'MORNING',
      cancelReason:
        '[SCHEDULE_META:{"stage":"AUTO_CONFIRMED","slotWindow":"MORNING","devSessionStart":"00:00:00","devSessionEnd":"02:00:00"}]',
    });

    expect(deadlines.sessionStartAt.toISOString()).toBe(
      new Date('2026-12-12T00:00:00+07:00').toISOString(),
    );
    expect(deadlines.sessionEndAt.toISOString()).toBe(
      new Date('2026-12-12T02:00:00+07:00').toISOString(),
    );
  });
});
