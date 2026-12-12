import { BadRequestException } from '@nestjs/common';
import ExcelJS from 'exceljs';
import {
  MAX_BULK_IMPORT_FILE_BYTES,
  MAX_BULK_IMPORT_READ_ROWS,
  type BulkDoctorInvalidRowDto,
  type BulkDoctorNormalizedRowDto,
} from '../dtos/bulk-import-doctors.dto';
import {
  normalizeVietnameseMobilePhone,
  VN_MOBILE_PHONE_REGEX,
} from './vietnamese-phone.util';
import {
  CANONICAL_DOCTOR_TITLE_OPTIONS,
  cleanMultiline,
  cleanSingleLine,
  DEFAULT_DOCTOR_SPECIALTY_NAME,
  DOCTOR_ACADEMIC_TITLE_MAX,
  DOCTOR_BIO_MAX,
  DOCTOR_TITLE_HINT,
  normalizeDoctorEmail,
  parseDoctorTitle,
  parseExperienceYears,
  validateDoctorEmail,
  validateDoctorName,
  validateSpecialtyText,
} from './doctor-provision-validation.util';

export { normalizeVietnameseMobilePhone };

export const DEFAULT_DOCTOR_SPECIALTY = DEFAULT_DOCTOR_SPECIALTY_NAME;

/** Danh sách dự phòng khi chưa đọc được danh mục chuyên khoa từ CSDL. */
export const SUGGESTED_SPECIALTIES = [
  'Y học gia đình',
  'Nội tổng quát',
  'Nhi khoa',
  'Lão khoa & Bệnh mạn tính',
  'Tim mạch & Chuyển hóa',
  'Nội tiết & Đái tháo đường',
] as const;

export const SUGGESTED_ACADEMIC_TITLES = CANONICAL_DOCTOR_TITLE_OPTIONS;

export interface DoctorImportTemplateOptions {
  /** Tên chuyên khoa đang hoạt động trong danh mục CSDL */
  specialties?: readonly string[];
  /** Học hàm / học vị chuẩn */
  academicTitles?: readonly string[];
}

/** Một dòng thông tin bác sĩ đã được kiểm tra (chưa đối chiếu danh mục chuyên khoa). */
export interface ValidatedDoctorFields {
  doctorName: string;
  email: string;
  phone: string;
  /** Chuyên khoa người dùng nhập (đã làm sạch); rỗng → mặc định */
  specialty: string;
  /** Nhãn học hàm/học vị chuẩn hoá, VD "BS.CKI" */
  academicTitle?: string;
  experienceYears: number;
  bio?: string;
}

/**
 * Validate các trường của 1 bác sĩ (dùng chung cho Excel preview & confirm).
 * Trả về danh sách lỗi tiếng Việt; rỗng nghĩa là hợp lệ.
 */
export function validateDoctorProvisionFields(raw: {
  doctorName?: unknown;
  email?: unknown;
  phone?: unknown;
  specialty?: unknown;
  academicTitle?: unknown;
  experienceYears?: unknown;
  bio?: unknown;
}): {
  errors: string[];
  fieldErrors: Array<{ field: keyof ValidatedDoctorFields; message: string }>;
  value: ValidatedDoctorFields;
} {
  const fieldErrors: Array<{
    field: keyof ValidatedDoctorFields;
    message: string;
  }> = [];
  const errors = {
    push: (field: keyof ValidatedDoctorFields, message: string) =>
      fieldErrors.push({ field, message }),
  };
  const doctorName = cleanSingleLine(raw.doctorName);
  const email = normalizeDoctorEmail(raw.email);
  const phone = normalizeVietnameseMobilePhone(
    typeof raw.phone === 'string' || typeof raw.phone === 'number'
      ? String(raw.phone)
      : '',
  );
  const specialtyInput = cleanSingleLine(raw.specialty);
  const titleInput = cleanSingleLine(raw.academicTitle);
  const bio = cleanMultiline(raw.bio);

  const nameError = validateDoctorName(doctorName);
  if (nameError) errors.push('doctorName', nameError);

  const emailError = validateDoctorEmail(email);
  if (emailError) errors.push('email', emailError);

  if (!phone) {
    errors.push('phone', 'Thiếu số điện thoại');
  } else if (!VN_MOBILE_PHONE_REGEX.test(phone)) {
    errors.push(
      'phone',
      'Số điện thoại không đúng định dạng di động Việt Nam (10 số, bắt đầu 03/05/07/08/09)',
    );
  }

  if (specialtyInput) {
    const specialtyError = validateSpecialtyText(specialtyInput);
    if (specialtyError) errors.push('specialty', specialtyError);
  }

  let academicTitle: string | undefined;
  if (titleInput) {
    if (titleInput.length > DOCTOR_ACADEMIC_TITLE_MAX) {
      errors.push(
        'academicTitle',
        `Học hàm / học vị tối đa ${DOCTOR_ACADEMIC_TITLE_MAX} ký tự`,
      );
    } else {
      const parsedTitle = parseDoctorTitle(titleInput);
      if (!parsedTitle) errors.push('academicTitle', DOCTOR_TITLE_HINT);
      else academicTitle = parsedTitle.label;
    }
  }

  if (bio.length > DOCTOR_BIO_MAX) {
    errors.push('bio', `Tiểu sử chuyên môn tối đa ${DOCTOR_BIO_MAX} ký tự`);
  }

  const experience = parseExperienceYears(
    typeof raw.experienceYears === 'number' ||
      typeof raw.experienceYears === 'string'
      ? raw.experienceYears
      : undefined,
  );
  if (experience.error) errors.push('experienceYears', experience.error);

  return {
    errors: fieldErrors.map((e) => e.message),
    fieldErrors,
    value: {
      doctorName,
      email,
      phone,
      specialty: specialtyInput,
      ...(academicTitle ? { academicTitle } : {}),
      experienceYears: experience.value,
      ...(bio ? { bio } : {}),
    },
  };
}

