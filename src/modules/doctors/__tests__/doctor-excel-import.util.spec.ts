import { BadRequestException } from '@nestjs/common';
import ExcelJS from 'exceljs';
import {
  buildDoctorImportTemplateWorkbookBuffer,
  normalizeVietnameseMobilePhone,
  parseDoctorsExcelBuffer,
} from '../utils/doctor-excel-import.util';
import {
  MAX_BULK_IMPORT_FILE_BYTES,
  MAX_BULK_IMPORT_READ_ROWS,
} from '../dtos/bulk-import-doctors.dto';

async function createWorkbookBuffer(
  rows: Array<Array<string | number | undefined>>,
  headers: string[] = [
    'Họ và tên (*)',
    'Email (*)',
    'Số điện thoại (*)',
    'Chuyên khoa',
    'Học hàm / Học vị',
    'Số năm kinh nghiệm',
    'Tiểu sử chuyên môn',
  ],
): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Danh sách bác sĩ');
  ws.addRow(headers);
  for (const r of rows) {
    ws.addRow(r);
  }
  const buf = await wb.xlsx.writeBuffer();
  return Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
}

describe('doctor-excel-import.util', () => {
  it('tạo file mẫu .xlsx có 2 sheet, cột SĐT Text và dropdown gợi ý', async () => {
    const buffer = await buildDoctorImportTemplateWorkbookBuffer();
    expect(buffer[0]).toBe(0x50);
    expect(buffer[1]).toBe(0x4b);

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer as unknown as ArrayBuffer);

    expect(wb.worksheets.map((s) => s.name)).toEqual([
      'Danh sách bác sĩ',
      'DanhMuc',
      'Hướng dẫn',
    ]);
    const mainSheet = wb.worksheets[0];
    expect(mainSheet.getCell('C2').numFmt).toBe('@');
    expect(mainSheet.getCell('D2').dataValidation?.type).toBe('list');
    expect(mainSheet.getCell('D2').dataValidation?.showErrorMessage).toBe(true);
    expect(mainSheet.getCell('E2').dataValidation?.type).toBe('list');
    expect(mainSheet.getCell('F2').dataValidation?.type).toBe('whole');
  });

  it('chuẩn hóa SĐT mất số 0 đầu hoặc có +84/84 và khoảng trắng', () => {
    expect(normalizeVietnameseMobilePhone('912345678')).toBe('0912345678');
    expect(normalizeVietnameseMobilePhone('+84 912.345-678')).toBe(
      '0912345678',
    );
    expect(normalizeVietnameseMobilePhone('84987654321')).toBe('0987654321');
    expect(normalizeVietnameseMobilePhone('0345678901')).toBe('0345678901');
  });

  it('đọc file hợp lệ, chấp nhận chuyên khoa/học vị tùy chỉnh và mặc định khi bỏ trống', async () => {
    const buffer = await createWorkbookBuffer([
      [
        'BS. Nguyễn Văn An',
        '  BS.An@Hospital.VN ',
        912345678,
        'Chuyên khoa Tim mạch lão khoa',
        'TS.BS Nội trú',
        5,
        'Kinh nghiệm khám tại nhà',
      ],
      ['BS. Trần Thị Bình', 'binh@hospital.vn', '0987654321', '', '', '', ''],
    ]);

    const parsed = await parseDoctorsExcelBuffer(buffer, 'doctors.xlsx');
    expect(parsed.totalReadRows).toBe(2);
    expect(parsed.rows[0]).toEqual({
      isValid: true,
      row: {
        rowNumber: 2,
        doctorName: 'BS. Nguyễn Văn An',
        email: 'bs.an@hospital.vn',
        phone: '0912345678',
        specialty: 'Chuyên khoa Tim mạch lão khoa',
        academicTitle: 'TS.BS',
        experienceYears: 5,
        bio: 'Kinh nghiệm khám tại nhà',
      },
    });
    expect(parsed.rows[1]).toEqual({
      isValid: true,
      row: {
        rowNumber: 3,
        doctorName: 'BS. Trần Thị Bình',
        email: 'binh@hospital.vn',
        phone: '0987654321',
        specialty: 'Y học gia đình',
        experienceYears: 0,
      },
    });
  });

  it('báo lỗi từng dòng khi thiếu cột bắt buộc, sai email/SĐT hoặc kinh nghiệm âm', async () => {
    const buffer = await createWorkbookBuffer([
      ['A', 'khong-phai-email', '12345', '', '', -2, ''],
    ]);

    const parsed = await parseDoctorsExcelBuffer(buffer, 'invalid.xlsx');
    expect(parsed.totalReadRows).toBe(1);
    expect(parsed.rows[0].isValid).toBe(false);
    if (!parsed.rows[0].isValid) {
      expect(parsed.rows[0].invalidRow.errors).toEqual(
        expect.arrayContaining([
          expect.stringContaining('2 đến 100 ký tự'),
          expect.stringContaining('Email không đúng định dạng'),
          expect.stringContaining('Số điện thoại không đúng định dạng'),
          expect.stringContaining('Số năm kinh nghiệm phải từ 0 đến 60'),
        ]),
      );
    }
  });

  it('dùng danh mục CSDL cho dropdown file mẫu (sheet ẩn, không giới hạn 255 ký tự)', async () => {
    const specialties = [
      'Y học gia đình',
      'Nội tổng quát',
      'Nhi khoa',
      'Lão khoa & Bệnh mạn tính',
      'Tim mạch & Chuyển hóa',
      'Sản Phụ khoa',
      'Cơ Xương Khớp',
      'Phục hồi chức năng',
      'Tai Mũi Họng',
      'Hô hấp',
      'Y học Cổ truyền & Dưỡng sinh',
      'Nội tiết & Đái tháo đường',
      'Da liễu',
      'Tâm thần & Sức khỏe tâm thần',
    ];
    const buffer = await buildDoctorImportTemplateWorkbookBuffer({ specialties });
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer as unknown as ArrayBuffer);
    const listSheet = wb.getWorksheet('DanhMuc')!;
    expect(listSheet.state).toBe('veryHidden');
    expect(listSheet.getCell('A2').value).toBe('Y học gia đình');
    expect(listSheet.getCell(`A${specialties.length + 1}`).value).toBe(
      'Tâm thần & Sức khỏe tâm thần',
    );
    expect(listSheet.getCell('B4').value).toBe('ThS.BS');
    expect(wb.worksheets[0].getCell('D2').dataValidation?.formulae?.[0]).toBe(
      `DanhMuc!$A$2:$A$${specialties.length + 1}`,
    );
  });

  it('dùng chung quy tắc chặt: tên không chứa số/ký tự đặc biệt, email chuẩn, học vị phải nhận diện được', async () => {
    const buffer = await createWorkbookBuffer([
      ['Nguyễn Văn 123', 'a1@bv.vn', '0912345678', '', '', '', ''],
      ['=SUM(A1)', 'a2@bv.vn', '0912345679', '', '', '', ''],
      ['Trần Thị Bình', 'bs@abc.c', '0912345680', '', '', '', ''],
      ['Trần Thị Bình', 'a..b@bv.vn', '0912345681', '', '', '', ''],
      ['Trần Thị Bình', 'bs,an@bv.vn', '0912345682', '', '', '', ''],
      ['Trần Thị Bình', 'bs@bv.vn.', '0912345683', '', '', '', ''],
      ['Lê Văn Cường', 'c@bv.vn', '0912345684', '', 'abc', '', ''],
      ['Lê Văn Cường', 'd@bv.vn', '0912345685', '', 'TTƯT.BS', '', ''],
      ['Lê Văn Cường', 'e@bv.vn', '0912345686', 'sdadcasa!!', '', '', ''],
      ['Lê Văn Cường', 'f@bv.vn', '0912345687', '', '', '2.5', ''],
      ['Phạm  Thị   Dung', 'G@BV.VN', '+84 912 345 688', 'Khoa Nhi', 'Thạc sĩ - Bác sĩ CKI', '07', ''],
      ["Nguyễn Thị O'Neil-Hà", 'h@bv.vn', '0912345689', '', 'pgs. ts. bác sĩ', 3, ''],
    ]);

    const parsed = await parseDoctorsExcelBuffer(buffer, 'rules.xlsx');
    const errorsOf = (idx: number) => {
      const r = parsed.rows[idx];
      return r.isValid ? '' : r.invalidRow.errors.join(' | ');
    };
    expect(errorsOf(0)).toContain('chỉ gồm chữ cái');
    expect(errorsOf(1)).toContain('chỉ gồm chữ cái');
    for (const idx of [2, 3, 4, 5]) {
      expect(errorsOf(idx)).toContain('Email không đúng định dạng');
    }
    expect(errorsOf(6)).toContain('Học hàm / học vị không hợp lệ');
    expect(errorsOf(7)).toContain('Học hàm / học vị không hợp lệ');
    expect(errorsOf(8)).toContain('Chuyên khoa chỉ gồm');
    expect(errorsOf(9)).toContain('Số năm kinh nghiệm phải là số nguyên');

    expect(parsed.rows[10]).toEqual({
      isValid: true,
      row: {
        rowNumber: 12,
        doctorName: 'Phạm Thị Dung',
        email: 'g@bv.vn',
        phone: '0912345688',
        specialty: 'Khoa Nhi',
        academicTitle: 'BS.CKI',
        experienceYears: 7,
      },
    });
    expect(parsed.rows[11].isValid && parsed.rows[11].row.academicTitle).toBe(
      'PGS.TS.BS',
    );
  });

  it('từ chối file vượt dung lượng 2MB, sai định dạng hoặc vượt quá 100 dòng', async () => {
    await expect(
      parseDoctorsExcelBuffer(
        Buffer.alloc(MAX_BULK_IMPORT_FILE_BYTES + 1),
        'big.xlsx',
      ),
    ).rejects.toThrow(BadRequestException);

    await expect(
      parseDoctorsExcelBuffer(Buffer.from('not-a-zip-file'), 'fake.xlsx'),
    ).rejects.toThrow(BadRequestException);

    const validBuf = await createWorkbookBuffer([
      ['BS Test', 'test@hospital.vn', '0912345678'],
    ]);
    await expect(
      parseDoctorsExcelBuffer(validBuf, 'doctors.csv'),
    ).rejects.toThrow(BadRequestException);

    const tooManyRows = Array.from(
      { length: MAX_BULK_IMPORT_READ_ROWS + 1 },
      (_, idx) => [
        `BS ${idx + 1}`,
        `bs${idx + 1}@hospital.vn`,
        `0912345${String(idx).padStart(3, '0')}`,
      ],
    );
    const overLimitBuf = await createWorkbookBuffer(tooManyRows);
    await expect(
      parseDoctorsExcelBuffer(overLimitBuf, 'over100.xlsx'),
    ).rejects.toThrow(BadRequestException);
  });

  it('từ chối file thiếu cột tiêu đề bắt buộc hoặc không có dòng dữ liệu', async () => {
    const missingHeaderBuf = await createWorkbookBuffer(
      [['BS An', 'an@hospital.vn']],
      ['Họ và tên', 'Email'],
    );
    await expect(
      parseDoctorsExcelBuffer(missingHeaderBuf, 'missing-header.xlsx'),
    ).rejects.toThrow(BadRequestException);

    const emptyDataBuf = await createWorkbookBuffer([]);
    await expect(
      parseDoctorsExcelBuffer(emptyDataBuf, 'empty.xlsx'),
    ).rejects.toThrow(BadRequestException);
  });
});
