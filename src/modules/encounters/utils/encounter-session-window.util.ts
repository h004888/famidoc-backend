import {
  getSlotWindowBounds,
  mapTimeToSlotWindow,
} from './two-slot-schedule.util';

export type HomeVisitSessionWindow = 'MORNING' | 'AFTERNOON' | 'EVENING';

export interface HomeVisitDeadlines {
  sessionWindow: HomeVisitSessionWindow;
  sessionStartAt: Date;
  sessionEndAt: Date;
  reminder21hAt: Date;
  recordDeadlineAt: Date;
  escalationAt: Date;
  autoCloseAt: Date;
}

export interface ComputeHomeVisitDeadlinesInput {
  scheduledDate: Date | string;
  scheduledTime?: Date | string | null;
  slotWindow?: string | null;
}

function extractDateYmd(scheduledDate: Date | string): string {
  if (scheduledDate instanceof Date) {
    return scheduledDate.toISOString().slice(0, 10);
  }
  return String(scheduledDate).trim().slice(0, 10);
}

export function resolveHomeVisitSessionWindow(
  input: Pick<ComputeHomeVisitDeadlinesInput, 'scheduledTime' | 'slotWindow'>,
): HomeVisitSessionWindow {
  const normalizedSlot = input.slotWindow?.trim().toUpperCase();
  if (
    normalizedSlot === 'AFTERNOON' ||
    normalizedSlot === 'EVENING' ||
    normalizedSlot === 'MORNING'
  ) {
    return normalizedSlot;
  }
  return mapTimeToSlotWindow(input.scheduledTime);
}

/**
 * Tính các mốc SLA cho ca khám tại nhà (HOME_VISIT) theo múi giờ +07:00:
 * - Ca Sáng kết thúc 11:30, Ca Chiều kết thúc 17:30
 * - Nhắc 21:00 cùng ngày, hạn chót hồ sơ 23:59:59 cùng ngày
 * - Leo thang 23:59:59 ngày T+1, tự đóng 48h sau hết khung ca
 */
export function computeHomeVisitDeadlines(
  input: ComputeHomeVisitDeadlinesInput,
): HomeVisitDeadlines {
  const dateYmd = extractDateYmd(input.scheduledDate);
  const sessionWindow = resolveHomeVisitSessionWindow(input);
  const bounds = getSlotWindowBounds(sessionWindow);

  const sessionStartAt = new Date(`${dateYmd}T${bounds.startTime}+07:00`);
  const sessionEndAt = new Date(`${dateYmd}T${bounds.endTime}+07:00`);
  const reminder21hAt = new Date(`${dateYmd}T21:00:00+07:00`);
  const recordDeadlineAt = new Date(`${dateYmd}T23:59:59+07:00`);
  const escalationAt = new Date(
    recordDeadlineAt.getTime() + 24 * 60 * 60 * 1000,
  );
  const autoCloseAt = new Date(sessionEndAt.getTime() + 48 * 60 * 60 * 1000);

  return {
    sessionWindow,
    sessionStartAt,
    sessionEndAt,
    reminder21hAt,
    recordDeadlineAt,
    escalationAt,
    autoCloseAt,
  };
}

export function isRecordOverdue(
  deadlines: Pick<HomeVisitDeadlines, 'recordDeadlineAt'>,
  now: Date = new Date(),
): boolean {
  return now.getTime() > deadlines.recordDeadlineAt.getTime();
}

export interface VideoSessionDeadlines {
  sessionWindow: HomeVisitSessionWindow;
  scheduledStartAt: Date;
  slotWindowEndAt: Date;
  joinWindowEndAt: Date;
  windowEndAt: Date;
  staleCleanupAt: Date;
}

function extractTimeHms(
  scheduledTime: Date | string | null | undefined,
  fallbackWindow: HomeVisitSessionWindow,
): string {
  if (scheduledTime instanceof Date) {
    const hh = String(scheduledTime.getUTCHours()).padStart(2, '0');
    const mm = String(scheduledTime.getUTCMinutes()).padStart(2, '0');
    return `${hh}:${mm}:00`;
  }
  const match = /(\d{1,2}):(\d{2})/.exec(String(scheduledTime ?? '').trim());
  if (match) {
    return `${match[1].padStart(2, '0')}:${match[2]}:00`;
  }
  return fallbackWindow === 'MORNING'
    ? '09:00:00'
    : fallbackWindow === 'EVENING'
      ? '19:30:00'
      : '14:00:00';
}

/**
 * Tính các mốc thời gian của phiên Tư vấn Video (+07:00):
 * - windowEndAt = max(slotWindowEndAt, scheduledStartAt + lateJoinMinutes)
 * - staleCleanupAt = windowEndAt + 24h (dọn ca bỏ hoang không khiếu nại)
 */
export function computeVideoSessionDeadlines(
  input: ComputeHomeVisitDeadlinesInput,
  lateJoinMinutes?: number,
): VideoSessionDeadlines {
  const dateYmd = extractDateYmd(input.scheduledDate);
  const sessionWindow = resolveHomeVisitSessionWindow(input);
  const hms = extractTimeHms(input.scheduledTime, sessionWindow);
  const scheduledStartAt = new Date(`${dateYmd}T${hms}+07:00`);
  const slotWindowEndAt = new Date(
    `${dateYmd}T${getSlotWindowBounds(sessionWindow).endTime}+07:00`,
  );

  const envLate = process.env.TELEHEALTH_JOIN_LATE_MINUTES;
  const parsedEnvLate =
    envLate !== undefined && envLate.trim() !== ''
      ? Number.parseInt(envLate, 10)
      : Number.NaN;
  const effectiveLateMinutes =
    typeof lateJoinMinutes === 'number' && Number.isFinite(lateJoinMinutes) && lateJoinMinutes >= 0
      ? lateJoinMinutes
      : Number.isFinite(parsedEnvLate) && parsedEnvLate >= 0
        ? parsedEnvLate
        : 120;

  const joinWindowEndAt = new Date(
    scheduledStartAt.getTime() + effectiveLateMinutes * 60 * 1000,
  );
  const windowEndAt = new Date(
    Math.max(slotWindowEndAt.getTime(), joinWindowEndAt.getTime()),
  );
  const staleCleanupAt = new Date(windowEndAt.getTime() + 24 * 60 * 60 * 1000);

  return {
    sessionWindow,
    scheduledStartAt,
    slotWindowEndAt,
    joinWindowEndAt,
    windowEndAt,
    staleCleanupAt,
  };
}
