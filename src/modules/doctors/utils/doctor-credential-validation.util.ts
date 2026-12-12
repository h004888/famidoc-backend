import { DoctorCredentialType } from '@prisma/client';
import {
  todayInVietnam,
  toVietnamCalendarDate,
} from '../../../core/business/business-helpers';
import { cleanSingleLine } from './doctor-provision-validation.util';

/**
 * Quy tắc validate hồ sơ chuyên môn bác sĩ tự nộp (trang /doctor/verification).
 * Đồng bộ 1-1 với frontend:
 *   famidoc-frontend/src/features/doctor-verification/utils/doctor-verification-validation.ts
 * Giới hạn độ dài khớp cột DB: doctor_credentials.certificate_number VARCHAR(100),
 * issuing_authority VARCHAR(200).
 */

export const CREDENTIAL_NUMBER_MIN = 3;
export const CREDENTIAL_NUMBER_MAX = 100;
export const CREDENTIAL_ISSUER_MIN = 3;
export const CREDENTIAL_ISSUER_MAX = 200;
export const CREDENTIAL_MIN_ISSUE_DATE = '1950-01-01';
export const DOCTOR_MAX_SPECIALTIES = 5;
/** Mỗi giấy tờ chuyên môn được nộp tối đa 5 tệp scan (giống hồ sơ pháp lý CSYT). */
export const DOCTOR_CREDENTIAL_MAX_FILES = 5;
export const DOCTOR_CREDENTIAL_FILE_MAX_BYTES = 10 * 1024 * 1024;

/** Số hiệu: bắt đầu bằng chữ/số, chỉ gồm chữ, số, khoảng trắng và / - . _ ( ); phải có ít nhất 1 chữ số. */
export const CREDENTIAL_NUMBER_REGEX =
  /^(?=.*\p{N})[\p{L}\p{N}][\p{L}\p{M}\p{N}\s/._()-]*$/u;

