import { ValidationPipe } from '@nestjs/common';
import ExcelJS from 'exceljs';
import { DoctorOnboardingStatus } from '@prisma/client';
import { DoctorsServiceImpl } from '../services/impl/doctors.service.impl';
import { ProvisionDoctorDto } from '../dtos/provision-doctor.dto';
import { ConfirmBulkImportDoctorsDto } from '../dtos/bulk-import-doctors.dto';
import {
  BusinessConflictException,
  ValidationException,
} from '../../../core/exceptions/api.exception';
import { parseDoctorTitle } from '../utils/doctor-provision-validation.util';
import type { AuthenticatedUser } from '../../../core/auth/authenticated-request';

const SPECIALTIES = [
  { id: '11111111-1111-4111-8111-111111111111', code: 'FAMILY_MEDICINE', nameVi: 'Y học gia đình', shortName: null },
  { id: '22222222-2222-4222-8222-222222222222', code: 'INTERNAL_MEDICINE', nameVi: 'Nội tổng quát', shortName: null },
  { id: '33333333-3333-4333-8333-333333333333', code: 'PEDIATRICS', nameVi: 'Nhi khoa', shortName: null },
  { id: '44444444-4444-4444-8444-444444444444', code: 'ENDOCRINOLOGY', nameVi: 'Nội tiết & Đái tháo đường', shortName: null },
];
const DEGREES = [
  { id: 'd0000000-0000-4000-8000-0000000000b5', code: 'BS' },
  { id: 'd0000000-0000-4000-8000-0000000000c1', code: 'CKI' },
  { id: 'd0000000-0000-4000-8000-0000000000c2', code: 'CKII' },
  { id: 'd0000000-0000-4000-8000-0000000000f5', code: 'TS' },
];
const TITLES = [
  { id: 'a0000000-0000-4000-8000-00000000009a', code: 'PGS' },
  { id: 'a0000000-0000-4000-8000-00000000009b', code: 'GS' },
];

