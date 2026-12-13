/**
 * Chuẩn hóa & quy tắc dùng chung cho hồ sơ pháp lý CSYT
 * (`PUT /api/v1/facilities/me/legal-profile`).
 */

/** Giá trị giữ chỗ khi Admin vừa khởi tạo CSYT, không được phép nộp lại. */
export const FACILITY_LEGAL_PLACEHOLDER_PREFIX = 'PENDING_';
export const FACILITY_LEGAL_PLACEHOLDER_TEXT = 'CHƯA_CẬP_NHẬT';

/** Ngày cấp GPHĐ sớm nhất được chấp nhận. */
export const FACILITY_LICENSE_MIN_DATE = '1950-01-01';

/** NFC + bỏ ký tự vô hình + trim + gộp khoảng trắng. */
export function cleanLegalText(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  return value
    .normalize('NFC')
    .replace(/[​ ]/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

/** Số GPHĐ: gộp khoảng trắng, bỏ khoảng trắng quanh `/` `-` `.`, in hoa. */
export function normalizeLicenseNumber(value: unknown): unknown {
  const cleaned = cleanLegalText(value);
  if (typeof cleaned !== 'string') return cleaned;
  return cleaned.replace(/\s*([/.-])\s*/g, '$1').toLocaleUpperCase('vi-VN');
}

/**
 * MST: bỏ khoảng trắng; MST 13 số được chuẩn hóa về dạng `XXXXXXXXXX-XXX`
 * để kiểm tra trùng không bị lọt qua khác biệt định dạng.
 */
export function normalizeTaxCode(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const compact = value.replace(/\s+/g, '').trim();
  const thirteen = /^(\d{10})-?(\d{3})$/.exec(compact);
  if (thirteen) return `${thirteen[1]}-${thirteen[2]}`;
  return compact;
}

/** Mọi biến thể lưu trữ của 1 MST (có/không gạch nối) để kiểm tra trùng. */
export function getTaxCodeVariants(taxCode: string): string[] {
  const digits = taxCode.replace(/\D/g, '');
  if (digits.length === 13) {
    return [`${digits.slice(0, 10)}-${digits.slice(10)}`, digits];
  }
  return [taxCode];
}

export function isFacilityLegalPlaceholder(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const upper = value.trim().toUpperCase();
  return (
    upper.startsWith(FACILITY_LEGAL_PLACEHOLDER_PREFIX) ||
    upper === FACILITY_LEGAL_PLACEHOLDER_TEXT ||
    upper === 'CHUA_CAP_NHAT'
  );
}
