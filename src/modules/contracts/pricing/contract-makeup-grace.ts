export const MAX_MAKEUP_GRACE_DAYS = 7;

const DAY_MS = 86400000;

function toUtcDate(value: Date): Date {
  return new Date(
    Date.UTC(value.getUTCFullYear(), value.getUTCMonth(), value.getUTCDate()),
  );
}

/**
 * Ngày kết thúc hiệu lực dùng để xếp/đổi lịch khám bù: lấy ngày muộn hơn giữa endDate
 * và hạn đặc cách (makeupGraceUntil). endDate của hợp đồng không bị thay đổi.
 */
export function effectiveContractEnd(contract: {
  endDate?: Date | null;
  makeupGraceUntil?: Date | null;
}): Date | null {
  const end = contract.endDate ? toUtcDate(contract.endDate) : null;
  const grace = contract.makeupGraceUntil
    ? toUtcDate(contract.makeupGraceUntil)
    : null;
  if (end && grace) return grace > end ? grace : end;
  return grace ?? end;
}

/** Hạn đặc cách mới = endDate + số ngày; không bao giờ rút ngắn hạn đã cấp trước đó. */
export function computeMakeupGraceUntil(
  endDate: Date,
  days: number,
  existing?: Date | null,
): Date {
  const next = new Date(toUtcDate(endDate).getTime() + days * DAY_MS);
  if (existing) {
    const current = toUtcDate(existing);
    if (current > next) return current;
  }
  return next;
}

/** Hợp đồng còn trong hạn đặc cách khám bù (tính theo ngày hiện tại, giờ VN). */
export function isWithinMakeupGrace(
  contract: { makeupGraceUntil?: Date | null },
  today: Date,
): boolean {
  if (!contract.makeupGraceUntil) return false;
  return toUtcDate(contract.makeupGraceUntil) >= toUtcDate(today);
}