describe('Khởi tạo bác sĩ — validate theo danh mục CSDL (thêm tay + import Excel)', () => {
  const facilityUser: AuthenticatedUser = {
    id: 'fac-user-1',
    email: 'csyt@bv.vn',
    role: 'HEALTHCARE_FACILITY',
  } as unknown as AuthenticatedUser;
  const facility = { id: 'fac-1', userId: 'fac-user-1', facilityName: 'BV Test', verificationStatus: 'ACTIVE' };

  let prisma: any;
  let service: DoctorsServiceImpl;

  beforeEach(() => {
    prisma = {
      healthcareFacility: { findUnique: jest.fn().mockResolvedValue(facility) },
      b2bStaffingContract: {
        findFirst: jest.fn().mockResolvedValue({ id: 'b2b-1', status: 'ACTIVE' }),
      },
      user: {
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([]),
        create: jest.fn().mockImplementation(async ({ data }: any) => ({ id: `u-${data.email}`, ...data })),
      },
      doctor: {
        create: jest.fn().mockImplementation(async ({ data }: any) => ({
          id: `doc-${data.userId}`,
          ...data,
          facility,
          credentials: [],
          user: { email: data.userId.slice(2), phone: '0900000000' },
          onboardingStatus: DoctorOnboardingStatus.PENDING_SUBMISSION,
        })),
      },
      medicalSpecialty: {
        findMany: jest.fn().mockImplementation(async (args: any) => {
          const ids: string[] | undefined = args?.where?.id?.in;
          return ids ? SPECIALTIES.filter((s) => ids.includes(s.id)) : SPECIALTIES;
        }),
      },
      doctorDegreeCatalog: {
        findMany: jest.fn().mockResolvedValue(DEGREES),
        findUnique: jest.fn().mockImplementation(async ({ where }: any) =>
          DEGREES.find((d) => d.id === where.id) ?? null,
        ),
      },
      doctorAcademicTitleCatalog: {
        findMany: jest.fn().mockResolvedValue(TITLES),
        findUnique: jest.fn().mockImplementation(async ({ where }: any) =>
          TITLES.find((t) => t.id === where.id) ?? null,
        ),
      },
      doctorSpecialty: { createMany: jest.fn().mockResolvedValue({ count: 1 }) },
      auditLog: { create: jest.fn().mockResolvedValue({ id: 1n }) },
      $transaction: jest.fn().mockImplementation(async (cb: any) => cb(prisma)),
    };
    service = new DoctorsServiceImpl(
      prisma,
      { sendMail: jest.fn().mockResolvedValue({}) },
      undefined,
    );
  });

  async function makeExcelFile(rows: Array<Array<string | number>>) {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Danh sách bác sĩ');
    ws.addRow([
      'Họ và tên (*)',
      'Email (*)',
      'Số điện thoại (*)',
      'Chuyên khoa',
      'Học hàm / Học vị',
      'Số năm kinh nghiệm',
      'Tiểu sử chuyên môn',
    ]);
    rows.forEach((r) => ws.addRow(r));
    const raw = await wb.xlsx.writeBuffer();
    const buffer = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
    return { originalname: 'doctors.xlsx', buffer, size: buffer.length } as Express.Multer.File;
  }

  describe('parseDoctorTitle', () => {
    it.each([
      ['BS', 'BS', 'BS'],
      ['ThS. BS', 'ThS.BS', 'THS'],
      ['BS. CKI', 'BS.CKI', 'CKI'],
      ['Bác sĩ Chuyên khoa II', 'BS.CKII', 'CKII'],
      ['Thạc sĩ - Bác sĩ CKI', 'BS.CKI', 'CKI'],
      ['PGS. TS. Bác sĩ', 'PGS.TS.BS', 'PGS'],
      ['GS.TS.BS', 'GS.TS.BS', 'GS'],
      ['Phó Giáo sư', 'PGS.TS.BS', 'PGS'],
      ['Bác sĩ nội trú', 'BSNT', 'BSNT'],
    ])('"%s" → %s (%s)', (input, label, degree) => {
      expect(parseDoctorTitle(input)).toMatchObject({ label, doctorDegree: degree });
    });

    it.each(['abc', 'TTƯT.BS', 'BS 123', 'Kỹ sư', ''])('từ chối "%s"', (input) => {
      expect(parseDoctorTitle(input)).toBeNull();
    });
  });

  describe('Thêm tay (ProvisionDoctorDto + service)', () => {
    const pipe = new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true });
    const base = { doctorName: 'Nguyễn Văn An', email: 'an@bv.vn', phone: '0912345678' };

    it('DTO từ chối tên có số/ký tự đặc biệt và email sai chuẩn; chuẩn hoá khoảng trắng & chữ hoa email', async () => {
      for (const doctorName of ['Nguyễn Văn 1', '@@@', '=SUM(A1)', 'A']) {
        await expect(
          pipe.transform({ ...base, doctorName }, { type: 'body', metatype: ProvisionDoctorDto }),
        ).rejects.toMatchObject({ status: 400 });
      }
      for (const email of ['bs@abc.c', 'a..b@bv.vn', 'bs@bv.vn.', 'bs,an@bv.vn', 'bs@bv_x.vn']) {
        await expect(
          pipe.transform({ ...base, email }, { type: 'body', metatype: ProvisionDoctorDto }),
        ).rejects.toMatchObject({ status: 400 });
      }
      const ok = await pipe.transform(
        { ...base, doctorName: '  Trần   Thị  Bình ', email: ' BS.Binh@BV.VN ' },
        { type: 'body', metatype: ProvisionDoctorDto },
      );
      expect(ok.doctorName).toBe('Trần Thị Bình');
      expect(ok.email).toBe('bs.binh@bv.vn');
    });

    it('chuẩn hoá chuyên khoa + học vị theo danh mục và gắn đúng ID danh mục', async () => {
      await service.provisionDoctorAccount(
        facilityUser,
        { ...base, specialty: 'Khoa Nhi', academicTitle: 'PGS.TS.BS' } as any,
        '127.0.0.1',
      );
      expect(prisma.doctor.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            specialty: 'Nhi khoa',
            academicTitle: 'PGS.TS.BS',
            doctorDegree: 'PGS',
            degreeId: DEGREES.find((d) => d.code === 'TS')!.id,
            academicTitleId: TITLES[0].id,
          }),
        }),
      );
      expect(prisma.doctorSpecialty.createMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: [expect.objectContaining({ specialtyId: SPECIALTIES[2].id, isPrimary: true })],
        }),
      );
    });

    it('từ chối chuyên khoa ngoài danh mục và học vị không nhận diện được (lỗi gắn đúng trường)', async () => {
      await expect(
        service.provisionDoctorAccount(facilityUser, { ...base, specialty: 'sdadcasa' } as any, 'ip'),
      ).rejects.toMatchObject({
        invalidParams: [expect.objectContaining({ field: 'specialty' })],
      });
      await expect(
        service.provisionDoctorAccount(facilityUser, { ...base, academicTitle: 'abc' } as any, 'ip'),
      ).rejects.toBeInstanceOf(ValidationException);
      await expect(
        service.provisionDoctorAccount(
          facilityUser,
          { ...base, specialtyIds: ['99999999-9999-4999-8999-999999999999'] } as any,
          'ip',
        ),
      ).rejects.toMatchObject({
        invalidParams: [expect.objectContaining({ field: 'specialty' })],
      });
      expect(prisma.user.create).not.toHaveBeenCalled();
    });

    it('báo trùng riêng email / SĐT (409 kèm field)', async () => {
      prisma.user.findFirst
        .mockResolvedValueOnce({ id: 'u-email' })
        .mockResolvedValueOnce(null);
      await expect(
        service.provisionDoctorAccount(facilityUser, base as any, 'ip'),
      ).rejects.toMatchObject({
        errorCode: 'DOCTOR_EMAIL_ALREADY_EXISTS',
        invalidParams: [expect.objectContaining({ field: 'email' })],
      });

      prisma.user.findFirst
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ id: 'u-phone' });
      const err = await service
        .provisionDoctorAccount(facilityUser, base as any, 'ip')
        .catch((e) => e);
      expect(err).toBeInstanceOf(BusinessConflictException);
      expect(err.invalidParams).toEqual([expect.objectContaining({ field: 'phone' })]);
    });
  });

  describe('Import Excel', () => {
    it('preview: map tên cũ về danh mục, báo lỗi chuyên khoa ngoài danh mục kèm danh sách hợp lệ', async () => {
      const file = await makeExcelFile([
        ['Nguyễn Văn An', 'an@bv.vn', '0911111111', 'Khoa Y học Gia đình', 'BS.CKI', 5, ''],
        ['Trần Thị Bình', 'binh@bv.vn', '0922222222', 'Khoa Nội tiết', '', '', ''],
        ['Lê Văn Cường', 'cuong@bv.vn', '0933333333', 'sdadcasa', '', '', ''],
        ['Phạm Thị Dung', 'dung@bv.vn', '0944444444', '', '', '', ''],
      ]);
      const preview = await service.previewDoctorsExcelImport(facilityUser, file);
      expect(preview.summary.validCount).toBe(3);
      expect(preview.validRows.map((r) => r.specialty)).toEqual([
        'Y học gia đình',
        'Nội tiết & Đái tháo đường',
        'Y học gia đình',
      ]);
      expect(preview.validRows[0].academicTitle).toBe('BS.CKI');
      expect(preview.invalidRows).toHaveLength(1);
      expect(preview.invalidRows[0].rowNumber).toBe(4);
      expect(preview.invalidRows[0].errors[0]).toContain('không có trong danh mục');
      expect(preview.invalidRows[0].errors[0]).toContain('Nhi khoa');
    });

    it('confirm: dòng sai không làm hỏng cả lượt — dòng hợp lệ vẫn được tạo và gắn ID danh mục', async () => {
      const pipe = new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true });
      const body = await pipe.transform(
        {
          doctors: [
            { rowNumber: 2, doctorName: 'Nguyễn Văn An', email: 'an@bv.vn', phone: '0911111111', specialty: 'Nhi khoa', academicTitle: 'BS.CKII', experienceYears: 3 },
            { rowNumber: 3, doctorName: 'Trần Thị Bình', email: 'bs@abc.c', phone: '0922222222' },
            { rowNumber: 4, doctorName: 'Lê Văn 123', email: 'cuong@bv.vn', phone: '0933333333' },
            { rowNumber: 5, doctorName: 'Phạm Thị Dung', email: 'dung@bv.vn', phone: '0944444444', specialty: 'Không tồn tại' },
            { rowNumber: 6, doctorName: 'Võ Thị Én', email: 'en@bv.vn', phone: 944555666, experienceYears: '' },
          ],
        },
        { type: 'body', metatype: ConfirmBulkImportDoctorsDto },
      );

      const result = await service.confirmDoctorsBulkImport(facilityUser, body, 'ip');
      expect(result.summary.createdCount).toBe(2);
      expect(result.failedRows.map((r) => r.rowNumber).sort()).toEqual([3, 4, 5]);
      expect(result.failedRows.find((r) => r.rowNumber === 3)!.reason).toContain('Email không đúng định dạng');
      expect(result.failedRows.find((r) => r.rowNumber === 4)!.reason).toContain('chỉ gồm chữ cái');
      expect(result.failedRows.find((r) => r.rowNumber === 5)!.reason).toContain('không có trong danh mục');

      expect(prisma.doctor.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            doctorName: 'Nguyễn Văn An',
            specialty: 'Nhi khoa',
            academicTitle: 'BS.CKII',
            doctorDegree: 'CKII',
            degreeId: DEGREES.find((d) => d.code === 'CKII')!.id,
          }),
        }),
      );
      expect(prisma.user.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ phone: '0944555666' }) }),
      );
    });

    it('file mẫu lấy danh sách chuyên khoa từ CSDL', async () => {
      const buffer = await service.generateDoctorImportTemplate(facilityUser);
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(buffer as unknown as ArrayBuffer);
      const list = wb.getWorksheet('DanhMuc')!;
      expect(list.getCell('A2').value).toBe('Y học gia đình');
      expect(list.getCell('A5').value).toBe('Nội tiết & Đái tháo đường');
    });
  });
});
