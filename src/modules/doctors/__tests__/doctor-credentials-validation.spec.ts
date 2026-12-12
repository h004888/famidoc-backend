import { ValidationPipe } from '@nestjs/common';
import { DoctorCredentialType, DoctorOnboardingStatus } from '@prisma/client';
import { DoctorsServiceImpl } from '../services/impl/doctors.service.impl';
import { SubmitDoctorCredentialsDto } from '../dtos/submit-credentials.dto';
import {
  BusinessConflictException,
  ValidationException,
} from '../../../core/exceptions/api.exception';
import {
  validateCredentialIssueDate,
  validateCredentialIssuer,
  validateCredentialNumber,
  validateDoctorCredentialItems,
} from '../utils/doctor-credential-validation.util';
import type { AuthenticatedUser } from '../../../core/auth/authenticated-request';

const SPECIALTIES = [
  { id: '11111111-1111-4111-8111-111111111111', code: 'FAMILY_MEDICINE', nameVi: 'Y học gia đình', shortName: null },
  { id: '22222222-2222-4222-8222-222222222222', code: 'INTERNAL_MEDICINE', nameVi: 'Nội tổng quát', shortName: null },
  { id: '33333333-3333-4333-8333-333333333333', code: 'PEDIATRICS', nameVi: 'Nhi khoa', shortName: null },
];
const DEGREES = [
  { id: 'd0000000-0000-4000-8000-0000000000b5', code: 'BS' },
  { id: 'd0000000-0000-4000-8000-0000000000c1', code: 'CKI' },
  { id: 'd0000000-0000-4000-8000-0000000000f5', code: 'TS' },
];
const TITLES = [
  { id: 'a0000000-0000-4000-8000-00000000009a', code: 'PGS' },
  { id: 'a0000000-0000-4000-8000-00000000009b', code: 'GS' },
];

const TODAY = new Date(Date.UTC(2026, 11, 12));

const validCredentials = () => [
  {
    credentialType: DoctorCredentialType.PRACTICE_LICENSE_CCHN,
    certificateNumber: '004128/BYT-CCHN',
    issueDate: '2020-01-01',
    issuingAuthority: 'Bộ Y tế',
  },
  {
    credentialType: DoctorCredentialType.DEGREE,
    certificateNumber: 'BYK-2019-88',
    issueDate: '2018-06-15',
    issuingAuthority: 'Trường Đại học Y Hà Nội',
  },
  {
    credentialType: DoctorCredentialType.FAMILY_MEDICINE_CERT,
    certificateNumber: 'YHGĐ 2021/15',
    issueDate: '2021-03-10',
    issuingAuthority: 'Sở Y tế TP.HCM',
  },
];

