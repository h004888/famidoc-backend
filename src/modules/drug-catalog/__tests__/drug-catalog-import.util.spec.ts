import * as ExcelJS from 'exceljs';
import { BaseApiException } from '../../../core/exceptions/api.exception';
import { DrugCatalogErrorCode } from '../../../core/constants/error-codes.constant';
import { inferUnit, parseDavExcel } from '../drug-catalog-import.util';

async function buildWorkbookBuffer(
  headers: string[],
  rows: unknown[][],
): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('DanhMuc');
  ws.addRow(headers);
  for (const r of rows) {
    ws.addRow(r);
  }
  const arrBuf = await wb.xlsx.writeBuffer();
  return Buffer.from(arrBuf);
}

describe('parseDavExcel', () => {
  const validHeaders = [
    'Số GPLH',
    'Tên thuốc',
    'Hoạt chất',
    'Hàm lượng',
    'Dạng bào chế',
    'Quy cách đóng gói',
    'Công ty sản xuất',
  ];

  it('parse 2 hàng hợp lệ, ghi nhận lỗi thiếu Tên thuốc ở dòng 4, gộp trùng Số GPLH lấy hàng sau và chuẩn hóa trim().toUpperCase()', async () => {
    const buf = await buildWorkbookBuffer(validHeaders, [
      [
        ' vd-12345-20 ',
        'Paracetamol 500mg',
        'Paracetamol',
        '500mg',
        'Viên nén',
        'Hộp 10 vỉ',
        'Dược Hậu Giang',
      ],
      [
        'VD-99999-21',
        'Amoxicillin 500',
        'Amoxicillin',
        '500mg',
        'Viên nang',
        'Hộp 2 vỉ',
        'Imexpharm',
      ],
      [
        'VD-88888-22',
        '',
        'Ibuprofen',
        '400mg',
        'Viên nén',
        'Hộp 10 viên',
        'ABC',
      ],
      [
        'VD-12345-20',
        'Paracetamol Extra',
        'Paracetamol',
        '500mg',
        'Viên nén',
        'Hộp 20 vỉ',
        'DHG',
      ],
    ]);

    const result = await parseDavExcel(buf);
    expect(result.rows).toHaveLength(2);
    expect(result.rows[0]?.registrationNumber).toBe('VD-12345-20');
    expect(result.rows[0]?.brandName).toBe('Paracetamol Extra');
    expect(result.errors).toEqual([{ row: 4, message: 'Thiếu Tên thuốc.' }]);
  });

  it('file thiếu cột "Số GPLH" -> ném BaseApiException DRUG_IMPORT_MISSING_COLUMNS', async () => {
    const buf = await buildWorkbookBuffer(
      [
        'Tên thuốc',
        'Hoạt chất',
        'Hàm lượng',
        'Dạng bào chế',
        'Quy cách đóng gói',
        'Công ty sản xuất',
      ],
      [['Paracetamol', 'Paracetamol', '500mg', 'Viên nén', 'Hộp', 'DHG']],
    );

    await expect(parseDavExcel(buf)).rejects.toMatchObject({
      errorCode: DrugCatalogErrorCode.DRUG_IMPORT_MISSING_COLUMNS,
      invalidParams: [
        expect.objectContaining({
          field: 'file',
          message: expect.stringContaining('Số GPLH'),
        }),
      ],
    });
  });

  it('buffer không phải xlsx -> ném BaseApiException DRUG_IMPORT_INVALID_FILE', async () => {
    await expect(
      parseDavExcel(Buffer.from('not-an-excel-file')),
    ).rejects.toBeInstanceOf(BaseApiException);

    await expect(
      parseDavExcel(Buffer.from('not-an-excel-file')),
    ).rejects.toMatchObject({
      errorCode: DrugCatalogErrorCode.DRUG_IMPORT_INVALID_FILE,
    });
  });

  it('inferUnit suy luận đúng Gói, Ống, Chai, Lọ, Tuýp, Viên từ dạng bào chế và quy cách đóng gói', () => {
    expect(inferUnit('Thuốc bột sủi bọt', 'Hộp 12 gói x 606 mg')).toBe('Gói');
    expect(inferUnit('Cốm sủi bọt', 'Hộp 24 gói x 1g')).toBe('Gói');
    expect(inferUnit('Viên nén sủi bọt', 'Hộp 4 vỉ x 4 viên')).toBe('Viên');
    expect(inferUnit('Dung dịch tiêm', 'Hộp 10 ống x 2ml')).toBe('Ống');
    expect(inferUnit('Siro', 'Hộp 1 chai 60ml')).toBe('Chai');
    expect(inferUnit('Kem bôi da', 'Hộp 1 tuýp 15g')).toBe('Tuýp');
    expect(inferUnit('Bột pha tiêm', 'Hộp 1 lọ')).toBe('Lọ');
  });
});