export type ParsedExcelRowResult =
  | {
      isValid: true;
      row: BulkDoctorNormalizedRowDto;
    }
  | {
      isValid: false;
      invalidRow: BulkDoctorInvalidRowDto;
    };

export interface ParsedDoctorsExcelResult {
  totalReadRows: number;
  rows: ParsedExcelRowResult[];
}

type MappedColumnField =
  | 'doctorName'
  | 'email'
  | 'phone'
  | 'specialty'
  | 'academicTitle'
  | 'experienceYears'
  | 'bio';

const HEADER_ALIASES: Record<string, MappedColumnField> = {
  'ho va ten': 'doctorName',
  'ho ten': 'doctorName',
  'ten bac si': 'doctorName',
  doctorname: 'doctorName',
  fullname: 'doctorName',
  email: 'email',
  'email dang nhap': 'email',
  'so dien thoai': 'phone',
  sdt: 'phone',
  'dien thoai': 'phone',
  phone: 'phone',
  'chuyen khoa': 'specialty',
  'khoa phong': 'specialty',
  'khoa phong chuyen mon': 'specialty',
  specialty: 'specialty',
  'hoc ham hoc vi': 'academicTitle',
  'hoc ham / hoc vi': 'academicTitle',
  'hoc vi / hoc ham': 'academicTitle',
  'hoc vi': 'academicTitle',
  'hoc ham': 'academicTitle',
  academictitle: 'academicTitle',
  'so nam kinh nghiem': 'experienceYears',
  'kinh nghiem': 'experienceYears',
  'nam kinh nghiem': 'experienceYears',
  experienceyears: 'experienceYears',
  'tieu su chuyen mon': 'bio',
  'tieu su': 'bio',
  bio: 'bio',
};

function normalizeHeaderKey(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .replace(/\(\*\)/g, '')
    .replace(/[^a-zA-Z0-9/\s]/g, ' ')
    .replace(/\s*\/\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

export function extractExcelCellText(value: ExcelJS.CellValue): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value).trim();
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (typeof value === 'object') {
    if ('text' in value && typeof value.text === 'string') {
      return value.text.trim();
    }
    if ('richText' in value && Array.isArray(value.richText)) {
      return value.richText
        .map((part: any) => part?.text ?? '')
        .join('')
        .trim();
    }
    if (
      'result' in value &&
      value.result !== undefined &&
      value.result !== null
    ) {
      if (typeof value.result === 'object' && 'error' in value.result) {
        return '';
      }
      return String(value.result).trim();
    }
    if ('hyperlink' in value && typeof value.hyperlink === 'string') {
      return value.hyperlink.replace(/^mailto:/i, '').trim();
    }
  }
  return String(value).trim();
}

export function normalizeEmailValue(raw: string): string {
  return raw.trim().toLowerCase();
}

