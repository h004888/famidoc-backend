import { EncounterType } from '@prisma/client';

export type SlotWindow = 'MORNING' | 'AFTERNOON' | 'EVENING';

export interface SlotWindowDefinition {
  key: SlotWindow;
  label: string;
  startTime: string;
  endTime: string;
  startMinutes: number;
  endMinutes: number;
}

export const SLOT_WINDOWS: Record<SlotWindow, SlotWindowDefinition> = {
  MORNING: {
    key: 'MORNING',
    label: 'Khung Sáng (08:00 - 11:30)',
    startTime: '08:00:00',
    endTime: '11:30:00',
    startMinutes: 8 * 60,
    endMinutes: 11 * 60 + 30,
  },
  AFTERNOON: {
    key: 'AFTERNOON',
    label: 'Khung Chiều (13:30 - 17:30)',
    startTime: '13:30:00',
    endTime: '17:30:00',
    startMinutes: 13 * 60 + 30,
    endMinutes: 17 * 60 + 30,
  },
  EVENING: {
    key: 'EVENING',
    label: 'Khung Tối (19:00 - 22:00)',
    startTime: '19:00:00',
    endTime: '22:00:00',
    startMinutes: 19 * 60,
    endMinutes: 22 * 60,
  },
};

/** Khung Tối hiện chỉ dành cho Tư vấn Video (ad-hoc + hồi buổi khám Video). */
export const VIDEO_ONLY_SLOT_WINDOWS: ReadonlySet<SlotWindow> = new Set([
  'EVENING',
]);

/** Các khung còn dùng cho Khám tại nhà và lịch định kỳ. */
export const HOME_VISIT_SLOT_WINDOWS: readonly SlotWindow[] = [
  'MORNING',
  'AFTERNOON',
];

export function isVideoOnlySlotWindow(
  slot: string | null | undefined,
): boolean {
  if (typeof slot !== 'string') return false;
  return VIDEO_ONLY_SLOT_WINDOWS.has(
    slot.trim().toUpperCase() as SlotWindow,
  );
}

/** Nhãn ngắn dùng trong câu thông báo: "Sáng" | "Chiều" | "Tối". */
export function getSlotWindowShortLabel(
  slot: string | null | undefined,
): string {
  switch (String(slot ?? '').trim().toUpperCase()) {
    case 'MORNING':
      return 'Sáng';
    case 'EVENING':
      return 'Tối';
    default:
      return 'Chiều';
  }
}

/** Nhãn đầy đủ: "Khung Sáng (08:00 - 11:30)"... */
export function formatSlotWindowLabel(
  slot: string | null | undefined,
): string {
  const normalized = String(slot ?? '').trim().toUpperCase() as SlotWindow;
  return (SLOT_WINDOWS[normalized] ?? SLOT_WINDOWS.AFTERNOON).label;
}

export const VIDEO_CONSULTATION_DURATION_MINUTES = 30;
export const TELEHEALTH_DEFAULT_DURATION_MINUTES =
  VIDEO_CONSULTATION_DURATION_MINUTES;
export const MIN_CONTINUOUS_GAP_FOR_HOME_VISIT_MINUTES = 120;

const FIXED_VN_HOLIDAYS = new Set(['01-01', '04-30', '05-01', '09-02']);

export function getTimeMinutes(time: Date | string | null | undefined): number {
  if (!time) return 8 * 60;
  if (typeof time === 'string') {
    const hhmm = time.includes('T') ? time.slice(11, 16) : time;
    const parts = hhmm.split(':').map(Number);
    return (parts[0] || 0) * 60 + (parts[1] || 0);
  }
  return time.getUTCHours() * 60 + time.getUTCMinutes();
}

export function mapTimeToSlotWindow(
  time: Date | string | null | undefined,
): SlotWindow {
  const minutes = getTimeMinutes(time);
  if (minutes < 12 * 60) return 'MORNING';
  if (minutes < 18 * 60) return 'AFTERNOON';
  return 'EVENING';
}

export function slotWindowToScheduledTime(slot: SlotWindow): Date {
  const [h, m, s] = SLOT_WINDOWS[slot].startTime.split(':').map(Number);
  return new Date(Date.UTC(1970, 0, 1, h, m, s || 0, 0));
}

export function getSameDayLastStartMinutes(
  slot: string | null | undefined,
): number {
  const normalized = String(slot ?? '').trim().toUpperCase() as SlotWindow;
  switch (normalized) {
    case 'MORNING':
      return 11 * 60 + 30;
    case 'EVENING':
      return 20 * 60;
    default:
      return 17 * 60;
  }
}

/** Tra cứu biên giờ của một khung; nguồn duy nhất là SLOT_WINDOWS. */
export function getSlotWindowBounds(
  slot: string | null | undefined,
): SlotWindowDefinition {
  const normalized = String(slot ?? '').trim().toUpperCase() as SlotWindow;
  return SLOT_WINDOWS[normalized] ?? SLOT_WINDOWS.AFTERNOON;
}

