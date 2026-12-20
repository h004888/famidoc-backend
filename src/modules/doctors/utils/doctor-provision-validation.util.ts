import { DoctorDegree } from '@prisma/client';
import { isEmail } from 'class-validator';

/**
 * Bộ quy tắc validate DÙNG CHUNG cho mọi đường khởi tạo bác sĩ của CSYT:
 *  - Form thêm tay (ProvisionDoctorDto)
 *  - Import Excel: bước xem trước (preview) và bước xác nhận (confirm)
 * Mục tiêu: một dòng đã "hợp lệ" ở preview thì chắc chắn qua được confirm.
 */

export const DOCTOR_NAME_MIN = 2;
export const DOCTOR_NAME_MAX = 100;
export const DOCTOR_EMAIL_MAX = 150;
export const DOCTOR_SPECIALTY_MAX = 100;
export const DOCTOR_ACADEMIC_TITLE_MAX = 50;
export const DOCTOR_BIO_MAX = 2000;
export const DOCTOR_EXPERIENCE_MAX = 60;
export const DEFAULT_DOCTOR_SPECIALTY_NAME = 'Y học gia đình';

/** Họ tên: bắt đầu bằng chữ cái, chỉ gồm chữ (có dấu), khoảng trắng và . ' - ; tối thiểu 2 chữ cái. */
export const DOCTOR_NAME_REGEX =
  /^(?=(?:[^\p{L}]*\p{L}){2})\p{L}[\p{L}\p{M}\s.'-]*$/u;

/**
 * Email ASCII chặt: không bắt đầu/kết thúc/lặp dấu chấm ở phần tên, tên miền hợp lệ,
 * đuôi tên miền 2–24 chữ cái. Luôn kết hợp thêm isEmail() của class-validator.
 */
export const DOCTOR_EMAIL_REGEX =
  /^(?!\.)(?!.*\.\.)[A-Za-z0-9._%+-]+(?<!\.)@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,24}$/;

/** Chuyên khoa (khi chưa có danh mục để đối chiếu): có chữ cái, chỉ gồm chữ/số và & , ( ) / . - */
export const DOCTOR_SPECIALTY_TEXT_REGEX =
  /^(?=.*\p{L})[\p{L}\p{M}\p{N}\s&,()/.-]+$/u;