function appendDoctorImportGuideSheet(
  workbook: ExcelJS.Workbook,
  specialties: readonly string[],
  academicTitles: readonly string[],
): void {
  const guideSheet = workbook.addWorksheet('Hướng dẫn');
  guideSheet.columns = [
    { header: 'Mục', key: 'topic', width: 28 },
    { header: 'Quy định & Ví dụ', key: 'detail', width: 80 },
  ];

  const guideHeader = guideSheet.getRow(1);
  guideHeader.eachCell((cell: ExcelJS.Cell) => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF0F3A5D' },
    };
  });

  const guideRows = [
    [
      'Các cột bắt buộc (*)',
      'Họ và tên (*), Email (*), Số điện thoại (*) không được để trống.',
    ],
    [
      'Giới hạn tệp & lượt tạo',
      'Định dạng .xlsx, dung lượng <= 2MB, đọc tối đa 100 dòng dữ liệu mỗi tệp; mỗi lượt xác nhận khởi tạo tối đa 30 bác sĩ mới.',
    ],
    [
      'Tái sử dụng file cũ',
      'Nếu bạn giữ nguyên bác sĩ đã tạo ở lần trước trong file này (trùng cả Email và Số điện thoại tại chính CSYT), hệ thống sẽ tự động bỏ qua an toàn.',
    ],
    [
      'Họ và tên',
      '2–100 ký tự, chỉ gồm chữ cái (có dấu), khoảng trắng và dấu . \' -. Không chứa chữ số/ký tự đặc biệt. Không cần ghi học vị vào tên (đã có cột Học hàm / Học vị).',
    ],
    [
      'Email',
      'Email đăng nhập duy nhất, tối đa 150 ký tự, đúng định dạng (VD: ten.bacsi@benhvien.vn). Không trùng với tài khoản đã có trên hệ thống.',
    ],
    [
      'Số điện thoại',
      'Định dạng di động Việt Nam (10 số bắt đầu 03, 05, 07, 08, 09). Cột đã cài sẵn định dạng Text để không bị mất số 0 đầu. Không trùng với tài khoản đã có.',
    ],
    [
      'Chuyên khoa',
      `Chọn từ danh sách thả xuống (theo danh mục hệ thống): ${specialties.join('; ')}. Nếu để trống, mặc định là "${DEFAULT_DOCTOR_SPECIALTY}".`,
    ],
    [
      'Học hàm / Học vị',
      `Không bắt buộc. Chọn từ danh sách thả xuống: ${academicTitles.join('; ')}.`,
    ],
    [
      'Số năm kinh nghiệm',
      'Số nguyên từ 0 đến 60. Nếu để trống, mặc định là 0.',
    ],
    [
      'Tiểu sử chuyên môn',
      'Không bắt buộc, tối đa 2000 ký tự.',
    ],
    [
      'Ví dụ 1 dòng hợp lệ',
      `Nguyễn Văn An | bs.an@benhvien.vn | 0912345678 | ${specialties[0] ?? DEFAULT_DOCTOR_SPECIALTY} | BS.CKI | 8 | 8 năm kinh nghiệm khám gia đình`,
    ],
  ];

  guideRows.forEach((row) => guideSheet.addRow(row));
}

