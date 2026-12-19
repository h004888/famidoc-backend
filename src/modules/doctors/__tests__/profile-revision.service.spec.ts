import { buildRevisionChanges } from '../services/profile-revision.presenter';
import { ProfileRevisionService } from '../services/profile-revision.service';
import { cancelPendingProfileRevisions } from '../utils/profile-revision-cancel.util';

const doctorActor = { id: 'doc-user', role: 'DOCTOR' } as any;
const facilityActor = { id: 'fac-user', role: 'HEALTHCARE_FACILITY' } as any;
const adminActor = { id: 'admin-user', role: 'ADMIN' } as any;

const pdf = {
  buffer: Buffer.from('%PDF-1.7\nscan'),
  size: 13,
  originalname: 'cchn-moi.pdf',
} as Express.Multer.File;

const fileEntry = (id: string, fileKey: string) => ({
  id,
  fileKey,
  fileName: `${id}.pdf`,
  mimeType: 'application/pdf',
  size: 1,
  uploadedAt: '2026-01-01T00:00:00.000Z',
});

const credential = (type: string, number: string, fileKey: string) => ({
  credentialType: type,
  certificateNumber: number,
  issueDate: new Date('2020-01-01T00:00:00.000Z'),
  issuingAuthority: 'Sở Y tế Hà Nội',
  files: [fileEntry(`${type}-file`, fileKey)],
});

const makeDoctor = () => ({
  id: 'doc-1',
  userId: 'doc-user',
  doctorName: 'Nguyễn Văn An',
  onboardingStatus: 'ACTIVE',
  specialty: 'Y học gia đình',
  academicTitle: 'BS.CKI',
  experienceYears: 8,
  facility: { id: 'fac-1', userId: 'fac-user', facilityName: 'BV An Sinh' },
  doctorSpecialties: [],
  credentials: [
    credential('PRACTICE_LICENSE_CCHN', 'CCHN-001', 'old/cchn.pdf'),
    credential('DEGREE', 'DEG-001', 'old/degree.pdf'),
    credential('FAMILY_MEDICINE_CERT', 'FM-001', 'old/fm.pdf'),
  ],
});

/** Client luôn gửi đủ 3 giấy tờ; chỉ CCHN đổi số và thay tệp. */
const cchnRenewal = () => ({
  credentials: [
    ['PRACTICE_LICENSE_CCHN', 'CCHN-002'],
    ['DEGREE', 'DEG-001'],
    ['FAMILY_MEDICINE_CERT', 'FM-001'],
  ].map(([credentialType, certificateNumber]) => ({
    credentialType,
    certificateNumber,
    issueDate: '2020-01-01',
    issuingAuthority: 'Sở Y tế Hà Nội',
    keepFileIds:
      credentialType === 'PRACTICE_LICENSE_CCHN'
        ? []
        : [`${credentialType}-file`],
  })) as any,
});

const makeFacility = () => ({
  id: 'fac-1',
  userId: 'fac-user',
  facilityName: 'Bệnh viện An Sinh',
  address: '123 Giải Phóng, Hà Nội',
  licenseNumber: '01293/BYT',
  taxCode: '0102030405',
  bankName: 'Vietcombank',
  bankBin: '970436',
  bankCode: 'VCB',
  bankAccountNumber: '0011000111',
  bankAccountHolder: 'BENH VIEN AN SINH',
  verificationStatus: 'ACTIVE',
  legalDocumentKey: 'old/gphd.pdf',
  businessLicenseKey: 'old/dkkd.pdf',
  user: { fullName: 'Nguyễn Văn Tuấn' },
});