export function cleanSingleLine(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value
    .normalize('NFC')
    // eslint-disable-next-line no-control-regex -- loại ký tự điều khiển/zero-width do copy-paste
    .replace(/[\u0000-\u001f\u007f\u200b-\u200d\ufeff]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function cleanMultiline(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value
    .normalize('NFC')
    .replace(/\r\n?/g, '\n')
    // eslint-disable-next-line no-control-regex -- loại ký tự điều khiển, giữ lại xuống dòng
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u200b-\u200d\ufeff]/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function normalizeDoctorEmail(value: unknown): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

export function isValidDoctorEmail(email: string): boolean {
  return (
    email.length > 0 &&
    email.length <= DOCTOR_EMAIL_MAX &&
    DOCTOR_EMAIL_REGEX.test(email) &&
    isEmail(email)
  );
}

export function validateDoctorName(name: string): string | null {
  if (!name) return 'Thiếu họ và tên bác sĩ';
  if (name.length < DOCTOR_NAME_MIN || name.length > DOCTOR_NAME_MAX) {
    return `Họ và tên bác sĩ phải từ ${DOCTOR_NAME_MIN} đến ${DOCTOR_NAME_MAX} ký tự`;
  }
  if (!DOCTOR_NAME_REGEX.test(name)) {
    return 'Họ và tên bác sĩ chỉ gồm chữ cái, khoảng trắng và dấu . \' - (không chứa chữ số hoặc ký tự đặc biệt)';
  }
  return null;
}

export function validateDoctorEmail(email: string): string | null {
  if (!email) return 'Thiếu email';
  if (email.length > DOCTOR_EMAIL_MAX) {
    return `Email tối đa ${DOCTOR_EMAIL_MAX} ký tự`;
  }
  if (!isValidDoctorEmail(email)) {
    return 'Email không đúng định dạng hợp lệ (VD: ten.bacsi@benhvien.vn)';
  }
  return null;
}

/** Đọc số năm kinh nghiệm từ chuỗi (Excel/biểu mẫu). Trống → 0. */
export function parseExperienceYears(
  raw: string | number | null | undefined,
): { value: number; error: string | null } {
  if (raw === null || raw === undefined) return { value: 0, error: null };
  const text = String(raw).trim();
  if (text === '') return { value: 0, error: null };
  if (!/^-?\d+(?:\.0+)?$/.test(text)) {
    return { value: 0, error: 'Số năm kinh nghiệm phải là số nguyên' };
  }
  const parsed = Number(text);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > DOCTOR_EXPERIENCE_MAX) {
    return {
      value: 0,
      error: `Số năm kinh nghiệm phải từ 0 đến ${DOCTOR_EXPERIENCE_MAX}`,
    };
  }
  return { value: parsed, error: null };
}

/* ------------------------------------------------------------------ */
/* Học hàm / Học vị                                                    */
/* ------------------------------------------------------------------ */

type DegreeCode = 'BS' | 'BSNT' | 'THS' | 'CKI' | 'CKII' | 'TS';
type AcademicCode = 'PGS' | 'GS';

const DEGREE_RANK: Record<DegreeCode, number> = {
  BS: 1,
  BSNT: 2,
  THS: 3,
  CKI: 4,
  CKII: 5,
  TS: 6,
};

const DEGREE_LABEL: Record<DegreeCode, string> = {
  BS: 'BS',
  BSNT: 'BSNT',
  THS: 'ThS.BS',
  CKI: 'BS.CKI',
  CKII: 'BS.CKII',
  TS: 'TS.BS',
};

/** Các giá trị chuẩn hiển thị trong dropdown (frontend + file mẫu Excel). */
export const CANONICAL_DOCTOR_TITLE_OPTIONS = [
  'BS',
  'BSNT',
  'ThS.BS',
  'BS.CKI',
  'BS.CKII',
  'TS.BS',
  'PGS.TS.BS',
  'GS.TS.BS',
] as const;

export interface ParsedDoctorTitle {
  /** Nhãn chuẩn lưu DB, VD "PGS.TS.BS", "BS.CKI" */
  label: string;
  degreeCode?: DegreeCode;
  academicCode?: AcademicCode;
  /** Trình độ dùng để tính giá (ưu tiên học hàm GS/PGS) */
  doctorDegree: DoctorDegree;
}

function stripVietnamese(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D');
}

const TITLE_PHRASES: Array<[RegExp, string]> = [
  [/\bPHO GIAO SU\b/g, ' PGS '],
  [/\bGIAO SU\b/g, ' GS '],
  [/\bTIEN SI\b/g, ' TS '],
  [/\bTHAC SI\b/g, ' THS '],
  [/\b(?:BAC SI )?NOI TRU\b/g, ' BSNT '],
  [/\b(?:BAC SI )?CHUYEN KHOA (?:II|2)\b/g, ' CKII '],
  [/\b(?:BAC SI )?CHUYEN KHOA (?:I|1)\b/g, ' CKI '],
  [/\bBAC SI(?: DA KHOA)?\b/g, ' BS '],
  [/\b(?:Y KHOA|Y HOC)\b/g, ' '],
];

const TITLE_TOKEN_MAP: Record<string, Array<DegreeCode | AcademicCode>> = {
  BS: ['BS'],
  BSNT: ['BSNT'],
  NT: ['BSNT'],
  THS: ['THS'],
  THSBS: ['THS'],
  CKI: ['CKI'],
  CK1: ['CKI'],
  BSCKI: ['CKI'],
  BSCK1: ['CKI'],
  CKII: ['CKII'],
  CK2: ['CKII'],
  BSCKII: ['CKII'],
  BSCK2: ['CKII'],
  TS: ['TS'],
  TSBS: ['TS'],
  PGS: ['PGS'],
  PGSTS: ['PGS', 'TS'],
  PGSTSBS: ['PGS', 'TS'],
  GS: ['GS'],
  GSTS: ['GS', 'TS'],
  GSTSBS: ['GS', 'TS'],
};

/**
 * Nhận diện học hàm/học vị. Chỉ chấp nhận các ký hiệu/cụm từ chuẩn
 * (BS, BSNT, ThS, CKI, CKII, TS, PGS, GS và tên tiếng Việt đầy đủ).
 * Trả về null nếu có bất kỳ thành phần nào không nhận diện được.
 */
export function parseDoctorTitle(raw: string): ParsedDoctorTitle | null {
  const cleaned = cleanSingleLine(raw);
  if (!cleaned || cleaned.length > DOCTOR_ACADEMIC_TITLE_MAX) return null;

  let text = ` ${stripVietnamese(cleaned).toUpperCase()} `;
  text = text.replace(/[.,;:/\\\-–_()]+/g, ' ').replace(/\s+/g, ' ');
  for (const [pattern, replacement] of TITLE_PHRASES) {
    text = text.replace(pattern, replacement);
  }
  const tokens = text.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return null;

  let degreeCode: DegreeCode | undefined;
  let academicCode: AcademicCode | undefined;
  for (const token of tokens) {
    const mapped = TITLE_TOKEN_MAP[token];
    if (!mapped) return null;
    for (const code of mapped) {
      if (code === 'PGS' || code === 'GS') {
        if (!academicCode || code === 'GS') academicCode = code;
      } else if (!degreeCode || DEGREE_RANK[code] > DEGREE_RANK[degreeCode]) {
        degreeCode = code;
      }
    }
  }

  let label: string;
  if (academicCode) {
    const degreePart =
      !degreeCode || degreeCode === 'BS' || degreeCode === 'TS'
        ? 'TS.BS'
        : DEGREE_LABEL[degreeCode];
    label = `${academicCode}.${degreePart}`;
    // GS/PGS luôn kèm học vị Tiến sĩ theo quy định phong học hàm
    if (!degreeCode || degreeCode === 'BS') degreeCode = 'TS';
  } else {
    label = DEGREE_LABEL[degreeCode!];
  }

  return {
    label,
    ...(degreeCode ? { degreeCode } : {}),
    ...(academicCode ? { academicCode } : {}),
    doctorDegree: (academicCode ?? degreeCode) as DoctorDegree,
  };
}

export const DOCTOR_TITLE_HINT =
  'Học hàm / học vị không hợp lệ. Chọn một trong: ' +
  CANONICAL_DOCTOR_TITLE_OPTIONS.join(', ');

/* ------------------------------------------------------------------ */
/* Chuyên khoa                                                         */
/* ------------------------------------------------------------------ */

export interface SpecialtyCatalogRow {
  id: string;
  code: string;
  nameVi: string;
  shortName?: string | null;
}

export function normalizeSpecialtyKey(raw: string): string {
  return stripVietnamese(cleanSingleLine(raw))
    .toLowerCase()
    .replace(/&/g, ' va ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^(?:khoa|chuyen khoa|phong kham) /, '')
    .trim();
}

/** Tên gọi phổ biến / tên cũ (kể cả gợi ý trong file mẫu cũ) → mã danh mục chuẩn. */
const SPECIALTY_ALIASES: Record<string, string> = {
  'y hoc gia dinh': 'FAMILY_MEDICINE',
  'bac si gia dinh': 'FAMILY_MEDICINE',
  'gia dinh': 'FAMILY_MEDICINE',
  'y te gia dinh': 'FAMILY_MEDICINE',
  'cap cuu va y te gia dinh': 'FAMILY_MEDICINE',
  noi: 'INTERNAL_MEDICINE',
  'noi khoa': 'INTERNAL_MEDICINE',
  'noi tong quat': 'INTERNAL_MEDICINE',
  'noi tong hop': 'INTERNAL_MEDICINE',
  nhi: 'PEDIATRICS',
  'nhi khoa': 'PEDIATRICS',
  'lao khoa': 'GERIATRICS',
  'lao khoa va benh man tinh': 'GERIATRICS',
  'tim mach': 'CARDIOLOGY',
  'tim mach va chuyen hoa': 'CARDIOLOGY',
  san: 'OBSTETRICS_GYNECOLOGY',
  'san khoa': 'OBSTETRICS_GYNECOLOGY',
  'phu san': 'OBSTETRICS_GYNECOLOGY',
  'san phu khoa': 'OBSTETRICS_GYNECOLOGY',
  'co xuong khop': 'RHEUMATOLOGY',
  'phuc hoi chuc nang': 'REHABILITATION',
  'tai mui hong': 'ENT',
  'ho hap': 'PULMONOLOGY',
  'y hoc co truyen': 'TRADITIONAL_MEDICINE',
  'dong y': 'TRADITIONAL_MEDICINE',
  'y hoc co truyen va duong sinh': 'TRADITIONAL_MEDICINE',
  'noi tiet': 'ENDOCRINOLOGY',
  'dai thao duong': 'ENDOCRINOLOGY',
  'noi tiet va dai thao duong': 'ENDOCRINOLOGY',
  'da lieu': 'DERMATOLOGY',
  'tam than': 'PSYCHIATRY',
  'suc khoe tam than': 'PSYCHIATRY',
  'tam than va suc khoe tam than': 'PSYCHIATRY',
  'dinh duong': 'CLINICAL_NUTRITION',
  'dinh duong lam sang': 'CLINICAL_NUTRITION',
  'hoi suc cap cuu': 'EMERGENCY_MEDICINE',
  'hoi suc cap cuu va chong doc': 'EMERGENCY_MEDICINE',
  'cap cuu': 'EMERGENCY_MEDICINE',
  'tieu hoa': 'GASTROENTEROLOGY',
  'noi tieu hoa': 'GASTROENTEROLOGY',
  'tieu hoa gan mat': 'GASTROENTEROLOGY',
  than: 'NEPHROLOGY',
  'than tiet nieu': 'NEPHROLOGY',
  'noi than': 'NEPHROLOGY',
  'than hoc': 'NEPHROLOGY',
  'than kinh': 'NEUROLOGY',
  'noi than kinh': 'NEUROLOGY',
  'truyen nhiem': 'INFECTIOUS_DISEASES',
  'benh nhiet doi': 'INFECTIOUS_DISEASES',
  'huyet hoc': 'HEMATOLOGY',
  'huyet hoc truyen mau': 'HEMATOLOGY',
  'lao va benh phoi': 'TUBERCULOSIS',
  'lao phoi': 'TUBERCULOSIS',
  'benh phoi': 'TUBERCULOSIS',
  mat: 'OPHTHALMOLOGY',
  'nhan khoa': 'OPHTHALMOLOGY',
  'rang ham mat': 'DENTISTRY',
  'nha khoa': 'DENTISTRY',
  'ung buou': 'ONCOLOGY',
  'ung thu': 'ONCOLOGY',
  ngoai: 'GENERAL_SURGERY',
  'ngoai khoa': 'GENERAL_SURGERY',
  'ngoai tong quat': 'GENERAL_SURGERY',
};

export function matchSpecialtyInCatalog<T extends SpecialtyCatalogRow>(
  raw: string,
  catalog: T[],
): T | null {
  const key = normalizeSpecialtyKey(raw);
  if (!key) return null;
  for (const row of catalog) {
    if (
      normalizeSpecialtyKey(row.nameVi) === key ||
      (row.shortName && normalizeSpecialtyKey(row.shortName) === key) ||
      row.code.toLowerCase().replace(/_/g, ' ') === key
    ) {
      return row;
    }
  }
  const aliasCode = SPECIALTY_ALIASES[key];
  if (aliasCode) {
    return catalog.find((row) => row.code === aliasCode) ?? null;
  }
  return null;
}

export function validateSpecialtyText(text: string): string | null {
  if (text.length < 2 || text.length > DOCTOR_SPECIALTY_MAX) {
    return `Chuyên khoa phải từ 2 đến ${DOCTOR_SPECIALTY_MAX} ký tự`;
  }
  if (!DOCTOR_SPECIALTY_TEXT_REGEX.test(text)) {
    return 'Chuyên khoa chỉ gồm chữ, số và các ký tự & , ( ) / . -';
  }
  return null;
}

export function buildSpecialtyNotInCatalogMessage(
  raw: string,
  catalog: SpecialtyCatalogRow[],
): string {
  const names = catalog.map((r) => r.nameVi).join(', ');
  return `Chuyên khoa "${raw}" không có trong danh mục hệ thống. Chọn một trong: ${names}`;
}