export async function buildDoctorImportTemplateWorkbookBuffer(
  options: DoctorImportTemplateOptions = {},
): Promise<Buffer> {
  const specialties =
    options.specialties && options.specialties.length > 0
      ? options.specialties
      : SUGGESTED_SPECIALTIES;
  const academicTitles =
    options.academicTitles && options.academicTitles.length > 0
      ? options.academicTitles
      : SUGGESTED_ACADEMIC_TITLES;
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'FamiDoc';
  workbook.created = new Date();

  const sheet = workbook.addWorksheet('Danh sách bác sĩ', {
    views: [{ state: 'frozen', ySplit: 1 }],
  });

  sheet.columns = [
    { header: 'Họ và tên (*)', key: 'doctorName', width: 28 },
    { header: 'Email (*)', key: 'email', width: 30 },
    {
      header: 'Số điện thoại (*)',
      key: 'phone',
      width: 20,
      style: { numFmt: '@' },
    },
    { header: 'Chuyên khoa', key: 'specialty', width: 28 },
    { header: 'Học hàm / Học vị', key: 'academicTitle', width: 20 },
    { header: 'Số năm kinh nghiệm', key: 'experienceYears', width: 20 },
    { header: 'Tiểu sử chuyên môn', key: 'bio', width: 42 },
  ];

  const headerRow = sheet.getRow(1);
  headerRow.height = 26;
  headerRow.eachCell((cell: ExcelJS.Cell) => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 11 };
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF0037C1' },
    };
    cell.alignment = {
      vertical: 'middle',
      horizontal: 'center',
      wrapText: true,
    };
    cell.border = {
      top: { style: 'thin', color: { argb: 'FFCBD5E1' } },
      bottom: { style: 'thin', color: { argb: 'FFCBD5E1' } },
      left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
      right: { style: 'thin', color: { argb: 'FFCBD5E1' } },
    };
  });

  // Danh mục đặt ở sheet ẩn để dropdown không bị giới hạn 255 ký tự của Excel
  const listSheet = workbook.addWorksheet('DanhMuc', { state: 'veryHidden' });
  listSheet.getCell(1, 1).value = 'Chuyên khoa';
  listSheet.getCell(1, 2).value = 'Học hàm / Học vị';
  specialties.forEach((name, idx) => {
    listSheet.getCell(idx + 2, 1).value = name;
  });
  academicTitles.forEach((title, idx) => {
    listSheet.getCell(idx + 2, 2).value = title;
  });
  const specialtyFormula = `DanhMuc!$A$2:$A$${specialties.length + 1}`;
  const academicFormula = `DanhMuc!$B$2:$B$${academicTitles.length + 1}`;

  for (let rowIdx = 2; rowIdx <= MAX_BULK_IMPORT_READ_ROWS + 1; rowIdx += 1) {
    const phoneCell = sheet.getCell(rowIdx, 3);
    phoneCell.numFmt = '@';

    const specialtyCell = sheet.getCell(rowIdx, 4);
    specialtyCell.dataValidation = {
      type: 'list',
      allowBlank: true,
      showErrorMessage: true,
      errorStyle: 'stop',
      errorTitle: 'Chuyên khoa không hợp lệ',
      error: 'Vui lòng chọn chuyên khoa trong danh sách thả xuống.',
      formulae: [specialtyFormula],
    };

    const academicCell = sheet.getCell(rowIdx, 5);
    academicCell.dataValidation = {
      type: 'list',
      allowBlank: true,
      showErrorMessage: true,
      errorStyle: 'stop',
      errorTitle: 'Học hàm / học vị không hợp lệ',
      error: 'Vui lòng chọn học hàm / học vị trong danh sách thả xuống.',
      formulae: [academicFormula],
    };

    const expCell = sheet.getCell(rowIdx, 6);
    expCell.dataValidation = {
      type: 'whole',
      operator: 'between',
      allowBlank: true,
      showErrorMessage: true,
      errorStyle: 'stop',
      errorTitle: 'Số năm kinh nghiệm không hợp lệ',
      error: 'Nhập số nguyên từ 0 đến 60.',
      formulae: [0, 60],
    };
  }

  appendDoctorImportGuideSheet(workbook, specialties, academicTitles);

  const output = await workbook.xlsx.writeBuffer();
  return Buffer.isBuffer(output) ? output : Buffer.from(output);
}

function validateZipSignature(buffer: Buffer): boolean {
  return (
    buffer.length >= 4 &&
    buffer[0] === 0x50 &&
    buffer[1] === 0x4b &&
    (buffer[2] === 0x03 || buffer[2] === 0x05 || buffer[2] === 0x07)
  );
}

function buildDoctorImportColumnMap(
  headerRow: ExcelJS.Row,
): Map<number, MappedColumnField> {
  const columnMap = new Map<number, MappedColumnField>();
  headerRow.eachCell(
    { includeEmpty: false },
    (cell: ExcelJS.Cell, colNumber: number) => {
      const text = extractExcelCellText(cell.value);
      const normalized = normalizeHeaderKey(text);
      const mappedField = HEADER_ALIASES[normalized];
      if (
        mappedField &&
        !Array.from(columnMap.values()).includes(mappedField)
      ) {
        columnMap.set(colNumber, mappedField);
      }
    },
  );

  const mappedFields = new Set(columnMap.values());
  const missingHeaders: string[] = [];
  if (!mappedFields.has('doctorName')) missingHeaders.push('Họ và tên');
  if (!mappedFields.has('email')) missingHeaders.push('Email');
  if (!mappedFields.has('phone')) missingHeaders.push('Số điện thoại');

  if (missingHeaders.length > 0) {
    throw new BadRequestException(
      `File Excel thiếu cột bắt buộc ở dòng tiêu đề: ${missingHeaders.join(', ')}. Vui lòng dùng đúng file mẫu của hệ thống`,
    );
  }
  return columnMap;
}