describe('ProfileRevisionService', () => {
  let prisma: any;
  let storage: any;
  let service: ProfileRevisionService;
  let rows: Map<string, any>;
  let doctor: ReturnType<typeof makeDoctor>;
  let facility: ReturnType<typeof makeFacility>;

  const withRelations = (row: any) =>
    row && {
      ...row,
      doctor: row.doctorId ? doctor : null,
      facility: row.facilityId ? facility : null,
    };
  const matches = (row: any, where: any) =>
    (!where.id || row.id === where.id) &&
    (!where.doctorId || row.doctorId === where.doctorId) &&
    (!where.facilityId || row.facilityId === where.facilityId) &&
    (!where.status ||
      (typeof where.status === 'string'
        ? row.status === where.status
        : where.status.in.includes(row.status)));

  beforeEach(() => {
    rows = new Map();
    doctor = makeDoctor();
    facility = makeFacility();
    prisma = {
      $transaction: jest.fn((callback) => callback(prisma)),
      doctor: {
        findUnique: jest.fn(async () => doctor),
        update: jest.fn(),
      },
      doctorCredential: {
        findFirst: jest.fn().mockResolvedValue(null),
        deleteMany: jest.fn(),
        createMany: jest.fn(),
      },
      healthcareFacility: {
        findUnique: jest.fn(async () => facility),
        findFirst: jest.fn().mockResolvedValue(null),
        update: jest.fn(),
      },
      profileRevisionRequest: {
        create: jest.fn(async ({ data }) => {
          rows.set(data.id, { createdAt: new Date(), ...data });
        }),
        findUnique: jest.fn(async ({ where }) =>
          withRelations(rows.get(where.id)),
        ),
        findFirst: jest.fn(async ({ where }) =>
          withRelations(
            [...rows.values()].find((row) => matches(row, where)) ?? null,
          ),
        ),
        findMany: jest.fn(async () => [...rows.values()]),
        updateMany: jest.fn(async ({ where, data }) => {
          const row = rows.get(where.id);
          if (!row || !matches(row, where)) return { count: 0 };
          Object.assign(row, data);
          return { count: 1 };
        }),
      },
      medicalContract: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'ct-1', familyUnit: { representativeUserId: 'family-1' } },
        ]),
      },
      facilitySettlement: { update: jest.fn(), updateMany: jest.fn() },
      b2bStaffingContract: { create: jest.fn() },
      user: {
        findMany: jest.fn().mockResolvedValue([{ id: 'admin-user' }]),
        update: jest.fn(),
      },
      notification: { create: jest.fn(), createMany: jest.fn() },
      auditLog: { create: jest.fn() },
    };
    let uploaded = 0;
    storage = {
      uploadFile: jest.fn(async (_file, folder) => `${folder}/${++uploaded}`),
      deleteFile: jest.fn().mockResolvedValue(undefined),
      downloadFile: jest.fn(),
    };
    service = new ProfileRevisionService(prisma, storage);
  });

  const submitDoctor = () =>
    service.submitDoctor(doctorActor, cchnRenewal(), { cchnFiles: [pdf] });
  const submitBankChange = () =>
    service.submitFacility(facilityActor, {
      bankName: 'BIDV',
      bankBin: '970418',
      bankCode: 'bidv',
      bankAccountNumber: '2222333344',
    });

  describe('gửi bản chỉnh sửa', () => {
    it('bác sĩ gia hạn CCHN: chờ CSYT, chỉ lưu giấy tờ thay đổi, hồ sơ không đổi', async () => {
      const view = await submitDoctor();

      expect(view.status).toBe('PENDING_FACILITY_REVIEW');
      expect(view.changes.map((c) => c.field)).toEqual([
        'credentials.PRACTICE_LICENSE_CCHN',
      ]);
      expect(view.changes[0].currentValue).toContain('CCHN-001');
      expect(view.changes[0].proposedValue).toContain('CCHN-002');
      expect(storage.uploadFile.mock.calls[0][1]).toBe(
        `doctor-credentials/doc-1/revisions/${view.id}`,
      );
      expect(prisma.doctor.update).not.toHaveBeenCalled();
      expect(prisma.doctorCredential.deleteMany).not.toHaveBeenCalled();
      expect(prisma.notification.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          userId: 'fac-user',
          type: 'DOCTOR_REVISION_SUBMITTED',
        }),
      });
    });

    it('từ chối khi hồ sơ chưa ACTIVE', async () => {
      doctor.onboardingStatus = 'SUSPENDED';
      await expect(submitDoctor()).rejects.toThrow('đình chỉ');
      expect(storage.uploadFile).not.toHaveBeenCalled();
    });

    it('409 khi đã có bản chờ duyệt', async () => {
      await submitDoctor();
      await expect(submitDoctor()).rejects.toMatchObject({ status: 409 });
    });

    it('từ chối khi không có thay đổi', async () => {
      const same = cchnRenewal();
      same.credentials[0].certificateNumber = 'CCHN-001';
      same.credentials[0].keepFileIds = ['PRACTICE_LICENSE_CCHN-file'];
      await expect(service.submitDoctor(doctorActor, same)).rejects.toThrow(
        'Không có thay đổi',
      );
    });

    it('409 khi số CCHN thuộc bác sĩ khác, không tải tệp', async () => {
      prisma.doctorCredential.findFirst.mockResolvedValue({ id: 'other' });
      await expect(submitDoctor()).rejects.toMatchObject({ status: 409 });
      expect(storage.uploadFile).not.toHaveBeenCalled();
    });

    it('422 khi giấy tờ thiếu tệp', async () => {
      await expect(
        service.submitDoctor(doctorActor, cchnRenewal()),
      ).rejects.toMatchObject({ status: 422 });
    });

    it('CSYT đổi ngân hàng: chờ Admin, vẫn ACTIVE', async () => {
      const view = await submitBankChange();

      expect(view.status).toBe('PENDING_ADMIN_REVIEW');
      expect(rows.get(view.id).proposedChanges).toEqual({
        bankName: 'BIDV',
        bankBin: '970418',
        bankCode: 'BIDV',
        bankAccountNumber: '2222333344',
      });
      expect(prisma.healthcareFacility.update).not.toHaveBeenCalled();
    });

    it('CSYT đổi địa chỉ: duyệt xong cập nhật cả Tỉnh và Phường', async () => {
      const addressService = {
        validateProvinceWard: jest.fn().mockResolvedValue(true),
      };
      service = new ProfileRevisionService(
        prisma,
        storage,
        addressService as any,
      );

      await expect(
        service.submitFacility(facilityActor, { address: '45 Lê Lợi' }),
      ).rejects.toMatchObject({ status: 422 });

      const { id } = await service.submitFacility(facilityActor, {
        address: '45 Lê Lợi',
        provinceName: 'Thành phố Huế',
        wardName: 'Phường Thuận Hóa',
      });
      const expected = {
        address: '45 Lê Lợi, Phường Thuận Hóa, Thành phố Huế',
        provinceName: 'Thành phố Huế',
        wardName: 'Phường Thuận Hóa',
      };
      expect(rows.get(id).proposedChanges).toEqual(expected);

      await service.reviewByAdmin(adminActor, id, { approved: true });
      expect(
        prisma.healthcareFacility.update.mock.calls[0][0].data,
      ).toMatchObject(expected);
    });

    it('409 khi số giấy phép hoạt động đã thuộc cơ sở khác', async () => {
      prisma.healthcareFacility.findFirst.mockResolvedValue({ id: 'fac-2' });
      await expect(
        service.submitFacility(facilityActor, { licenseNumber: '99999/BYT' }),
      ).rejects.toMatchObject({ status: 409 });
    });
  });

  describe('duyệt bản chỉnh sửa của bác sĩ', () => {
    it('CSYT duyệt cấp 1 rồi Admin áp dụng, giữ ACTIVE và báo gia đình khi đổi học vị', async () => {
      const { id } = await submitDoctor();

      await service.reviewByFacility(facilityActor, id, { approved: true });
      expect(rows.get(id).status).toBe('PENDING_ADMIN_REVIEW');
      expect(prisma.doctorCredential.createMany).not.toHaveBeenCalled();

      await service.reviewByAdmin(adminActor, id, { approved: true });

      expect(rows.get(id).status).toBe('APPROVED');
      expect(prisma.doctorCredential.deleteMany).toHaveBeenCalledWith({
        where: {
          doctorId: 'doc-1',
          credentialType: { in: ['PRACTICE_LICENSE_CCHN'] },
        },
      });
      expect(
        prisma.doctorCredential.createMany.mock.calls[0][0].data[0],
      ).toMatchObject({
        certificateNumber: 'CCHN-002',
        facilityVerified: true,
        facilityVerifiedBy: 'fac-user',
        platformApproved: true,
        platformApprovedBy: 'admin-user',
      });
      expect(prisma.doctor.update.mock.calls[0][0].data).not.toHaveProperty(
        'onboardingStatus',
      );
      // Tệp cũ chỉ bị thay thế mới được dọn.
      expect(storage.deleteFile).toHaveBeenCalledTimes(1);
      expect(storage.deleteFile).toHaveBeenCalledWith('old/cchn.pdf');
      // Đổi CCHN không phải đổi chuyên khoa/học vị.
      expect(prisma.medicalContract.findMany).not.toHaveBeenCalled();
    });

    it('báo chủ hộ hợp đồng đang hiệu lực khi đổi học hàm/học vị', async () => {
      rows.set('rev-t', {
        id: 'rev-t',
        subjectType: 'DOCTOR',
        doctorId: 'doc-1',
        status: 'PENDING_ADMIN_REVIEW',
        submittedBy: 'doc-user',
        proposedChanges: { academicTitle: 'BS.CKII' },
        previousValues: {},
        proposedFiles: [],
      });

      await service.reviewByAdmin(adminActor, 'rev-t', { approved: true });

      expect(prisma.medicalContract.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { doctorId: 'doc-1', status: 'ACTIVE' },
        }),
      );
      expect(prisma.notification.createMany).toHaveBeenCalledWith({
        data: [
          expect.objectContaining({
            userId: 'family-1',
            type: 'CARE_DOCTOR_PROFILE_UPDATED',
            referenceId: 'ct-1',
          }),
        ],
      });
    });

    it('403 với CSYT khác', async () => {
      const { id } = await submitDoctor();
      await expect(
        service.reviewByFacility(
          { id: 'other', role: 'HEALTHCARE_FACILITY' } as any,
          id,
          { approved: true },
        ),
      ).rejects.toMatchObject({ status: 403 });
    });

    it('Admin không duyệt được khi CSYT chưa duyệt', async () => {
      const { id } = await submitDoctor();
      await expect(
        service.reviewByAdmin(adminActor, id, { approved: true }),
      ).rejects.toMatchObject({ status: 409 });
    });

    it('422 khi từ chối không có lý do; có lý do thì xóa tệp mới, hồ sơ giữ nguyên', async () => {
      const { id } = await submitDoctor();
      await expect(
        service.reviewByFacility(facilityActor, id, { approved: false }),
      ).rejects.toMatchObject({ status: 422 });

      await service.reviewByFacility(facilityActor, id, {
        approved: false,
        rejectionReason: 'Ảnh scan mờ',
      });

      expect(rows.get(id)).toMatchObject({
        status: 'REJECTED',
        rejectionReason: 'Ảnh scan mờ',
      });
      expect(storage.deleteFile).toHaveBeenCalledWith(
        `doctor-credentials/doc-1/revisions/${id}/1`,
      );
      expect(storage.deleteFile).not.toHaveBeenCalledWith('old/cchn.pdf');
      expect(prisma.doctor.update).not.toHaveBeenCalled();
    });
  });

  describe('duyệt bản chỉnh sửa của CSYT', () => {
    it('áp dụng ngân hàng, không tạo hợp đồng B2B, không sửa kỳ quyết toán đã tạo', async () => {
      const { id } = await submitBankChange();

      await service.reviewByAdmin(adminActor, id, { approved: true });

      const { data } = prisma.healthcareFacility.update.mock.calls[0][0];
      expect(data).toMatchObject({
        bankName: 'BIDV',
        bankBin: '970418',
        bankAccountNumber: '2222333344',
      });
      expect(data).not.toHaveProperty('verificationStatus');
      expect(prisma.b2bStaffingContract.create).not.toHaveBeenCalled();
      expect(prisma.facilitySettlement.update).not.toHaveBeenCalled();
      expect(prisma.facilitySettlement.updateMany).not.toHaveBeenCalled();
    });
  });

  describe('thông báo', () => {
    const adminNotice = (type: string) => ({
      data: [expect.objectContaining({ userId: 'admin-user', type })],
    });
    const submitterNotice = (userId: string, type: string) => ({
      data: expect.objectContaining({ userId, type }),
    });

    it('báo Admin khi CSYT gửi bản chỉnh sửa và khi CSYT duyệt cấp 1', async () => {
      await submitBankChange();
      expect(prisma.notification.createMany).toHaveBeenLastCalledWith(
        adminNotice('FACILITY_REVISION_SUBMITTED'),
      );

      const { id } = await submitDoctor();
      await service.reviewByFacility(facilityActor, id, { approved: true });
      expect(prisma.notification.createMany).toHaveBeenLastCalledWith(
        adminNotice('DOCTOR_REVISION_SUBMITTED'),
      );
    });

    it('báo người gửi khi được duyệt', async () => {
      const { id } = await submitBankChange();
      await service.reviewByAdmin(adminActor, id, { approved: true });
      expect(prisma.notification.create).toHaveBeenLastCalledWith(
        submitterNotice('fac-user', 'PROFILE_REVISION_APPROVED'),
      );
    });

    it('báo người gửi khi bị từ chối', async () => {
      const { id } = await submitDoctor();
      await service.reviewByFacility(facilityActor, id, {
        approved: false,
        rejectionReason: 'Ảnh scan mờ',
      });
      expect(prisma.notification.create).toHaveBeenLastCalledWith(
        submitterNotice('doc-user', 'PROFILE_REVISION_REJECTED'),
      );
    });
  });

  it('người duyệt thấy được thay đổi chỉ ở chuyên khoa phụ', () => {
    const [change] = buildRevisionChanges(
      {
        id: 'rev-1',
        subjectType: 'DOCTOR',
        proposedChanges: {
          specialty: 'Y học gia đình',
          specialtyNames: ['Y học gia đình', 'Nhi khoa'],
        },
      },
      { specialty: 'Y học gia đình', specialtyNames: ['Y học gia đình'] },
    );
    expect(change!.currentValue).toBe('Y học gia đình');
    expect(change!.proposedValue).toBe('Y học gia đình (chính), Nhi khoa');
  });

  describe('rút lại', () => {
    it('bác sĩ rút khi còn chờ CSYT và gửi được bản mới', async () => {
      const { id } = await submitDoctor();

      const view = await service.cancel(doctorActor, id);

      expect(view.status).toBe('CANCELLED');
      expect(storage.deleteFile).toHaveBeenCalledWith(
        `doctor-credentials/doc-1/revisions/${id}/1`,
      );
      await expect(submitDoctor()).resolves.toMatchObject({
        status: 'PENDING_FACILITY_REVIEW',
      });
    });

    it('bác sĩ không rút được sau cấp 1', async () => {
      const { id } = await submitDoctor();
      await service.reviewByFacility(facilityActor, id, { approved: true });
      await expect(service.cancel(doctorActor, id)).rejects.toThrow(
        'không thể rút lại',
      );
    });

    it('CSYT rút khi còn chờ Admin; người khác không rút được', async () => {
      const { id } = await submitBankChange();
      await expect(
        service.cancel(
          { id: 'other', role: 'HEALTHCARE_FACILITY' } as any,
          id,
        ),
      ).rejects.toMatchObject({ status: 404 });
      await expect(service.cancel(facilityActor, id)).resolves.toMatchObject({
        status: 'CANCELLED',
      });
    });
  });

  describe('tự hủy', () => {
    it('hủy bản đang chờ kèm lý do hệ thống và trả về tệp cần dọn', async () => {
      prisma.profileRevisionRequest.findMany.mockResolvedValue([
        { id: 'rev-1', proposedFiles: [{ fileKey: 'k1' }] },
      ]);
      prisma.profileRevisionRequest.updateMany.mockResolvedValue({ count: 1 });

      const keys = await cancelPendingProfileRevisions(
        prisma,
        { userId: 'doc-user' },
        'Đình chỉ',
      );

      expect(keys).toEqual(['k1']);
      expect(prisma.profileRevisionRequest.updateMany).toHaveBeenCalledWith({
        where: { id: { in: ['rev-1'] } },
        data: expect.objectContaining({
          status: 'CANCELLED',
          cancelReason: 'Đình chỉ',
        }),
      });
    });

    it('cho phép gửi, hiển thị và duyệt thay đổi experienceYears qua bản chỉnh sửa', async () => {
      const submitted = await service.submitDoctor(
        doctorActor,
        { experienceYears: 14 },
        {},
      );
      expect(submitted.changes).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            field: 'experienceYears',
            currentValue: '8 năm',
            proposedValue: '14 năm',
          }),
        ]),
      );

      await service.reviewByFacility(facilityActor, submitted.id, {
        approved: true,
      });
      await service.reviewByAdmin(adminActor, submitted.id, {
        approved: true,
      });

      expect(prisma.doctor.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'doc-1' },
          data: expect.objectContaining({ experienceYears: 14 }),
        }),
      );
    });
  });
});
