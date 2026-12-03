import { HttpStatus } from '@nestjs/common';
import * as ExcelJS from 'exceljs';
import {
  DrugCatalogErrorCode,
  ValidationIssue,
} from '../../core/constants/error-codes.constant';
import { BaseApiException } from '../../core/exceptions/api.exception';

export interface DavDrugRow {
  registrationNumber: string;
  brandName: string;
  activeIngredient: string;
  strength: string;
  dosageForm: string;
  packaging?: string;
  manufacturer?: string;
  unit: string;
}

const REQUIRED_COLUMNS = [
  'Số GPLH',
  'Tên thuốc',
  'Hoạt chất',
  'Hàm lượng',
  'Dạng bào chế',
] as const;

function cellText(cell: ExcelJS.CellValue): string {
  if (cell == null) return '';
  if (
    typeof cell === 'string' ||
    typeof cell === 'number' ||
    typeof cell === 'boolean'
  ) {
    return String(cell).trim();
  }
  if (
    typeof cell === 'object' &&
    'text' in cell &&
    typeof cell.text === 'string'
  ) {
    return cell.text.trim();
  }
  return '';
}

export function inferUnit(dosageForm: string, packaging?: string): string {
  const form = (dosageForm ?? '').toLowerCase();
  const pack = (packaging ?? '').toLowerCase();
  const combined = `${form} ${pack}`;

  if (
    combined.includes('gói') ||
    combined.includes('sachet') ||
    ((form.includes('bột') || form.includes('cốm')) &&
      !combined.includes('lọ') &&
      !combined.includes('chai'))
  ) {
    return 'Gói';
  }
  if (combined.includes('ống')) return 'Ống';
  if (
    combined.includes('tuýp') ||
    form.includes('kem') ||
    form.includes('gel') ||
    form.includes('thuốc mỡ')
  ) {
    return 'Tuýp';
  }
  if (
    combined.includes('chai') ||
    form.includes('siro') ||
    form.includes('nhũ dịch') ||
    form.includes('hỗn dịch uống') ||
    form.includes('dung dịch uống')
  ) {
    return 'Chai';
  }
  if (
    combined.includes('lọ') ||
    form.includes('nhỏ mắt') ||
    form.includes('nhỏ mũi') ||
    form.includes('xịt')
  ) {
    return 'Lọ';
  }
  if (combined.includes('miếng dán')) return 'Miếng';
  if (
    combined.includes('viên') ||
    combined.includes('vỉ') ||
    form.includes('nang') ||
    form.includes('nén')
  ) {
    return 'Viên';
  }
  return dosageForm.slice(0, 50) || 'Đơn vị';
}

export async function parseDavExcel(buffer: Buffer): Promise<{
  rows: DavDrugRow[];
  errors: Array<{ row: number; message: string }>;
}> {
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(buffer as unknown as ArrayBuffer);
  } catch {
    throw new BaseApiException({
      errorCode: DrugCatalogErrorCode.DRUG_IMPORT_INVALID_FILE,
      status: HttpStatus.BAD_REQUEST,
      message: 'File tải lên không phải định dạng Excel (.xlsx) hợp lệ.',
      detail: 'File tải lên không phải định dạng Excel (.xlsx) hợp lệ.',
      invalidParams: [
        {
          field: 'file',
          issue: ValidationIssue.INVALID_FORMAT,
          message: 'Chỉ nhận file Excel (.xlsx) hợp lệ.',
        },
      ],
    });
  }

  const ws = wb.worksheets[0];
  if (!ws) {
    throw new BaseApiException({
      errorCode: DrugCatalogErrorCode.DRUG_IMPORT_INVALID_FILE,
      status: HttpStatus.BAD_REQUEST,
      message: 'File Excel không có trang tính nào.',
      detail: 'File Excel không có trang tính nào.',
    });
  }

  const headerRow = ws.getRow(1);
  const colIndexByName = new Map<string, number>();
  headerRow.eachCell((cell, colNumber) => {
    const label = cellText(cell.value);
    if (label) colIndexByName.set(label, colNumber);
  });

  const missingCols = REQUIRED_COLUMNS.filter(
    (col) => !colIndexByName.has(col),
  );
  if (missingCols.length > 0) {
    const msg = `File Excel thiếu cột bắt buộc: ${missingCols.join(', ')}.`;
    throw new BaseApiException({
      errorCode: DrugCatalogErrorCode.DRUG_IMPORT_MISSING_COLUMNS,
      status: HttpStatus.UNPROCESSABLE_ENTITY,
      message: msg,
      detail: msg,
      invalidParams: [
        {
          field: 'file',
          issue: ValidationIssue.REQUIRED,
          message: msg,
        },
      ],
    });
  }

  const byReg = new Map<string, DavDrugRow>();
  const errors: Array<{ row: number; message: string }> = [];

  for (let rowNum = 2; rowNum <= ws.rowCount; rowNum += 1) {
    const row = ws.getRow(rowNum);
    const get = (colName: string) => {
      const idx = colIndexByName.get(colName);
      return idx ? cellText(row.getCell(idx).value) : '';
    };

    const reg = get('Số GPLH').trim().toUpperCase();
    const brandName = get('Tên thuốc');
    const activeIngredient = get('Hoạt chất');
    const strength = get('Hàm lượng');
    const dosageForm = get('Dạng bào chế');
    const packaging = get('Quy cách đóng gói') || undefined;
    const manufacturer = get('Công ty sản xuất') || undefined;

    if (!reg && !brandName && !activeIngredient) continue;
    if (!reg) {
      errors.push({ row: rowNum, message: 'Thiếu Số GPLH.' });
      continue;
    }
    if (!brandName) {
      errors.push({ row: rowNum, message: 'Thiếu Tên thuốc.' });
      continue;
    }

    byReg.set(reg, {
      registrationNumber: reg,
      brandName,
      activeIngredient: activeIngredient || brandName,
      strength: strength || '—',
      dosageForm: dosageForm || 'Viên',
      packaging,
      manufacturer,
      unit: inferUnit(dosageForm, packaging),
    });
  }

  return { rows: Array.from(byReg.values()), errors };
}
