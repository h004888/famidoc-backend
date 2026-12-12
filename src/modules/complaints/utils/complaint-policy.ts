import type { Prisma } from '@prisma/client';

/** Thời hạn CSYT gửi biên bản xác minh kể từ lúc Admin xác nhận khiếu nại (đúng như email đã hứa). */
export const FACILITY_REVIEW_SLA_MS = 24 * 60 * 60 * 1000;

export const PLATFORM_COMPLAINT_CATEGORY = 'PLATFORM_SYSTEM_ERROR';

const FAMILY_CATEGORIES = [
  'DOCTOR_ABSENT',
  'MISSED_VISIT',
  'CLINICAL_QUALITY',
  'ATTITUDE',
  'UNAUTHORIZED_FEE',
  'OTHER',
] as const;

const DOCTOR_CATEGORIES = [
  'FAMILY_UNCOOPERATIVE',
  'FAMILY_NO_SHOW',
  'FAMILY_INAPPROPRIATE_BEHAVIOR',
  'OTHER',
] as const;

/**
 * Danh mục hợp lệ cho khiếu nại gắn hợp đồng 4 bên; khớp danh sách ở giao diện.
 * Lỗi nền tảng không còn là khiếu nại: người dùng dùng chức năng báo lỗi kỹ thuật (technical-issues).
 */
export function allowedContractCategories(role: string): readonly string[] {
  if (role === 'FAMILY_REP') return FAMILY_CATEGORIES;
  if (role === 'DOCTOR') return DOCTOR_CATEGORIES;
  return [];
}

/**
 * Khiếu nại lỗi nền tảng do gia đình/bác sĩ gửi chỉ Admin và người gửi được xem;
 * CSYT và bác sĩ phụ trách không thuộc nhóm này (khớp với việc đã loại họ khỏi thông báo).
 */
export function isHiddenPlatformComplaint(
  item: { complaintCategory: string; complainantUserId?: string | null },
  actor: { id: string; role: string },
): boolean {
  return (
    item.complaintCategory === PLATFORM_COMPLAINT_CATEGORY &&
    (actor.role === 'DOCTOR' || actor.role === 'HEALTHCARE_FACILITY') &&
    item.complainantUserId !== actor.id
  );
}

/** Điều kiện Prisma tương ứng với `isHiddenPlatformComplaint` để lọc danh sách. */
export function visiblePlatformComplaintFilter(
  actor: { id: string; role: string },
): Prisma.ComplaintWhereInput | null {
  if (actor.role !== 'DOCTOR' && actor.role !== 'HEALTHCARE_FACILITY')
    return null;
  return {
    NOT: {
      complaintCategory: PLATFORM_COMPLAINT_CATEGORY,
      complainantUserId: { not: actor.id },
    },
  };
}