describe('Bác sĩ nộp hồ sơ chuyên môn — validate đầy đủ (trang /doctor/verification)', () => {
  describe('Quy tắc từng trường', () => {
    it.each(['004128/BYT-CCHN', 'BYK-2019-88', 'YHGĐ 2021/15', '0001234', 'QĐ 123/2020 (bản sao)'])(
      'số hiệu hợp lệ "%s"',
      (value) => expect(validateCredentialNumber(value, 'CCHN')).toBeNull(),
    );

    it.each([
      ['', 'Vui lòng nhập'],
      ['   ', 'Vui lòng nhập'],
      ['12', 'từ 3 đến 100'],
      ['A'.repeat(101), 'từ 3 đến 100'],
      ['ABC-XYZ', 'phải có chữ số'],
      ['/12345', 'phải có chữ số'],
      ['123#456', 'phải có chữ số'],
      ['=1+1', 'phải có chữ số'],
    ])('số hiệu không hợp lệ "%s"', (value, hint) => {
      expect(validateCredentialNumber(value, 'CCHN')).toContain(hint);
    });

    it.each(['Bộ Y tế', 'Sở Y tế TP.HCM', "Trường Đại học Y Dược Cần Thơ", 'BV Bạch Mai (Hà Nội)'])(
      'cơ quan cấp hợp lệ "%s"',
      (value) => expect(validateCredentialIssuer(value, 'CCHN')).toBeNull(),
    );

    it.each([
      ['', 'Vui lòng nhập'],
      ['AB', 'từ 3 đến 200'],
      ['x'.repeat(201), 'từ 3 đến 200'],
      ['12345', 'chỉ gồm'],
      ['Sở Y tế @HN', 'chỉ gồm'],
    ])('cơ quan cấp không hợp lệ "%s"', (value, hint) => {
      expect(validateCredentialIssuer(value, 'CCHN')).toContain(hint);
    });

    it('ngày cấp: bắt buộc, đúng lịch, không tương lai, từ 1950', () => {
      expect(validateCredentialIssueDate('', 'CCHN', TODAY)).toContain('Vui lòng chọn');
      expect(validateCredentialIssueDate('2023-02-30', 'CCHN', TODAY)).toContain('không hợp lệ');
      expect(validateCredentialIssueDate('abc', 'CCHN', TODAY)).toContain('không hợp lệ');
      expect(validateCredentialIssueDate('2026-12-13', 'CCHN', TODAY)).toContain('tương lai');
      expect(validateCredentialIssueDate('1949-12-31', 'CCHN', TODAY)).toContain('1950');
      expect(validateCredentialIssueDate('2026-12-12', 'CCHN', TODAY)).toBeNull();
      expect(validateCredentialIssueDate('1950-01-01', 'CCHN', TODAY)).toBeNull();
    });

    it('trả lỗi theo đúng ô credentials.<index>.<field>, bắt trùng số hiệu & thiếu loại giấy tờ', () => {
      const creds = validCredentials();
      creds[2].certificateNumber = '004128/byt-cchn';
      creds[1].issuingAuthority = '';
      creds[0].issueDate = '2099-01-01';
      const errors = validateDoctorCredentialItems(creds, TODAY);
      const fields = errors.map((e) => e.field);
      expect(fields).toEqual(
        expect.arrayContaining([
          'credentials.0.issueDate',
          'credentials.1.issuingAuthority',
          'credentials.2.certificateNumber',
        ]),
      );
      expect(errors.find((e) => e.field === 'credentials.2.certificateNumber')?.message).toContain(
        'trùng',
      );

      const missing = validateDoctorCredentialItems([validCredentials()[0]], TODAY);
      expect(missing).toEqual([
        expect.objectContaining({ field: 'credentials', message: expect.stringContaining('Bằng chuyên môn') }),
      ]);

      const duplicatedType = validateDoctorCredentialItems(
        [validCredentials()[0], { ...validCredentials()[0], certificateNumber: 'KHAC-999' }, validCredentials()[2]],
        TODAY,
      );
      expect(duplicatedType.map((e) => e.field)).toEqual(
        expect.arrayContaining(['credentials.1.credentialType', 'credentials']),
      );
    });
  });

  describe('DTO (multipart/form-data)', () => {
    const pipe = new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true });
    const run = (body: Record<string, unknown>) =>
      pipe.transform(
        { credentials: JSON.stringify(validCredentials()), ...body },
        { type: 'body', metatype: SubmitDoctorCredentialsDto },
      );

    it('chuẩn hoá chuỗi từ form, ép kiểu số năm và mảng chuyên khoa', async () => {
      const dto: SubmitDoctorCredentialsDto = await run({
        academicTitle: '  BS.CKI  ',
        experienceYears: '12',
        specialtyIds: SPECIALTIES[0].id,
        bio: '  Dòng 1\r\n\r\n\r\n\r\nDòng 2  ',
        credentials: JSON.stringify([
          { ...validCredentials()[0], certificateNumber: '  004128/BYT-CCHN​ ' },
          validCredentials()[1],
          validCredentials()[2],
        ]),
      });
      expect(dto.academicTitle).toBe('BS.CKI');
      expect(dto.experienceYears).toBe(12);
      expect(dto.specialtyIds).toEqual([SPECIALTIES[0].id]);
      expect(dto.bio).toBe('Dòng 1\n\nDòng 2');
      expect(dto.credentials[0].certificateNumber).toBe('004128/BYT-CCHN');
    });

    it.each([
      ['experienceYears', '61'],
      ['experienceYears', '-1'],
      ['experienceYears', '2.5'],
      ['experienceYears', 'abc'],
      ['academicTitle', 'x'.repeat(51)],
      ['specialty', 'x'.repeat(101)],
      ['bio', 'x'.repeat(2001)],
      ['specialtyIds', JSON.stringify(['khong-phai-uuid'])],
      ['specialtyIds', JSON.stringify(Array.from({ length: 6 }, (_, i) => `1111111${i}-1111-4111-8111-111111111111`))],
      ['specialtyIds', JSON.stringify([SPECIALTIES[0].id, SPECIALTIES[0].id])],
      ['degreeId', 'deg-bs'],
    ])('từ chối %s = %s', async (field, value) => {
      await expect(run({ [field]: value })).rejects.toMatchObject({ status: 400 });
    });

    it('từ chối số hiệu > 100 ký tự, cơ quan cấp > 200 ký tự (khớp cột DB), ngày sai định dạng, > 3 giấy tờ', async () => {
      const cases = [
        [{ ...validCredentials()[0], certificateNumber: '1'.repeat(101) }, validCredentials()[1], validCredentials()[2]],
        [{ ...validCredentials()[0], issuingAuthority: 'B'.repeat(201) }, validCredentials()[1], validCredentials()[2]],
        [{ ...validCredentials()[0], issueDate: '01/01/2020' }, validCredentials()[1], validCredentials()[2]],
        [...validCredentials(), validCredentials()[0]],
      ];
      for (const creds of cases) {
        await expect(run({ credentials: JSON.stringify(creds) })).rejects.toMatchObject({ status: 400 });
      }
    });
  });

  describe('Service', () => {
    const doctorUser: AuthenticatedUser = {
      id: 'doctor-user-1',
      role: 'DOCTOR',
      familyUnitId: null,
    } as AuthenticatedUser;
    const pdf = {
      fieldname: 'file',
      originalname: 'a.pdf',
      encoding: '7bit',
      mimetype: 'application/pdf',
      buffer: Buffer.from('%PDF-1.4\n%valid'),
      size: 16,
    } as Express.Multer.File;
    const files = { cchnFile: [pdf], degreeFile: [pdf], familyMedicineFile: [pdf] };

    let prisma: any;
    let storage: any;
    let service: DoctorsServiceImpl;
    let doctorRecord: any;

    beforeEach(() => {
      doctorRecord = {
        id: 'doc-1',
        userId: 'doctor-user-1',
        doctorName: 'Nguyễn Văn An',
        specialty: 'Khoa Y học Gia đình',
        academicTitle: 'PGS.TS.BS',
        doctorDegree: 'PGS',
        degreeId: DEGREES[2].id,
        academicTitleId: TITLES[0].id,
        experienceYears: 8,
        onboardingStatus: DoctorOnboardingStatus.PENDING_SUBMISSION,
        facility: { id: 'fac-1', userId: 'fac-user-1' },
        credentials: [],
        user: { avatarUrl: 'avatars/doctor-user-1/a.jpg' },
      };
      prisma = {
        doctor: {
          findFirst: jest.fn().mockImplementation(async () => doctorRecord),
          update: jest.fn().mockImplementation(async ({ data }: any) => ({
            ...doctorRecord,
            ...data,
            user: { email: 'an@bv.vn', phone: '0912345678' },
          })),
        },
        doctorCredential: {
          findFirst: jest.fn().mockResolvedValue(null),
          deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
          createMany: jest.fn().mockResolvedValue({ count: 3 }),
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
        doctorSpecialty: {
          deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
          createMany: jest.fn().mockResolvedValue({ count: 1 }),
        },
        auditLog: { create: jest.fn().mockResolvedValue({ id: 1n }) },
        notification: { create: jest.fn().mockResolvedValue({ id: 'n-1' }) },
        $transaction: jest.fn().mockImplementation(async (cb: any) => cb(prisma)),
      };
      storage = { uploadFile: jest.fn().mockResolvedValue('doctor-credentials/doc-1/x.pdf') };
      service = new DoctorsServiceImpl(prisma, { sendMail: jest.fn() } as any, storage);
    });

    const submit = (dto: Partial<SubmitDoctorCredentialsDto>) =>
      service.submitDoctorCredentials(
        doctorUser,
        'me',
        { credentials: validCredentials(), ...dto } as SubmitDoctorCredentialsDto,
        '127.0.0.1',
        files,
      );

    it('chuẩn hoá học hàm/học vị + chuyên khoa theo danh mục, xoá mã học hàm cũ khi hạ xuống BS.CKI', async () => {
      await submit({
        academicTitle: 'BS.CKI',
        specialtyIds: [SPECIALTIES[1].id, SPECIALTIES[2].id],
        experienceYears: 10,
        bio: '',
      });
      const data = prisma.doctor.update.mock.calls[0][0].data;
      expect(data).toMatchObject({
        academicTitle: 'BS.CKI',
        doctorDegree: 'CKI',
        degreeId: DEGREES[1].id,
        academicTitleId: null,
        specialty: 'Nội tổng quát',
        experienceYears: 10,
        bio: null,
      });
      expect(prisma.doctorSpecialty.createMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: [
            expect.objectContaining({ specialtyId: SPECIALTIES[1].id, isPrimary: true }),
            expect.objectContaining({ specialtyId: SPECIALTIES[2].id, isPrimary: false }),
          ],
        }),
      );
    });

    it('bác sĩ không tự đặt được bậc tính giá (doctorDegree) hay hạng lâm sàng', async () => {
      await submit({
        academicTitle: 'BS',
        doctorDegree: 'GS' as any,
        clinicalTierId: '99999999-9999-4999-8999-999999999999',
        specialtyIds: [SPECIALTIES[0].id],
      });
      const data = prisma.doctor.update.mock.calls[0][0].data;
      expect(data.doctorDegree).toBe('BS');
      expect(data.clinicalTierId).toBeUndefined();
    });

    it('không gửi học vị/chuyên khoa → dùng dữ liệu CSYT đã khởi tạo, ánh xạ tên cũ về danh mục', async () => {
      await submit({});
      const data = prisma.doctor.update.mock.calls[0][0].data;
      expect(data).toMatchObject({
        academicTitle: 'PGS.TS.BS',
        doctorDegree: 'PGS',
        degreeId: DEGREES[2].id,
        academicTitleId: TITLES[0].id,
        specialty: 'Y học gia đình',
        experienceYears: 8,
      });
    });

    it('chuyên khoa/học vị cũ sai chuẩn trong DB → bắt bác sĩ chọn lại (422 theo ô), không tải tệp', async () => {
      doctorRecord.specialty = 'sdadcasa';
      doctorRecord.academicTitle = 'TTƯT.BS';
      await expect(submit({})).rejects.toBeInstanceOf(ValidationException);
      try {
        await submit({});
      } catch (err: any) {
        const fields = err.invalidParams.map((p: any) => p.field);
        expect(fields).toEqual(expect.arrayContaining(['specialtyIds', 'academicTitle']));
      }
      expect(storage.uploadFile).not.toHaveBeenCalled();
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('gom lỗi hồ sơ + giấy tờ trong một lần trả về', async () => {
      const creds = validCredentials();
      creds[0].certificateNumber = 'ABC';
      creds[1].issueDate = '2099-01-01';
      try {
        await submit({
          academicTitle: 'Kỹ sư',
          specialtyIds: ['55555555-5555-4555-8555-555555555555'],
          credentials: creds as any,
        });
        fail('phải ném lỗi');
      } catch (err: any) {
        expect(err).toBeInstanceOf(ValidationException);
        const fields = err.invalidParams.map((p: any) => p.field);
        expect(fields).toEqual(
          expect.arrayContaining([
            'academicTitle',
            'specialtyIds',
            'credentials.0.certificateNumber',
            'credentials.1.issueDate',
          ]),
        );
      }
      expect(storage.uploadFile).not.toHaveBeenCalled();
    });

    describe('nhiều tệp scan / giấy tờ (tối đa 5)', () => {
      const png = {
        ...pdf,
        originalname: 'trang.png',
        mimetype: 'image/png',
        buffer: Buffer.from('89504e470d0a1a0a0000', 'hex'),
        size: 10,
      } as Express.Multer.File;

      it('lưu đủ các tệp vào cột files, fileKey là tệp đầu tiên; giữ lại tệp cũ theo keepFileIds', async () => {
        doctorRecord.credentials = [
          {
            id: 'old-cchn',
            credentialType: 'PRACTICE_LICENSE_CCHN',
            fileKey: 'k-old-1',
            files: [
              { id: 'f-1', fileKey: 'k-old-1', fileName: 'cu-1.pdf', mimeType: 'application/pdf', size: 5, uploadedAt: '2026-01-01T00:00:00.000Z' },
              { id: 'f-2', fileKey: 'k-old-2', fileName: 'cu-2.pdf', mimeType: 'application/pdf', size: 5, uploadedAt: '2026-01-01T00:00:00.000Z' },
            ],
          },
        ];
        storage.uploadFile.mockImplementation(async (file: any) => `k-new-${file.originalname}`);
        const creds = validCredentials().map((c, i) => (i === 0 ? { ...c, keepFileIds: ['f-2'] } : c));
        await service.submitDoctorCredentials(
          doctorUser,
          'me',
          { credentials: creds, academicTitle: 'BS', specialtyIds: [SPECIALTIES[0].id] } as any,
          '127.0.0.1',
          { cchnFiles: [pdf, png], degreeFiles: [pdf, pdf, pdf], familyMedicineFiles: [png] },
        );
        const rows = prisma.doctorCredential.createMany.mock.calls[0][0].data;
        const cchn = rows.find((r: any) => r.credentialType === 'PRACTICE_LICENSE_CCHN');
        expect(cchn.files).toHaveLength(3);
        expect(cchn.files[0]).toMatchObject({ id: 'f-2', fileKey: 'k-old-2' });
        expect(cchn.files[2]).toMatchObject({ fileName: 'trang.png', mimeType: 'image/png' });
        expect(cchn.fileKey).toBe('k-old-2');
        expect(rows.find((r: any) => r.credentialType === 'DEGREE').files).toHaveLength(3);
        expect(storage.uploadFile).toHaveBeenCalledTimes(6);
      });

      it('quá 5 tệp, thiếu tệp hoặc tệp giả mạo → 422 tại credentials.<i>.files, chưa tải gì lên kho', async () => {
        try {
          await service.submitDoctorCredentials(
            doctorUser,
            'me',
            { credentials: validCredentials(), academicTitle: 'BS', specialtyIds: [SPECIALTIES[0].id] } as any,
            '127.0.0.1',
            {
              cchnFiles: [pdf, pdf, pdf, pdf, pdf, pdf],
              degreeFiles: [{ ...pdf, buffer: Buffer.from('<html>') } as Express.Multer.File],
            },
          );
          fail('phải ném lỗi');
        } catch (err: any) {
          expect(err).toBeInstanceOf(ValidationException);
          const byField = Object.fromEntries(err.invalidParams.map((p: any) => [p.field, p.message]));
          expect(byField['credentials.0.files']).toContain('tối đa 5 tệp');
          expect(byField['credentials.1.files']).toBeDefined();
          expect(byField['credentials.2.files']).toContain('ít nhất 1 tệp');
        }
        expect(storage.uploadFile).not.toHaveBeenCalled();
      });

      it('xem tệp theo fileId; dữ liệu cũ chỉ có fileKey vẫn xem được', async () => {
        const download = jest.fn().mockResolvedValue({ bytes: Buffer.from('x'), contentType: 'image/png' });
        storage.downloadFile = download;
        prisma.doctor.findUnique = jest.fn().mockResolvedValue(doctorRecord);
        prisma.doctorCredential.findFirst.mockResolvedValueOnce({
          fileKey: 'k-1',
          credentialType: 'DEGREE',
          files: [
            { id: 'f-1', fileKey: 'k-1', fileName: 'a.pdf', mimeType: 'application/pdf', size: 1, uploadedAt: 'x' },
            { id: 'f-2', fileKey: 'k-2', fileName: 'b.png', mimeType: 'image/png', size: 1, uploadedAt: 'x' },
          ],
        });
        await service.getDoctorCredentialFile(doctorUser, 'me', 'cred-1', 'f-2');
        expect(download).toHaveBeenCalledWith('k-2');

        prisma.doctorCredential.findFirst.mockResolvedValueOnce({ fileKey: 'k-legacy', files: null, credentialType: 'DEGREE' });
        await service.getDoctorCredentialFile(doctorUser, 'me', 'cred-1', 'legacy');
        expect(download).toHaveBeenLastCalledWith('k-legacy');

        prisma.doctorCredential.findFirst.mockResolvedValueOnce({ fileKey: 'k-1', files: [], credentialType: 'DEGREE' });
        await expect(service.getDoctorCredentialFile(doctorUser, 'me', 'cred-1', 'khong-co')).rejects.toThrow(
          'Không tìm thấy tệp chứng chỉ',
        );
      });
    });

    it('số CCHN đã thuộc bác sĩ khác → 409 tại ô số hiệu CCHN, chưa tải tệp lên kho', async () => {
      prisma.doctorCredential.findFirst.mockResolvedValue({ id: 'cred-of-other-doctor' });
      try {
        await submit({ academicTitle: 'BS', specialtyIds: [SPECIALTIES[0].id] });
        fail('phải ném lỗi');
      } catch (err: any) {
        expect(err).toBeInstanceOf(BusinessConflictException);
        expect(err.getStatus()).toBe(409);
        expect(err.invalidParams).toEqual([
          expect.objectContaining({ field: 'credentials.0.certificateNumber' }),
        ]);
      }
      expect(prisma.doctorCredential.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            credentialType: 'PRACTICE_LICENSE_CCHN',
            certificateNumber: { equals: '004128/BYT-CCHN', mode: 'insensitive' },
            doctorId: { not: 'doc-1' },
          }),
        }),
      );
      expect(storage.uploadFile).not.toHaveBeenCalled();
    });
  });
});
