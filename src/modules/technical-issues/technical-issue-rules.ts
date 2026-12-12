import type { TechnicalIssueArea, TechnicalIssueStatus } from '@prisma/client';

/** Loại lỗi hợp lệ theo từng khu vực; khớp danh sách chọn ở giao diện. */
export const TECHNICAL_ISSUE_TYPES: Record<TechnicalIssueArea, readonly string[]> = {
  VIDEO_CALL: [
    'NO_AUDIO',
    'NO_VIDEO',
    'CONNECTION_DROPPED',
    'CANNOT_JOIN',
    'OTHER',
  ],
  CHAT: ['MESSAGE_NOT_SENT', 'MESSAGE_NOT_RECEIVED', 'ATTACHMENT_FAILED', 'OTHER'],
  MEDICAL_RECORD: ['SAVE_FAILED', 'DATA_LOST', 'CANNOT_OPEN', 'OTHER'],
  OTHER: ['OTHER'],
};

export const TECHNICAL_ISSUE_AREA_LABELS: Record<TechnicalIssueArea, string> = {
  VIDEO_CALL: 'Gọi video',
  CHAT: 'Nhắn tin',
  MEDICAL_RECORD: 'Lưu hồ sơ bệnh án',
  OTHER: 'Khác',
};

/** Báo lỗi trùng (cùng người, cùng khu vực, cùng ca) trong khoảng này được gộp lại. */
export const TECHNICAL_ISSUE_DEDUPE_WINDOW_MS = 10 * 60 * 1000;

export const OPEN_TECHNICAL_ISSUE_STATUSES: TechnicalIssueStatus[] = [
  'OPEN',
  'IN_REVIEW',
];

const TRANSITIONS: Record<TechnicalIssueStatus, TechnicalIssueStatus[]> = {
  OPEN: ['IN_REVIEW', 'RESOLVED', 'CLOSED'],
  IN_REVIEW: ['RESOLVED', 'CLOSED'],
  RESOLVED: ['CLOSED'],
  CLOSED: [],
};

export function canTransitionTechnicalIssue(
  from: TechnicalIssueStatus,
  to: TechnicalIssueStatus,
): boolean {
  return TRANSITIONS[from].includes(to);
}

/**
 * Chỉ giữ ngữ cảnh kỹ thuật ngắn gọn (khóa chữ/số, giá trị đơn giản).
 * Cắt bớt để tránh nhận nhầm nội dung bệnh án hoặc dữ liệu quá lớn.
 */
export function sanitizeTechnicalContext(
  raw: Record<string, unknown> | undefined,
): Record<string, string | number | boolean | null> {
  const out: Record<string, string | number | boolean | null> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [key, value] of Object.entries(raw).slice(0, 20)) {
    if (!/^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(key)) continue;
    if (value === null || typeof value === 'boolean') out[key] = value;
    else if (typeof value === 'number' && Number.isFinite(value)) out[key] = value;
    else if (typeof value === 'string') out[key] = value.slice(0, 200);
  }
  return out;
}