/** Cơ quan cấp: có ít nhất 2 chữ cái; chỉ gồm chữ, số, khoảng trắng và . , ' & ( ) / - */
export const CREDENTIAL_ISSUER_REGEX =
  /^(?=(?:[^\p{L}]*\p{L}){2})[\p{L}\p{M}\p{N}\s.,'&()/-]+$/u;

export const REQUIRED_DOCTOR_CREDENTIAL_TYPES: DoctorCredentialType[] = [
  DoctorCredentialType.PRACTICE_LICENSE_CCHN,
  DoctorCredentialType.DEGREE,
  DoctorCredentialType.FAMILY_MEDICINE_CERT,
];

export const DOCTOR_CREDENTIAL_LABELS: Record<DoctorCredentialType, string> = {
  PRACTICE_LICENSE_CCHN: 'Chứng chỉ / Giấy phép hành nghề',
  DEGREE: 'Bằng chuyên môn',
  FAMILY_MEDICINE_CERT: 'Chứng chỉ Y học gia đình',
};

export interface CredentialInvalidParam {
  field: string;
  issue: string;
  message: string;
}

export interface CredentialItemInput {
  credentialType: DoctorCredentialType;
  certificateNumber?: string | null;
  issuingAuthority?: string | null;
  issueDate?: string | null;
}

/** Khoá so sánh số hiệu: bỏ khoảng trắng, không phân biệt hoa thường. */
export function normalizeCredentialNumberKey(value: string): string {
  return cleanSingleLine(value).replace(/\s+/g, '').toUpperCase();
}

export function validateCredentialNumber(
  raw: string | null | undefined,
  label: string,
): string | null {
  const value = cleanSingleLine(raw ?? '');
  if (!value) return `Vui lòng nhập số hiệu ${label}`;
  if (value.length < CREDENTIAL_NUMBER_MIN || value.length > CREDENTIAL_NUMBER_MAX) {
    return `Số hiệu ${label} phải từ ${CREDENTIAL_NUMBER_MIN} đến ${CREDENTIAL_NUMBER_MAX} ký tự`;
  }
  if (!CREDENTIAL_NUMBER_REGEX.test(value)) {
    return `Số hiệu ${label} phải có chữ số và chỉ gồm chữ, số, khoảng trắng, / - . _ ( ) (VD: 004128/BYT-CCHN)`;
  }
  return null;
}

export function validateCredentialIssuer(
  raw: string | null | undefined,
  label: string,
): string | null {
  const value = cleanSingleLine(raw ?? '');
  if (!value) return `Vui lòng nhập cơ quan cấp ${label}`;
  if (value.length < CREDENTIAL_ISSUER_MIN || value.length > CREDENTIAL_ISSUER_MAX) {
    return `Cơ quan cấp ${label} phải từ ${CREDENTIAL_ISSUER_MIN} đến ${CREDENTIAL_ISSUER_MAX} ký tự`;
  }
  if (!CREDENTIAL_ISSUER_REGEX.test(value)) {
    return `Cơ quan cấp ${label} chỉ gồm chữ, số, khoảng trắng và . , ' & ( ) / - (VD: Sở Y tế Hà Nội)`;
  }
  return null;
}

export function validateCredentialIssueDate(
  raw: string | null | undefined,
  label: string,
  todayVn: Date = todayInVietnam(),
): string | null {
  const value = (raw ?? '').trim();
  if (!value) return `Vui lòng chọn ngày cấp ${label}`;
  const date = toVietnamCalendarDate(value);
  if (!date) return `Ngày cấp ${label} không hợp lệ`;
  if (date > todayVn) return `Ngày cấp ${label} không được ở tương lai`;
  if (date < new Date(`${CREDENTIAL_MIN_ISSUE_DATE}T00:00:00.000Z`)) {
    return `Ngày cấp ${label} phải từ 01/01/1950 trở đi`;
  }
  return null;
}

/**
 * Kiểm tra đủ 3 loại giấy tờ, không trùng loại, từng trường hợp lệ và số hiệu
 * giữa các giấy tờ không trùng nhau. Tên trường trả về theo dạng
 * `credentials.<index>.<field>` (giống ValidationPipe) để giao diện hiện đúng ô.
 */
export function validateDoctorCredentialItems(
  credentials: CredentialItemInput[],
  todayVn: Date = todayInVietnam(),
): CredentialInvalidParam[] {
  const errors: CredentialInvalidParam[] = [];
  const seenTypes = new Map<DoctorCredentialType, number>();
  const seenNumbers = new Map<string, number>();

  credentials.forEach((item, index) => {
    const label = DOCTOR_CREDENTIAL_LABELS[item.credentialType] ?? 'giấy tờ';
    const path = `credentials.${index}`;

    if (seenTypes.has(item.credentialType)) {
      errors.push({
        field: `${path}.credentialType`,
        issue: 'duplicate',
        message: `Loại giấy tờ ${label} bị trùng lặp.`,
      });
      return;
    }
    seenTypes.set(item.credentialType, index);

    const numberError = validateCredentialNumber(item.certificateNumber, label);
    if (numberError) {
      errors.push({
        field: `${path}.certificateNumber`,
        issue: 'invalid_format',
        message: numberError,
      });
    } else {
      const key = normalizeCredentialNumberKey(item.certificateNumber ?? '');
      const otherIndex = seenNumbers.get(key);
      if (otherIndex !== undefined) {
        const otherLabel =
          DOCTOR_CREDENTIAL_LABELS[credentials[otherIndex].credentialType] ??
          'giấy tờ khác';
        errors.push({
          field: `${path}.certificateNumber`,
          issue: 'duplicate',
          message: `Số hiệu ${label} đang trùng với số hiệu ${otherLabel}. Mỗi giấy tờ phải có số hiệu riêng.`,
        });
      } else {
        seenNumbers.set(key, index);
      }
    }

    const issuerError = validateCredentialIssuer(item.issuingAuthority, label);
    if (issuerError) {
      errors.push({
        field: `${path}.issuingAuthority`,
        issue: 'invalid_format',
        message: issuerError,
      });
    }

    const dateError = validateCredentialIssueDate(item.issueDate, label, todayVn);
    if (dateError) {
      errors.push({
        field: `${path}.issueDate`,
        issue: 'invalid_value',
        message: dateError,
      });
    }
  });

  const missing = REQUIRED_DOCTOR_CREDENTIAL_TYPES.filter((t) => !seenTypes.has(t));
  if (missing.length > 0) {
    errors.push({
      field: 'credentials',
      issue: 'missing',
      message: `Thiếu tài liệu bắt buộc: ${missing
        .map((t) => DOCTOR_CREDENTIAL_LABELS[t])
        .join(', ')}.`,
    });
  }

  return errors;
}