function validateAndBuildParsedDoctorRow(
  rowNumber: number,
  rawValues: Record<MappedColumnField, string>,
): ParsedExcelRowResult {
  const { errors, value } = validateDoctorProvisionFields(rawValues);

  if (errors.length > 0) {
    return {
      isValid: false,
      invalidRow: {
        rowNumber,
        raw: {
          doctorName: rawValues.doctorName || undefined,
          email: rawValues.email || undefined,
          phone: rawValues.phone || undefined,
          specialty: rawValues.specialty || undefined,
          academicTitle: rawValues.academicTitle || undefined,
          experienceYears: rawValues.experienceYears || undefined,
          bio: rawValues.bio || undefined,
        },
        errors,
      },
    };
  }

  return {
    isValid: true,
    row: {
      rowNumber,
      doctorName: value.doctorName,
      email: value.email,
      phone: value.phone,
      specialty: value.specialty || DEFAULT_DOCTOR_SPECIALTY,
      ...(value.academicTitle ? { academicTitle: value.academicTitle } : {}),
      experienceYears: value.experienceYears,
      ...(value.bio ? { bio: value.bio } : {}),
    },
  };
}

export async function parseDoctorsExcelBuffer(
  buffer: Buffer,
  originalName?: string,
): Promise<ParsedDoctorsExcelResult> {
  if (!buffer || buffer.length === 0) {
    throw new BadRequestException(
      'Vui lòng chọn file Excel (.xlsx) hợp lệ để kiểm tra',
    );
  }
  if (buffer.length > MAX_BULK_IMPORT_FILE_BYTES) {
    throw new BadRequestException(
      'Dung lượng file Excel vượt quá giới hạn tối đa 2MB',
    );
  }
  if (originalName && !/\.xlsx$/i.test(originalName.trim())) {
    throw new BadRequestException(
      'Chỉ hỗ trợ định dạng file Excel (.xlsx). Vui lòng tải file mẫu chuẩn và lưu dưới dạng .xlsx',
    );
  }
  if (!validateZipSignature(buffer)) {
    throw new BadRequestException(
      'File tải lên không đúng định dạng .xlsx hợp lệ',
    );
  }

  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(buffer as unknown as ArrayBuffer);
  } catch {
    throw new BadRequestException(
      'Không thể đọc nội dung file Excel (.xlsx). File có thể bị hỏng hoặc sai định dạng',
    );
  }

  const worksheet = workbook.worksheets[0];
  if (!worksheet || worksheet.rowCount < 1) {
    throw new BadRequestException('File Excel không có dữ liệu');
  }

  const columnMap = buildDoctorImportColumnMap(worksheet.getRow(1));

  const parsedRows: ParsedExcelRowResult[] = [];
  let nonEmptyCount = 0;

  for (let rowNumber = 2; rowNumber <= worksheet.rowCount; rowNumber += 1) {
    const row = worksheet.getRow(rowNumber);
    const rawValues: Record<MappedColumnField, string> = {
      doctorName: '',
      email: '',
      phone: '',
      specialty: '',
      academicTitle: '',
      experienceYears: '',
      bio: '',
    };

    for (const [colNumber, field] of columnMap.entries()) {
      rawValues[field] = extractExcelCellText(row.getCell(colNumber).value);
    }

    const isBlankRow = Object.values(rawValues).every((v) => v === '');
    if (isBlankRow) continue;

    nonEmptyCount += 1;
    if (nonEmptyCount > MAX_BULK_IMPORT_READ_ROWS) {
      throw new BadRequestException(
        `Mỗi lần chỉ hỗ trợ đọc tối đa ${MAX_BULK_IMPORT_READ_ROWS} dòng dữ liệu. Vui lòng tách nhỏ danh sách để kiểm tra`,
      );
    }

    parsedRows.push(validateAndBuildParsedDoctorRow(rowNumber, rawValues));
  }

  if (nonEmptyCount === 0) {
    throw new BadRequestException(
      'File Excel chưa có dòng dữ liệu bác sĩ nào. Vui lòng nhập ít nhất 1 dòng',
    );
  }

  return {
    totalReadRows: nonEmptyCount,
    rows: parsedRows,
  };
}