export function isDayOffDate(date: Date): {
  isDayOff: boolean;
  reason?: string;
} {
  if (date.getUTCDay() === 0) {
    return { isDayOff: true, reason: 'Chủ nhật (ngày nghỉ)' };
  }
  const mm = String(date.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(date.getUTCDate()).padStart(2, '0');
  if (FIXED_VN_HOLIDAYS.has(`${mm}-${dd}`)) {
    return { isDayOff: true, reason: 'Ngày nghỉ lễ' };
  }
  return { isDayOff: false };
}

export interface SlotEncounterSummary {
  encounterType: EncounterType | string;
  scheduledTime: Date | string;
  familyLabel?: string | null;
}

export interface SlotAvailabilityResult {
  available: boolean;
  hasTelehealth: boolean;
  maxContinuousGapMinutes: number;
  reason?: string;
  occupiedByLabel?: string | null;
}

export function evaluateSlotWindowAvailability(
  slot: SlotWindow,
  encountersInDay: SlotEncounterSummary[],
): SlotAvailabilityResult {
  const win = SLOT_WINDOWS[slot];
  const inSlot = encountersInDay.filter(
    (e) => mapTimeToSlotWindow(e.scheduledTime) === slot,
  );

  const homeVisit = inSlot.find(
    (e) =>
      e.encounterType !== 'TELEHEALTH' && e.encounterType !== 'TELEMEDICINE',
  );
  if (homeVisit) {
    return {
      available: false,
      hasTelehealth: false,
      maxContinuousGapMinutes: 0,
      reason: `Khung ${getSlotWindowShortLabel(slot)} đã có 1 gia đình Khám tại nhà`,
      occupiedByLabel: homeVisit.familyLabel ?? null,
    };
  }

  const telehealthList = inSlot
    .filter(
      (e) =>
        e.encounterType === 'TELEHEALTH' || e.encounterType === 'TELEMEDICINE',
    )
    .map((e) => {
      const start = Math.max(win.startMinutes, getTimeMinutes(e.scheduledTime));
      const end = Math.min(
        win.endMinutes,
        start + TELEHEALTH_DEFAULT_DURATION_MINUTES,
      );
      return { start, end };
    })
    .sort((a, b) => a.start - b.start);

  if (telehealthList.length === 0) {
    return {
      available: true,
      hasTelehealth: false,
      maxContinuousGapMinutes: win.endMinutes - win.startMinutes,
    };
  }

  let cursor = win.startMinutes;
  let maxGap = 0;
  for (const item of telehealthList) {
    if (item.start > cursor) {
      maxGap = Math.max(maxGap, item.start - cursor);
    }
    cursor = Math.max(cursor, item.end);
  }
  if (win.endMinutes > cursor) {
    maxGap = Math.max(maxGap, win.endMinutes - cursor);
  }

  const available = maxGap >= MIN_CONTINUOUS_GAP_FOR_HOME_VISIT_MINUTES;
  return {
    available,
    hasTelehealth: true,
    maxContinuousGapMinutes: maxGap,
    reason: available
      ? undefined
      : `Khung ${getSlotWindowShortLabel(slot)} có ca Tư vấn Video xen giữa (không đủ 2 giờ liên tục)`,
  };
}

export const HOME_VISIT_BUFFER_MINUTES = 30;
export const VIDEO_SAME_DAY_CUTOFF_BEFORE_END_MINUTES = 120;
export const VIDEO_LEAD_TIME_MINUTES = 120;

export interface VideoSlotAvailabilityResult {
  available: boolean;
  candidateTimes: string[];
  reason?: string;
}

function formatMinutesToHHmm(totalMinutes: number): string {
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export function evaluateVideoSlotWindowAvailability(
  slot: SlotWindow,
  dateIso: string,
  encountersInDay: SlotEncounterSummary[],
  now: Date = new Date(),
): VideoSlotAvailabilityResult {
  const win = SLOT_WINDOWS[slot];
  const inSlot = encountersInDay.filter(
    (e) => mapTimeToSlotWindow(e.scheduledTime) === slot,
  );

  const homeVisit = inSlot.find(
    (e) =>
      e.encounterType !== 'TELEHEALTH' && e.encounterType !== 'TELEMEDICINE',
  );
  if (homeVisit) {
    return {
      available: false,
      candidateTimes: [],
      reason: `Khung ${getSlotWindowShortLabel(slot)} đã có lịch Khám tại nhà`,
    };
  }

  // Check adjacent HOME_VISIT buffer across the day (e.g. ±30m around home visit)
  const allHomeVisits = encountersInDay
    .filter(
      (e) =>
        e.encounterType !== 'TELEHEALTH' && e.encounterType !== 'TELEMEDICINE',
    )
    .map((e) => {
      const w = SLOT_WINDOWS[mapTimeToSlotWindow(e.scheduledTime)];
      return {
        start: w.startMinutes - HOME_VISIT_BUFFER_MINUTES,
        end: w.endMinutes + HOME_VISIT_BUFFER_MINUTES,
      };
    });

  const busyVideoIntervals = inSlot
    .filter(
      (e) =>
        e.encounterType === 'TELEHEALTH' || e.encounterType === 'TELEMEDICINE',
    )
    .map((e) => {
      const start = getTimeMinutes(e.scheduledTime);
      return { start, end: start + VIDEO_CONSULTATION_DURATION_MINUTES };
    });

  // Vietnam time (UTC+7)
  const vnNow = new Date(now.getTime() + 7 * 60 * 60 * 1000);
  const todayIso = vnNow.toISOString().slice(0, 10);
  const nowMinutes = vnNow.getUTCHours() * 60 + vnNow.getUTCMinutes();

  if (dateIso < todayIso) {
    return { available: false, candidateTimes: [], reason: 'Ngày đã qua' };
  }

  if (dateIso === todayIso) {
    const cutoffMinutes =
      win.endMinutes - VIDEO_SAME_DAY_CUTOFF_BEFORE_END_MINUTES;
    if (nowMinutes > cutoffMinutes) {
      return {
        available: false,
        candidateTimes: [],
        reason: `Đã quá giờ đặt trong ngày cho khung ${getSlotWindowShortLabel(slot)}`,
      };
    }
  }

  const candidateTimes: string[] = [];
  for (
    let t = win.startMinutes;
    t + VIDEO_CONSULTATION_DURATION_MINUTES <= win.endMinutes;
    t += VIDEO_CONSULTATION_DURATION_MINUTES
  ) {
    const end = t + VIDEO_CONSULTATION_DURATION_MINUTES;
    if (dateIso === todayIso && t < nowMinutes + VIDEO_LEAD_TIME_MINUTES) {
      continue;
    }
    const hitsHomeBuffer = allHomeVisits.some(
      (hv) => t < hv.end && end > hv.start,
    );
    if (hitsHomeBuffer) continue;
    const hitsVideo = busyVideoIntervals.some(
      (v) => t < v.end && end > v.start,
    );
    if (hitsVideo) continue;
    candidateTimes.push(formatMinutesToHHmm(t));
  }

  return {
    available: candidateTimes.length > 0,
    candidateTimes,
    reason:
      candidateTimes.length > 0
        ? undefined
        : `Khung ${getSlotWindowShortLabel(slot)} đã kín lịch`,
  };
}

/**
 * Ưu tiên gom ca Tư vấn Video vào khung đã có sẵn Video (và còn trống)
 * để bảo toàn khung còn lại liên mạch cho Khám tại nhà (chống phân mảnh).
 */
export function pickPreferredVideoSlotWindow(
  morning: Pick<VideoSlotAvailabilityResult, 'available' | 'candidateTimes'>,
  afternoon: Pick<VideoSlotAvailabilityResult, 'available' | 'candidateTimes'>,
  encountersInDay: SlotEncounterSummary[],
): SlotWindow | null {
  if (!morning.available && !afternoon.available) return null;
  if (morning.available && !afternoon.available) return 'MORNING';
  if (!morning.available && afternoon.available) return 'AFTERNOON';

  const isVideo = (e: SlotEncounterSummary) =>
    e.encounterType === 'TELEHEALTH' || e.encounterType === 'TELEMEDICINE';
  const morningHasVideo = encountersInDay.some(
    (e) => isVideo(e) && mapTimeToSlotWindow(e.scheduledTime) === 'MORNING',
  );
  const afternoonHasVideo = encountersInDay.some(
    (e) => isVideo(e) && mapTimeToSlotWindow(e.scheduledTime) === 'AFTERNOON',
  );

  if (morningHasVideo && !afternoonHasVideo) return 'MORNING';
  if (afternoonHasVideo && !morningHasVideo) return 'AFTERNOON';
  return 'MORNING';
}

/**
 * Liệt kê tất cả các ngày làm việc (không phải Chủ nhật hoặc ngày lễ cố định)
 * trong nửa khoảng [startDate, endDate).
 */
export function listWorkingDaysInRange(startDate: Date, endDate: Date): Date[] {
  const startUtc = Date.UTC(
    startDate.getUTCFullYear(),
    startDate.getUTCMonth(),
    startDate.getUTCDate(),
    0,
    0,
    0,
    0,
  );
  const endUtc = Date.UTC(
    endDate.getUTCFullYear(),
    endDate.getUTCMonth(),
    endDate.getUTCDate(),
    0,
    0,
    0,
    0,
  );
  const days: Date[] = [];
  for (let ms = startUtc; ms < endUtc; ms += 24 * 60 * 60 * 1000) {
    const d = new Date(ms);
    if (!isDayOffDate(d).isDayOff) {
      days.push(d);
    }
  }
  return days;
}
