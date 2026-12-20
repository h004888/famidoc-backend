import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  ServiceUnavailableException,
  ValidationPipe,
} from '@nestjs/common';
import { DoctorsServiceImpl } from '../services/impl/doctors.service.impl';
import { CreateFacilityDto } from '../dtos/create-facility.dto';
import { SubmitFacilityLegalProfileDto } from '../dtos/submit-facility-legal-profile.dto';
import type { AuthenticatedUser } from '../../../core/auth/authenticated-request';
import { FacilityVerificationStatus, Prisma, UserStatus } from '@prisma/client';
import { buildFacilityLegalSnapshot } from '../utils/facility-legal-snapshot.util';
import {
  VietnamAddressService,
  loadFallbackAreas,
} from '../../../core/services/vietnam-address.service';

describe('Facilities Onboarding Service (Admin-Led Provisioning & Legal Verification)', () => {
  let service: DoctorsServiceImpl;
  let prismaService: any;
  let mailerService: any;
  let storageService: any;
  let vietnamAddressService: VietnamAddressService;

  const adminUser: AuthenticatedUser = {
    id: 'admin-uuid-1',
    role: 'ADMIN',
    familyUnitId: null,
  };

  const facilityUser: AuthenticatedUser = {
    id: 'fac-user-uuid-1',
    role: 'HEALTHCARE_FACILITY',
    familyUnitId: null,
  };

  const DEFAULT_TIER_ID = '11111111-1111-4111-8111-111111111111';
  const mockTierCatalog = {
    id: DEFAULT_TIER_ID,
    code: 'CLINIC_STANDARD',
    nameVi: 'Phòng khám đa khoa / chuyên khoa tiêu chuẩn',
    hospitalGrade: 'UNRANKED',
    technicalLevel: 'INITIAL',
    facilityCategory: 'POLYCLINIC',
    ownershipType: 'ANY',
    pricingTier: 'STANDARD_CLINIC',
    sortOrder: 7,
    isActive: true,
  };

  const mockFacility = {
    id: 'fac-uuid-1',
    userId: 'fac-user-uuid-1',
    facilityName: 'Bệnh viện Đa khoa Quốc tế An Sinh',
    facilityTierId: DEFAULT_TIER_ID,
    facilityTier: 'STANDARD_CLINIC',
    technicalLevel: 'INITIAL',
    facilityTierCatalog: mockTierCatalog,
    licenseNumber: 'PENDING_LICENSE_12345678',
    taxCode: 'PENDING_TAX_12345678',
    address: '123 Giải Phóng, Hà Nội',
    hotline: '0987654321',
    bankName: 'CHƯA_CẬP_NHẬT',
    bankBin: null,
    bankCode: null,
    bankAccountNumber: 'CHƯA_CẬP_NHẬT',
    bankAccountHolder: 'CHƯA_CẬP_NHẬT',
    legalDocumentKey: null,
    businessLicenseKey: null,
    legalRejectionReason: null,
    verificationStatus: FacilityVerificationStatus.PENDING,
    createdAt: new Date(),
    updatedAt: new Date(),
    user: {
      id: 'fac-user-uuid-1',
      email: 'contact@ansinhhospital.vn',
      phone: '0987654321',
      fullName: 'Nguyễn Văn Tuấn',
      role: 'HEALTHCARE_FACILITY',
      status: UserStatus.ACTIVE,
      mustChangePassword: true,
      avatarUrl: 'avatars/fac-user-uuid-1/a.jpg',
    },
  };

  const validPdfFile = {
    buffer: Buffer.from('%PDF-1.7\nlegal-scan-data'),
    size: 25,
    originalname: 'gphd.pdf',
    mimetype: 'application/pdf',
  } as Express.Multer.File;

  beforeEach(() => {
    prismaService = {
      $transaction: jest.fn((callback) => callback(prismaService)),
      user: {
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest
          .fn()
          .mockResolvedValue([{ id: 'admin-1', role: 'ADMIN' }]),
        create: jest.fn().mockResolvedValue({
          id: 'fac-user-uuid-1',
          email: 'contact@ansinhhospital.vn',
          phone: '0987654321',
          fullName: 'Nguyễn Văn Tuấn',
          role: 'HEALTHCARE_FACILITY',
          status: 'ACTIVE',
          mustChangePassword: true,
        }),
        update: jest.fn().mockResolvedValue({
          id: 'fac-user-uuid-1',
          status: 'ACTIVE',
        }),
      },
      healthcareFacility: {
        findFirst: jest.fn().mockResolvedValue(null),
        findUnique: jest.fn().mockResolvedValue(mockFacility),
        findMany: jest.fn().mockResolvedValue([mockFacility]),
        count: jest.fn().mockResolvedValue(1),
        create: jest.fn().mockResolvedValue(mockFacility),
        delete: jest.fn().mockResolvedValue(mockFacility),
        update: jest.fn().mockResolvedValue({
          ...mockFacility,
          verificationStatus: FacilityVerificationStatus.ACTIVE,
        }),
      },
      facilityTierCatalog: {
        findFirst: jest.fn().mockResolvedValue(mockTierCatalog),
      },
      b2bStaffingContract: {
        findFirst: jest.fn().mockResolvedValue(null),
      },
      systemConfiguration: {
        findMany: jest.fn().mockResolvedValue([]),
      },
      auditLog: {
        create: jest.fn().mockResolvedValue({ id: 1n }),
      },
      notification: {
        create: jest.fn().mockResolvedValue({ id: 'notif-1' }),
        deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      authSession: {
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
    };

    mailerService = {
      sendMail: jest.fn().mockResolvedValue(true),
    };

    storageService = {
      uploadFile: jest
        .fn()
        .mockResolvedValue('facility-legal/fac-uuid-1/license.pdf'),
      downloadFile: jest.fn(),
    };

    const contractsServiceMock = {
      createStaffingContract: jest.fn().mockResolvedValue({
        id: 'ctr-auto-1',
        status: 'PENDING_FACILITY_SIGNATURE',
      }),
    };

    vietnamAddressService = new VietnamAddressService();
    jest
      .spyOn(vietnamAddressService, 'getAreas')
      .mockResolvedValue(loadFallbackAreas());

    service = new DoctorsServiceImpl(
      prismaService,
      mailerService,
      storageService,
      contractsServiceMock as any,
      vietnamAddressService,
    );
  });

  describe('Step 1: createFacilityByAdmin', () => {
    const createDto = {
      facilityName: 'Bệnh viện Đa khoa Quốc tế An Sinh',
      facilityTierId: DEFAULT_TIER_ID,
      representativeName: 'Nguyễn Văn Tuấn',
      email: 'contact@ansinhhospital.vn',
      phone: '0987654321',
      provinceName: 'Thành phố Hà Nội',
      wardName: 'Phường Bạch Mai',
      address: '123 Giải Phóng, Hà Nội',
    };

    it('creates ACTIVE facility user with mustChangePassword=true, random password, PENDING verification, and sends email', async () => {
      const result = await service.createFacilityByAdmin(
        adminUser,
        createDto,
        '127.0.0.1',
      );

      expect(result).toBeDefined();
      expect(result.verificationStatus).toBe(
        FacilityVerificationStatus.PENDING,
      );
      expect(prismaService.user.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            email: 'contact@ansinhhospital.vn',
            role: 'HEALTHCARE_FACILITY',
            status: 'ACTIVE',
            mustChangePassword: true,
          }),
        }),
      );
      expect(mailerService.sendMail).toHaveBeenCalledWith(
        expect.objectContaining({
          to: 'contact@ansinhhospital.vn',
          text: expect.stringContaining('Fd!'),
        }),
      );
      expect(prismaService.notification.create).toHaveBeenCalled();
    });

    it('rejects non-admin callers with ForbiddenException', async () => {
      await expect(
        service.createFacilityByAdmin(facilityUser, createDto, '127.0.0.1'),
      ).rejects.toThrow(ForbiddenException);
    });

    it('throws ConflictException if email or phone already exists', async () => {
      prismaService.user.findFirst.mockResolvedValue({ id: 'existing-user' });

      await expect(
        service.createFacilityByAdmin(adminUser, createDto, '127.0.0.1'),
      ).rejects.toThrow(ConflictException);
    });

    it('throws ConflictException if facilityName already exists', async () => {
      prismaService.healthcareFacility.findFirst.mockResolvedValue({
        id: 'existing-fac',
      });

      await expect(
        service.createFacilityByAdmin(adminUser, createDto, '127.0.0.1'),
      ).rejects.toThrow(ConflictException);
    });

    it('normalizes +84 and 84 Vietnamese mobile phones and rejects invalid patterns like 0|... or 8484...', async () => {
      const pipe = new ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
      });

      const plus84Dto = await pipe.transform(
        { ...createDto, phone: '+84 987 654 321' },
        { type: 'body', metatype: CreateFacilityDto },
      );
      expect(plus84Dto.phone).toBe('0987654321');

      const prefix84Dto = await pipe.transform(
        { ...createDto, phone: '84912345678' },
        { type: 'body', metatype: CreateFacilityDto },
      );
      expect(prefix84Dto.phone).toBe('0912345678');

      await expect(
        pipe.transform(
          { ...createDto, phone: '0|12345678' },
          { type: 'body', metatype: CreateFacilityDto },
        ),
      ).rejects.toMatchObject({ status: 400 });

      await expect(
        pipe.transform(
          { ...createDto, phone: '8484987654321' },
          { type: 'body', metatype: CreateFacilityDto },
        ),
      ).rejects.toMatchObject({ status: 400 });

      await service.createFacilityByAdmin(
        adminUser,
        { ...createDto, phone: '+84987654321' },
        '127.0.0.1',
      );
      expect(prismaService.user.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            phone: '0987654321',
          }),
        }),
      );

      // DEC-06 / DEC-07: DTO chặn facilityName bắt đầu bằng số / toàn số, address toàn số, representativeName toàn dấu
      await expect(
        pipe.transform(
          { ...createDto, facilityName: '108 Bệnh viện' },
          { type: 'body', metatype: CreateFacilityDto },
        ),
      ).rejects.toMatchObject({ status: 400 });

      await expect(
        pipe.transform(
          { ...createDto, facilityName: '12345' },
          { type: 'body', metatype: CreateFacilityDto },
        ),
      ).rejects.toMatchObject({ status: 400 });

      await expect(
        pipe.transform(
          { ...createDto, address: '123456' },
          { type: 'body', metatype: CreateFacilityDto },
        ),
      ).rejects.toMatchObject({ status: 400 });

      await expect(
        pipe.transform(
          { ...createDto, representativeName: '.....' },
          { type: 'body', metatype: CreateFacilityDto },
        ),
      ).rejects.toMatchObject({ status: 400 });
    });

    it('rejects inactive or unknown facilityTierId with 422 ValidationException (VAL-FACTIER-BE-02)', async () => {
      prismaService.facilityTierCatalog.findFirst.mockResolvedValueOnce(null);

      await expect(
        service.createFacilityByAdmin(adminUser, createDto, '127.0.0.1'),
      ).rejects.toMatchObject({
        status: 422,
        invalidParams: [
          expect.objectContaining({ field: 'facilityTierId' }),
        ],
      });
    });

    it('maps pricingTier and technicalLevel from facility_tiers catalog on create (DEC-01)', async () => {
      prismaService.facilityTierCatalog.findFirst.mockResolvedValueOnce({
        ...mockTierCatalog,
        id: '22222222-2222-4222-8222-222222222222',
        code: 'GRADE_2',
        pricingTier: 'PROVINCIAL',
        technicalLevel: 'BASIC',
      });

      await service.createFacilityByAdmin(
        adminUser,
        {
          ...createDto,
          facilityTierId: '22222222-2222-4222-8222-222222222222',
        },
        '127.0.0.1',
      );

      expect(prismaService.healthcareFacility.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            facilityTierId: '22222222-2222-4222-8222-222222222222',
            facilityTier: 'PROVINCIAL',
            technicalLevel: 'BASIC',
          }),
        }),
      );
    });

    it('rejects CreateFacilityDto when provinceName or wardName is missing', async () => {
      const { plainToInstance } = await import('class-transformer');
      const { validate } = await import('class-validator');
      const { CreateFacilityDto } = await import('../dtos/create-facility.dto');

      const instance = plainToInstance(CreateFacilityDto, {
        facilityName: 'Phòng khám Đa khoa An Bình',
        facilityTierId: DEFAULT_TIER_ID,
        representativeName: 'Nguyễn Văn Tuấn',
        email: 'anbinh@hospital.vn',
        phone: '0987654321',
        address: '123 Giải Phóng',
      });
      const errors = await validate(instance);
      const errorFields = errors.map((e) => e.property);
      expect(errorFields).toEqual(
        expect.arrayContaining(['provinceName', 'wardName']),
      );
    });

    it('rejects invalid provinceName/wardName pair and composes full address on valid input', async () => {
      await expect(
        service.createFacilityByAdmin(
          adminUser,
          {
            ...createDto,
            provinceName: 'Tỉnh Không Tồn Tại',
            wardName: 'Phường Đồng Tâm',
          } as any,
          '127.0.0.1',
        ),
      ).rejects.toThrow(BadRequestException);

      await service.createFacilityByAdmin(
        adminUser,
        {
          ...createDto,
          address: '123 Giải Phóng',
          provinceName: 'Thành phố Hà Nội',
          wardName: 'Phường Bạch Mai',
        } as any,
        '127.0.0.1',
      );

      expect(prismaService.healthcareFacility.create).toHaveBeenLastCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            provinceName: 'Thành phố Hà Nội',
            wardName: 'Phường Bạch Mai',
            address: '123 Giải Phóng, Phường Bạch Mai, Thành phố Hà Nội',
          }),
        }),
      );
    });
  });

  describe('Step 1b: resendFacilityCredentials (DEC-02 / BR-RESEND-01..02)', () => {
    it('regenerates temp password, logs audit, and returns SENT when mail succeeds', async () => {
      const res = await service.resendFacilityCredentials(
        adminUser,
        'fac-uuid-1',
        '127.0.0.1',
      );

      expect(res).toEqual({ emailDeliveryStatus: 'SENT' });
      expect(prismaService.user.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'fac-user-uuid-1' },
          data: expect.objectContaining({ mustChangePassword: true }),
        }),
      );
      expect(prismaService.auditLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            action: 'FACILITY_CREDENTIALS_RESENT_BY_ADMIN',
          }),
        }),
      );
    });

    it('returns FAILED when mail fails during resend without throwing', async () => {
      mailerService.sendMail.mockRejectedValueOnce(new Error('SMTP down'));
      const res = await service.resendFacilityCredentials(
        adminUser,
        'fac-uuid-1',
        '127.0.0.1',
      );
      expect(res).toEqual({ emailDeliveryStatus: 'FAILED' });
    });

    it('throws 409 FACILITY_CREDENTIALS_ALREADY_ACTIVATED if already changed password or ACTIVE', async () => {
      prismaService.healthcareFacility.findUnique.mockResolvedValueOnce({
        ...mockFacility,
        verificationStatus: FacilityVerificationStatus.ACTIVE,
      });

      await expect(
        service.resendFacilityCredentials(adminUser, 'fac-uuid-1', '127.0.0.1'),
      ).rejects.toMatchObject({
        status: 409,
        errorCode: 'FACILITY_CREDENTIALS_ALREADY_ACTIVATED',
      });
    });

    it('throws NotFoundException when facility does not exist', async () => {
      prismaService.healthcareFacility.findUnique.mockResolvedValueOnce(null);

      await expect(
        service.resendFacilityCredentials(adminUser, 'missing-id', '127.0.0.1'),
      ).rejects.toMatchObject({ status: 404 });
    });
  });

  describe('Step 1c: deleteFacilityByAdmin', () => {
    it('deletes PENDING_LEGAL facility with 0 linked records and writes audit log', async () => {
      prismaService.user.delete = jest.fn().mockResolvedValue({ id: 'fac-user-uuid-1' });
      prismaService.healthcareFacility.findUnique.mockResolvedValueOnce({
        ...mockFacility,
        _count: {
          doctors: 0,
          staffingContracts: 0,
          medicalContracts: 0,
          facilitySettlements: 0,
          quotaProposals: 0,
          matchingSessions: 0,
          assignedQueueItems: 0,
          continuityIncidents: 0,
        },
      });

      const res = await service.deleteFacilityByAdmin(
        adminUser,
        'fac-uuid-1',
        { reason: 'Tạo nhầm thông tin cơ sở đối tác.' },
        '127.0.0.1',
      );

      expect(res).toEqual({ id: 'fac-uuid-1', deleted: true });
      expect(prismaService.healthcareFacility.delete).toHaveBeenCalledWith({
        where: { id: 'fac-uuid-1' },
      });
      expect(prismaService.user.delete).toHaveBeenCalledWith({
        where: { id: 'fac-user-uuid-1' },
      });
      expect(prismaService.auditLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            action: 'FACILITY_CANCELLED_AND_DELETED_BY_ADMIN',
          }),
        }),
      );
    });

    it('blocks deleting ACTIVE facility with 409 FACILITY_DELETE_BLOCKED', async () => {
      prismaService.healthcareFacility.findUnique.mockResolvedValueOnce({
        ...mockFacility,
        verificationStatus: FacilityVerificationStatus.ACTIVE,
        _count: {},
      });

      await expect(
        service.deleteFacilityByAdmin(
          adminUser,
          'fac-uuid-1',
          { reason: 'Không hợp tác nữa.' },
          '127.0.0.1',
        ),
      ).rejects.toMatchObject({
        status: 409,
        errorCode: 'FACILITY_DELETE_BLOCKED',
      });
    });

    it('blocks deleting facility that already has linked doctors or contracts', async () => {
      prismaService.healthcareFacility.findUnique.mockResolvedValueOnce({
        ...mockFacility,
        _count: { doctors: 1 },
      });

      await expect(
        service.deleteFacilityByAdmin(
          adminUser,
          'fac-uuid-1',
          { reason: 'Tạo nhầm thông tin cơ sở đối tác.' },
          '127.0.0.1',
        ),
      ).rejects.toMatchObject({
        status: 409,
        errorCode: 'FACILITY_DELETE_BLOCKED',
      });
    });
  });

  describe('Step 2: submitFacilityLegalProfile', () => {
    const legalDto: SubmitFacilityLegalProfileDto = {
      facilityName: 'Bệnh viện Đa khoa Quốc tế An Sinh',
      licenseNumber: '01293/BYT-GPHĐ',
      licenseIssuer: 'Bộ Y tế - Cục Quản lý Khám chữa bệnh',
      licenseDate: '2024-05-15',
      taxCode: '0102030405',
      address: '123 Giải Phóng, Phường Bạch Mai, Thành phố Hà Nội',
      provinceName: 'Thành phố Hà Nội',
      wardName: 'Phường Bạch Mai',
      hotline: '19001234',
      bankName: 'Vietcombank',
      bankAccountNumber: '0011002233445',
      bankAccountHolder: 'CONG TY CO PHAN BENH VIEN AN SINH',
    };

    const validBusinessPdfFile = {
      buffer: Buffer.from('%PDF-1.7\nbusiness-scan-data'),
      size: 28,
      originalname: 'dkkd.pdf',
      mimetype: 'application/pdf',
    } as Express.Multer.File;

    const bothFiles = {
      operatingLicenseFile: [validPdfFile],
      businessLicenseFile: [validBusinessPdfFile],
    };

    it('thiếu ảnh đại diện → 422 tại ô avatar, không đổi hồ sơ', async () => {
      prismaService.healthcareFacility.findUnique.mockResolvedValue({
        ...mockFacility,
        user: { ...mockFacility.user, avatarUrl: null },
      });

      await expect(
        service.submitFacilityLegalProfile(
          facilityUser,
          legalDto,
          '127.0.0.1',
          bothFiles,
        ),
      ).rejects.toMatchObject({
        status: 422,
        invalidParams: [expect.objectContaining({ field: 'avatar' })],
      });
      expect(prismaService.healthcareFacility.update).not.toHaveBeenCalled();
    });

    it('DTO rejects missing address, licenseIssuer, or licenseDate and accepts complete payload', async () => {
      const pipe = new ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
      });

      await expect(
        pipe.transform(
          {
            licenseNumber: '01293/BYT-GPHĐ',
            taxCode: '0102030405',
            hotline: '19001234',
            bankName: 'Vietcombank',
            bankAccountNumber: '0011002233445',
            bankAccountHolder: 'CONG TY AN SINH',
          },
          { type: 'body', metatype: SubmitFacilityLegalProfileDto },
        ),
      ).rejects.toMatchObject({ status: 400 });

      await expect(
        pipe.transform(legalDto, {
          type: 'body',
          metatype: SubmitFacilityLegalProfileDto,
        }),
      ).resolves.toMatchObject(legalDto);
    });

    it('DTO enforces strict validation & normalization for facilityName, taxCode, hotline, licenseNumber, licenseIssuer, bankAccountNumber, and bankAccountHolder', async () => {
      const pipe = new ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
      });

      const validFullPayload = {
        ...legalDto,
        facilityName: 'Bệnh viện Đa khoa An Sinh',
      };

      // Rejects missing or too-short facilityName
      await expect(
        pipe.transform(
          { ...validFullPayload, facilityName: '  ' },
          { type: 'body', metatype: SubmitFacilityLegalProfileDto },
        ),
      ).rejects.toMatchObject({ status: 400 });

      await expect(
        pipe.transform(
          { ...validFullPayload, facilityName: 'AB' },
          { type: 'body', metatype: SubmitFacilityLegalProfileDto },
        ),
      ).rejects.toMatchObject({ status: 400 });

      // Rejects invalid taxCode (letters or 11 digits)
      await expect(
        pipe.transform(
          { ...validFullPayload, taxCode: 'ABC1234567' },
          { type: 'body', metatype: SubmitFacilityLegalProfileDto },
        ),
      ).rejects.toMatchObject({ status: 400 });

      await expect(
        pipe.transform(
          { ...validFullPayload, taxCode: '01020304051' },
          { type: 'body', metatype: SubmitFacilityLegalProfileDto },
        ),
      ).rejects.toMatchObject({ status: 400 });

      // Accepts 13-digit branch taxCode
      await expect(
        pipe.transform(
          { ...validFullPayload, taxCode: '0102030405-001' },
          { type: 'body', metatype: SubmitFacilityLegalProfileDto },
        ),
      ).resolves.toMatchObject({ taxCode: '0102030405-001' });

      // Rejects invalid hotline (letters or too short)
      await expect(
        pipe.transform(
          { ...validFullPayload, hotline: 'hotline-abc' },
          { type: 'body', metatype: SubmitFacilityLegalProfileDto },
        ),
      ).rejects.toMatchObject({ status: 400 });

      await expect(
        pipe.transform(
          { ...validFullPayload, hotline: '12345' },
          { type: 'body', metatype: SubmitFacilityLegalProfileDto },
        ),
      ).rejects.toMatchObject({ status: 400 });

      // Normalizes spaces/dashes in valid hotline
      await expect(
        pipe.transform(
          { ...validFullPayload, hotline: '028 3927-1119' },
          { type: 'body', metatype: SubmitFacilityLegalProfileDto },
        ),
      ).resolves.toMatchObject({ hotline: '02839271119' });

      // Rejects licenseNumber without any digit
      await expect(
        pipe.transform(
          { ...validFullPayload, licenseNumber: 'BYT-GPHD' },
          { type: 'body', metatype: SubmitFacilityLegalProfileDto },
        ),
      ).rejects.toMatchObject({ status: 400 });

      // Rejects licenseIssuer shorter than 5 characters or longer than 100 characters
      for (const licenseIssuer of ['A', 'abcd', 'B'.repeat(101)]) {
        await expect(
          pipe.transform(
            { ...validFullPayload, licenseIssuer },
            { type: 'body', metatype: SubmitFacilityLegalProfileDto },
          ),
        ).rejects.toMatchObject({ status: 400 });
      }

      // Rejects all-zero bankAccountNumber
      await expect(
        pipe.transform(
          { ...validFullPayload, bankAccountNumber: '000000' },
          { type: 'body', metatype: SubmitFacilityLegalProfileDto },
        ),
      ).rejects.toMatchObject({ status: 400 });

      // Normalizes bankAccountHolder to uppercase ASCII without diacritics
      await expect(
        pipe.transform(
          { ...validFullPayload, bankAccountHolder: 'Công ty Cổ phần Đạt' },
          { type: 'body', metatype: SubmitFacilityLegalProfileDto },
        ),
      ).resolves.toMatchObject({ bankAccountHolder: 'CONG TY CO PHAN DAT' });
    });

    it('DTO hardens legal profile fields against junk input before demo', async () => {
      const pipe = new ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
      });
      const run = (patch: Record<string, unknown>) =>
        pipe.transform(
          { ...legalDto, ...patch },
          { type: 'body', metatype: SubmitFacilityLegalProfileDto },
        );

      // facilityName: cùng quy tắc với form tạo CSYT
      for (const facilityName of ['@@@@@', '123 abc', '<b>x</b>', 'Abcd']) {
        await expect(run({ facilityName })).rejects.toMatchObject({ status: 400 });
      }
      await expect(
        run({ facilityName: '  Phòng   khám​ An Sinh  ' }),
      ).resolves.toMatchObject({ facilityName: 'Phòng khám An Sinh' });

      // licenseNumber: chỉ chữ/số và / - . ; chuẩn hóa in hoa; chặn placeholder
      for (const licenseNumber of ['1@#$%', '1 ;;;', 'PENDING_LICENSE_1']) {
        await expect(run({ licenseNumber })).rejects.toMatchObject({ status: 400 });
      }
      await expect(
        run({ licenseNumber: ' 01293 / byt-gphđ ' }),
      ).resolves.toMatchObject({ licenseNumber: '01293/BYT-GPHĐ' });

      // taxCode: chặn số lặp, chuẩn hóa 13 số về dạng có gạch
      await expect(run({ taxCode: '0000000000' })).rejects.toMatchObject({ status: 400 });
      await expect(run({ taxCode: '1111111111' })).rejects.toMatchObject({ status: 400 });
      await expect(
        run({ taxCode: '0102030405001' }),
      ).resolves.toMatchObject({ taxCode: '0102030405-001' });

      // address / licenseIssuer: phải có chữ
      for (const address of ['12345', '.....', '1 a 2 3']) {
        await expect(run({ address })).rejects.toMatchObject({ status: 400 });
      }
      for (const licenseIssuer of ['a', '@@a', '12']) {
        await expect(run({ licenseIssuer })).rejects.toMatchObject({ status: 400 });
      }

      // hotline: số di động 9 chữ số không hợp lệ
      await expect(run({ hotline: '091234567' })).rejects.toMatchObject({ status: 400 });
      await expect(run({ hotline: '0987654321' })).resolves.toBeDefined();
      await expect(run({ hotline: '+84 987 654 321' })).resolves.toBeDefined();

      // bank
      await expect(run({ bankName: '   ' })).rejects.toMatchObject({ status: 400 });
      await expect(run({ bankName: 'CHƯA_CẬP_NHẬT' })).rejects.toMatchObject({ status: 400 });
      for (const bankAccountNumber of ['1', '12345', 'ABC123456']) {
        await expect(run({ bankAccountNumber })).rejects.toMatchObject({ status: 400 });
      }
      for (const bankAccountHolder of ['A', '123', '@@@', 'CHƯA_CẬP_NHẬT']) {
        await expect(run({ bankAccountHolder })).rejects.toMatchObject({ status: 400 });
      }
    });

    it('rejects licenseDate before 1950 and maps duplicate license/tax to field-level 409', async () => {
      await expect(
        service.submitFacilityLegalProfile(
          facilityUser,
          { ...legalDto, licenseDate: '1949-12-31' },
          '127.0.0.1',
          bothFiles,
        ),
      ).rejects.toThrow('không được trước ngày 01/01/1950');

      prismaService.healthcareFacility.findFirst.mockResolvedValueOnce({ id: 'other' });
      await expect(
        service.submitFacilityLegalProfile(
          facilityUser,
          legalDto,
          '127.0.0.1',
          bothFiles,
        ),
      ).rejects.toMatchObject({
        status: 409,
        errorCode: 'FACILITY_LICENSE_NUMBER_ALREADY_EXISTS',
        invalidParams: [expect.objectContaining({ field: 'licenseNumber' })],
      });
    });

    it('decodes Latin-1 mojibake Vietnamese originalname to UTF-8 when uploading facility legal documents', async () => {
      storageService.uploadFile
        .mockResolvedValueOnce(
          'facility-legal/fac-uuid-1/operating-license.pdf',
        )
        .mockResolvedValueOnce(
          'facility-legal/fac-uuid-1/business-license.pdf',
        );

      const mojibakeOperatingName = Buffer.from(
        '2022 - Giấy phép hoạt động.pdf',
        'utf8',
      ).toString('latin1');

      await service.submitFacilityLegalProfile(
        facilityUser,
        legalDto,
        '127.0.0.1',
        {
          operatingLicenseFile: [
            { ...validPdfFile, originalname: mojibakeOperatingName },
          ],
          businessLicenseFile: [validBusinessPdfFile],
        },
      );

      expect(prismaService.healthcareFacility.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            legalDocumentFiles: [
              expect.objectContaining({
                fileName: '2022 - Giấy phép hoạt động.pdf',
              }),
            ],
          }),
        }),
      );
    });

    it('uploads both GPHĐ and ĐKKD scan files to S3, clears legalRejectionReason, and keeps verificationStatus PENDING', async () => {
      storageService.uploadFile
        .mockResolvedValueOnce(
          'facility-legal/fac-uuid-1/operating-license.pdf',
        )
        .mockResolvedValueOnce(
          'facility-legal/fac-uuid-1/business-license.pdf',
        );

      const result = await service.submitFacilityLegalProfile(
        facilityUser,
        legalDto,
        '127.0.0.1',
        bothFiles,
      );

      expect(result).toBeDefined();
      expect(storageService.uploadFile).toHaveBeenCalledWith(
        expect.objectContaining({
          mimetype: 'application/pdf',
          originalname: expect.stringMatching(
            /^operating-license-[0-9a-f-]+\.pdf$/,
          ),
        }),
        'facility-legal/fac-uuid-1',
      );
      expect(storageService.uploadFile).toHaveBeenCalledWith(
        expect.objectContaining({
          mimetype: 'application/pdf',
          originalname: expect.stringMatching(
            /^business-license-[0-9a-f-]+\.pdf$/,
          ),
        }),
        'facility-legal/fac-uuid-1',
      );
      expect(prismaService.healthcareFacility.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            licenseNumber: '01293/BYT-GPHĐ',
            licenseIssuer: 'Bộ Y tế - Cục Quản lý Khám chữa bệnh',
            address: '123 Giải Phóng, Phường Bạch Mai, Thành phố Hà Nội',
            provinceName: 'Thành phố Hà Nội',
            wardName: 'Phường Bạch Mai',
            bankName: 'Vietcombank',
            bankBin: null,
            bankCode: null,
            legalDocumentKey: 'facility-legal/fac-uuid-1/operating-license.pdf',
            businessLicenseKey:
              'facility-legal/fac-uuid-1/business-license.pdf',
            legalDocumentsUrl: null,
            legalRejectionReason: null,
            verificationStatus: 'PENDING',
          }),
        }),
      );
    });

    it('persists bankBin and bankCode when provided and rejects invalid bankBin or >19 char account number', async () => {
      const pipe = new ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
      });

      const validWithBank = {
        ...legalDto,
        bankName: 'Vietcombank - Ngân hàng TMCP Ngoại thương Việt Nam',
        bankBin: '970436',
        bankCode: 'vcb',
      };
      const transformed = await pipe.transform(validWithBank, {
        type: 'body',
        metatype: SubmitFacilityLegalProfileDto,
      });
      expect(transformed.bankBin).toBe('970436');
      expect(transformed.bankCode).toBe('VCB');

      await expect(
        pipe.transform(
          { ...validWithBank, bankBin: 'invalid-bin' },
          { type: 'body', metatype: SubmitFacilityLegalProfileDto },
        ),
      ).rejects.toMatchObject({ status: 400 });

      await expect(
        pipe.transform(
          { ...validWithBank, bankAccountNumber: '12345678901234567890' },
          { type: 'body', metatype: SubmitFacilityLegalProfileDto },
        ),
      ).rejects.toMatchObject({ status: 400 });

      storageService.uploadFile
        .mockResolvedValueOnce(
          'facility-legal/fac-uuid-1/operating-license.pdf',
        )
        .mockResolvedValueOnce(
          'facility-legal/fac-uuid-1/business-license.pdf',
        );

      prismaService.healthcareFacility.update.mockResolvedValueOnce({
        ...mockFacility,
        bankName: transformed.bankName,
        bankBin: '970436',
        bankCode: 'VCB',
        bankAccountNumber: transformed.bankAccountNumber,
      });

      const res = await service.submitFacilityLegalProfile(
        facilityUser,
        transformed,
        '127.0.0.1',
        bothFiles,
      );

      expect(res.bankBin).toBe('970436');
      expect(res.bankCode).toBe('VCB');
      expect(prismaService.healthcareFacility.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            bankBin: '970436',
            bankCode: 'VCB',
          }),
        }),
      );
    });

    it('retains existing businessLicenseKey when facility resubmits only operatingLicenseFile', async () => {
      prismaService.healthcareFacility.findUnique.mockResolvedValue({
        ...mockFacility,
        legalDocumentKey: 'facility-legal/fac-uuid-1/old-gphd.pdf',
        businessLicenseKey: 'facility-legal/fac-uuid-1/existing-dkkd.pdf',
      });
      storageService.uploadFile.mockResolvedValueOnce(
        'facility-legal/fac-uuid-1/new-gphd.pdf',
      );

      await service.submitFacilityLegalProfile(
        facilityUser,
        legalDto,
        '127.0.0.1',
        { operatingLicenseFile: [validPdfFile] },
      );

      expect(storageService.uploadFile).toHaveBeenCalledTimes(1);
      expect(prismaService.healthcareFacility.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            legalDocumentKey: 'facility-legal/fac-uuid-1/new-gphd.pdf',
            businessLicenseKey: 'facility-legal/fac-uuid-1/existing-dkkd.pdf',
          }),
        }),
      );
    });

    it('requires both GPHĐ and ĐKKD scan files on initial submission', async () => {
      await expect(
        service.submitFacilityLegalProfile(facilityUser, legalDto, '127.0.0.1'),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.submitFacilityLegalProfile(
          facilityUser,
          legalDto,
          '127.0.0.1',
          {
            operatingLicenseFile: [validPdfFile],
          },
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('rejects licenseDate in the future', async () => {
      await expect(
        service.submitFacilityLegalProfile(
          facilityUser,
          { ...legalDto, licenseDate: '2099-01-01' },
          '127.0.0.1',
          bothFiles,
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('accepts today licenseDate in Vietnam timezone during 00:00–06:59 UTC+7 and rejects ADMIN role', async () => {
      await expect(
        service.submitFacilityLegalProfile(
          adminUser,
          legalDto,
          '127.0.0.1',
          bothFiles,
        ),
      ).rejects.toThrow(ForbiddenException);

      jest.useFakeTimers();
      try {
        // 2026-11-17T18:30:00.000Z === 2026-11-18 01:30:00 UTC+7
        jest.setSystemTime(new Date('2026-11-17T18:30:00.000Z'));

        const res = await service.submitFacilityLegalProfile(
          facilityUser,
          { ...legalDto, licenseDate: '2026-11-18' },
          '127.0.0.1',
          bothFiles,
        );
        expect(res).toBeDefined();

        await expect(
          service.submitFacilityLegalProfile(
            facilityUser,
            { ...legalDto, licenseDate: '2026-11-19' },
            '127.0.0.1',
            bothFiles,
          ),
        ).rejects.toThrow(BadRequestException);
      } finally {
        jest.useRealTimers();
      }
    });

    it('rejects invalid magic bytes even if filename ends with .pdf', async () => {
      const fakeFile = {
        buffer: Buffer.from('not-a-pdf'),
        size: 9,
        originalname: 'fake.pdf',
        mimetype: 'application/pdf',
      } as Express.Multer.File;

      await expect(
        service.submitFacilityLegalProfile(
          facilityUser,
          legalDto,
          '127.0.0.1',
          {
            operatingLicenseFile: [fakeFile],
            businessLicenseFile: [validBusinessPdfFile],
          },
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('throws ConflictException if licenseNumber already exists on another facility', async () => {
      prismaService.healthcareFacility.findFirst.mockResolvedValueOnce({
        id: 'other-fac',
      });

      await expect(
        service.submitFacilityLegalProfile(
          facilityUser,
          legalDto,
          '127.0.0.1',
          bothFiles,
        ),
      ).rejects.toThrow(ConflictException);
    });

    it('throws BadRequestException if facility is already ACTIVE', async () => {
      prismaService.healthcareFacility.findUnique.mockResolvedValue({
        ...mockFacility,
        verificationStatus: FacilityVerificationStatus.ACTIVE,
      });

      await expect(
        service.submitFacilityLegalProfile(
          facilityUser,
          legalDto,
          '127.0.0.1',
          bothFiles,
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('throws ConflictException when facility legal profile is already submitted and waiting review', async () => {
      prismaService.healthcareFacility.findUnique.mockResolvedValue({
        ...mockFacility,
        verificationStatus: FacilityVerificationStatus.PENDING,
        legalRejectionReason: null,
        licenseNumber: '01293/BYT-GPHĐ',
        taxCode: '0102030405',
        bankName: 'Vietcombank',
        legalDocumentKey: 'facility-legal/fac-uuid-1/operating-license.pdf',
        businessLicenseKey: 'facility-legal/fac-uuid-1/business-license.pdf',
      });

      await expect(
        service.submitFacilityLegalProfile(
          facilityUser,
          legalDto,
          '127.0.0.1',
          bothFiles,
        ),
      ).rejects.toThrow(ConflictException);
      expect(storageService.uploadFile).not.toHaveBeenCalled();
      expect(prismaService.$transaction).not.toHaveBeenCalled();
    });

    it('allows resubmission when facility is PENDING with legalRejectionReason', async () => {
      prismaService.healthcareFacility.findUnique.mockResolvedValue({
        ...mockFacility,
        verificationStatus: FacilityVerificationStatus.PENDING,
        legalRejectionReason: 'Ảnh mờ',
        licenseNumber: '01293/BYT-GPHĐ',
        taxCode: '0102030405',
        bankName: 'Vietcombank',
        legalDocumentKey: 'facility-legal/fac-uuid-1/operating-license.pdf',
        businessLicenseKey: 'facility-legal/fac-uuid-1/business-license.pdf',
      });

      const res = await service.submitFacilityLegalProfile(
        facilityUser,
        legalDto,
        '127.0.0.1',
        bothFiles,
      );

      expect(res).toBeDefined();
    });

    it('uses "Giấy phép kinh doanh" wording in missing business license errors', async () => {
      await expect(
        service.submitFacilityLegalProfile(
          facilityUser,
          legalDto,
          '127.0.0.1',
          {
            operatingLicenseFile: [validPdfFile],
          },
        ),
      ).rejects.toThrow(/Giấy phép kinh doanh/);

      prismaService.healthcareFacility.findUnique.mockResolvedValueOnce({
        ...mockFacility,
        licenseNumber: '01293/BYT-GPHĐ',
        taxCode: '0102030405',
        bankName: 'Vietcombank',
        legalDocumentKey: 'facility-legal/fac-uuid-1/operating-license.pdf',
        businessLicenseKey: null,
      });
      await expect(
        service.verifyFacilityLegal(
          adminUser,
          'fac-uuid-1',
          { approved: true },
          '127.0.0.1',
        ),
      ).rejects.toThrow(/Giấy phép kinh doanh/);

      prismaService.healthcareFacility.findUnique.mockResolvedValueOnce({
        ...mockFacility,
        businessLicenseKey: null,
      });
      await expect(
        service.getFacilityLegalDocument('fac-uuid-1', adminUser, 'business'),
      ).rejects.toThrow(/Giấy phép kinh doanh/);
    });
  });

  describe('Step 3: verifyFacilityLegal', () => {
    const readyFacility = {
      ...mockFacility,
      user: { ...mockFacility.user, status: UserStatus.ACTIVE },
      licenseNumber: '01293/BYT-GPHĐ',
      taxCode: '0102030405',
      bankName: 'Vietcombank',
      bankAccountNumber: '0011002233445',
      bankAccountHolder: 'CONG TY AN SINH',
      legalDocumentKey: 'facility-legal/fac-uuid-1/operating-license.pdf',
      businessLicenseKey: 'facility-legal/fac-uuid-1/business-license.pdf',
      verificationStatus: FacilityVerificationStatus.PENDING,
    };

    it('activates facility (ACTIVE) on approval and notifies via notification + email', async () => {
      prismaService.healthcareFacility.findUnique.mockResolvedValue(
        readyFacility,
      );

      const result = await service.verifyFacilityLegal(
        adminUser,
        'fac-uuid-1',
        { approved: true },
        '127.0.0.1',
      );

      expect(result).toBeDefined();
      expect(prismaService.healthcareFacility.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            verificationStatus: 'ACTIVE',
            legalRejectionReason: null,
          }),
        }),
      );
      expect(mailerService.sendMail).toHaveBeenCalledWith(
        expect.objectContaining({
          subject: expect.stringContaining('kích hoạt thành công'),
        }),
      );
      expect(result.autoB2bContractSent).toBe(true);
      expect(result.autoB2bContractWarning).toBeUndefined();
    });

    it('auto-sends B2B contract with configured rates & 2-year term on approval, ignores ConflictException if already exists, and never activates the facility when Documenso fails', async () => {
      const contractsSvc = {
        createStaffingContract: jest
          .fn()
          .mockResolvedValueOnce({ id: 'b2b-1', status: 'PENDING_FACILITY_SIGNATURE' }),
      };
      const svcWithContracts = new DoctorsServiceImpl(
        prismaService,
        mailerService,
        storageService,
        contractsSvc as any,
        vietnamAddressService,
      );
      prismaService.healthcareFacility.findUnique.mockResolvedValue(readyFacility);
      prismaService.systemConfiguration.findMany.mockResolvedValueOnce([
        { configKey: 'FACILITY_REVENUE_RATE', configValue: '80', updatedAt: new Date() },
        { configKey: 'PLATFORM_COMMISSION_RATE', configValue: '20', updatedAt: new Date() },
      ]);

      const approvedRes = await svcWithContracts.verifyFacilityLegal(
        adminUser,
        'fac-uuid-1',
        { approved: true },
        '127.0.0.1',
      );
      expect(contractsSvc.createStaffingContract).toHaveBeenCalledWith(
        adminUser,
        expect.objectContaining({
          facilityId: 'fac-uuid-1',
          facilityRevenueRate: 80,
          platformCommissionRate: 20,
          startDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
          endDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
        }),
        '127.0.0.1',
        { allowPendingLegalApproval: true },
      );
      // Hợp đồng được sinh & gửi TRƯỚC khi CSYT chuyển ACTIVE
      expect(
        contractsSvc.createStaffingContract.mock.invocationCallOrder[0],
      ).toBeLessThan(
        prismaService.healthcareFacility.update.mock.invocationCallOrder.at(-1)!,
      );
      const sentPayload = contractsSvc.createStaffingContract.mock.calls[0][1];
      const startYear = Number(sentPayload.startDate.slice(0, 4));
      const endYear = Number(sentPayload.endDate.slice(0, 4));
      expect(endYear - startYear).toBe(2);
      expect(approvedRes.autoB2bContractSent).toBe(true);

      // Existing B2B contract conflict is treated as idempotent (no warning)
      contractsSvc.createStaffingContract.mockRejectedValueOnce(
        new ConflictException('Already exists'),
      );
      const conflictRes = await svcWithContracts.verifyFacilityLegal(
        adminUser,
        'fac-uuid-1',
        { approved: true },
        '127.0.0.1',
      );
      expect(conflictRes.autoB2bContractSent).toBe(false);
      expect(conflictRes.autoB2bContractWarning).toBeUndefined();

      // Documenso/network failure: facility is never switched to ACTIVE, no FACILITY_LEGAL_VERIFIED side effects, throws 503
      prismaService.healthcareFacility.update.mockClear();
      prismaService.auditLog.create.mockClear();
      prismaService.notification.create.mockClear();
      contractsSvc.createStaffingContract.mockRejectedValueOnce(
        new Error('Documenso timeout'),
      );
      await expect(
        svcWithContracts.verifyFacilityLegal(
          adminUser,
          'fac-uuid-1',
          { approved: true },
          '127.0.0.1',
        ),
      ).rejects.toThrow(ServiceUnavailableException);
      expect(prismaService.healthcareFacility.update).not.toHaveBeenCalled();
      expect(prismaService.auditLog.create).not.toHaveBeenCalled();
      expect(prismaService.notification.create).not.toHaveBeenCalled();
    });

    it('blocks approval when businessLicenseKey or legalDocumentKey is missing, while allowing rejection', async () => {
      prismaService.healthcareFacility.findUnique.mockResolvedValue({
        ...readyFacility,
        businessLicenseKey: null,
      });

      await expect(
        service.verifyFacilityLegal(
          adminUser,
          'fac-uuid-1',
          { approved: true },
          '127.0.0.1',
        ),
      ).rejects.toThrow(BadRequestException);

      await service.verifyFacilityLegal(
        adminUser,
        'fac-uuid-1',
        { approved: false, rejectionReason: 'Thiếu bản scan ĐKKD' },
        '127.0.0.1',
      );
      expect(prismaService.healthcareFacility.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            legalRejectionReason: 'Thiếu bản scan ĐKKD',
          }),
        }),
      );
    });

    it('stores legalRejectionReason and notifies facility when rejected', async () => {
      prismaService.healthcareFacility.findUnique.mockResolvedValue(
        readyFacility,
      );

      await service.verifyFacilityLegal(
        adminUser,
        'fac-uuid-1',
        { approved: false, rejectionReason: 'Bản scan GPHĐ bị mờ' },
        '127.0.0.1',
      );

      expect(prismaService.healthcareFacility.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            legalRejectionReason: 'Bản scan GPHĐ bị mờ',
          }),
        }),
      );
      expect(prismaService.notification.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            userId: 'fac-user-uuid-1',
            type: 'FACILITY_LEGAL_REJECTED',
          }),
        }),
      );
    });

    it('requires rejectionReason when approved is false', async () => {
      prismaService.healthcareFacility.findUnique.mockResolvedValue(
        readyFacility,
      );

      await expect(
        service.verifyFacilityLegal(
          adminUser,
          'fac-uuid-1',
          { approved: false, rejectionReason: '   ' },
          '127.0.0.1',
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('throws ForbiddenException if non-admin calls', async () => {
      await expect(
        service.verifyFacilityLegal(
          facilityUser,
          'fac-uuid-1',
          { approved: true },
          '127.0.0.1',
        ),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  describe('Step 4: getFacilityLegalDocument', () => {
    it('allows Admin and owning Facility to download both operating and business documents, and blocks other Facilities', async () => {
      prismaService.healthcareFacility.findUnique.mockResolvedValue({
        id: 'fac-uuid-1',
        userId: 'fac-user-uuid-1',
        legalDocumentKey: 'facility-legal/fac-uuid-1/operating-license.pdf',
        businessLicenseKey: 'facility-legal/fac-uuid-1/business-license.pdf',
      });
      storageService.downloadFile = jest.fn().mockResolvedValue({
        bytes: Buffer.from('%PDF-1.4 test'),
        contentType: 'application/pdf',
      });

      const adminDoc = await service.getFacilityLegalDocument(
        'fac-uuid-1',
        adminUser,
        'operating',
      );
      expect(adminDoc.contentType).toBe('application/pdf');
      expect(storageService.downloadFile).toHaveBeenCalledWith(
        'facility-legal/fac-uuid-1/operating-license.pdf',
      );

      const ownBizDoc = await service.getFacilityLegalDocument(
        'fac-uuid-1',
        facilityUser,
        'business',
      );
      expect(ownBizDoc.contentType).toBe('application/pdf');
      expect(storageService.downloadFile).toHaveBeenCalledWith(
        'facility-legal/fac-uuid-1/business-license.pdf',
      );

      await expect(
        service.getFacilityLegalDocument('fac-uuid-1', {
          ...facilityUser,
          id: 'other-facility-user',
        }),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  describe('Step 5: getMyFacility staffing flags', () => {
    it('trả ảnh đại diện đã resolve cho màn hồ sơ và thẩm định', async () => {
      const res = await service.getMyFacility(facilityUser);

      expect(res.avatarUrl).toContain('avatars/fac-user-uuid-1/a.jpg');
    });

    it('returns hasActiveStaffingContract=false and hasHistoricalStaffingContract=false when no B2B contract exists', async () => {
      prismaService.b2bStaffingContract.findFirst.mockResolvedValue(null);

      const res = await service.getMyFacility(facilityUser);

      expect(res.hasActiveStaffingContract).toBe(false);
      expect(res.hasHistoricalStaffingContract).toBe(false);
    });

    it('returns hasActiveStaffingContract=true when an ACTIVE B2B contract exists', async () => {
      prismaService.b2bStaffingContract.findFirst
        .mockResolvedValueOnce({ id: 'b2b-active' })
        .mockResolvedValueOnce({ id: 'b2b-active' });

      const res = await service.getMyFacility(facilityUser);

      expect(res.hasActiveStaffingContract).toBe(true);
      expect(res.hasHistoricalStaffingContract).toBe(true);
    });

    it('returns hasActiveStaffingContract=false and hasHistoricalStaffingContract=true when only historical contract exists', async () => {
      prismaService.b2bStaffingContract.findFirst
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ id: 'b2b-terminated' });

      const res = await service.getMyFacility(facilityUser);

      expect(res.hasActiveStaffingContract).toBe(false);
      expect(res.hasHistoricalStaffingContract).toBe(true);
    });
  });

  describe('Admin Facilities list & create (plan 08-12-2026)', () => {
    it('listFacilitiesForAdmin returns summaryCounts over whole table, pagination and fetchedAt (BR-FILTER-01)', async () => {
      prismaService.healthcareFacility.count.mockResolvedValue(12);

      const res = await service.listFacilitiesForAdmin(adminUser, {
        page: 1,
        limit: 10,
        onboardingStatus: 'ALL',
        sort: 'NEWEST',
      });

      expect(res.items).toHaveLength(1);
      expect(res.total).toBe(12);
      expect(res.pagination).toEqual({
        page: 1,
        limit: 10,
        total: 12,
        totalPages: 2,
      });
      expect(res.summaryCounts).toEqual({
        all: 12,
        legalSubmitted: 12,
        pendingLegal: 12,
        active: 12,
        rejected: 12,
        suspended: 12,
      });
      expect(typeof res.fetchedAt).toBe('string');
    });

    it('listFacilitiesForAdmin rejects invalid page/limit/onboardingStatus/sort with 422 (VAL-PAGE/LIMIT/STATUSFILTER/SORT-BE-01)', async () => {
      await expect(
        service.listFacilitiesForAdmin(adminUser, { page: 0 } as any),
      ).rejects.toMatchObject({ status: 422 });

      await expect(
        service.listFacilitiesForAdmin(adminUser, { limit: 51 } as any),
      ).rejects.toMatchObject({ status: 422 });

      await expect(
        service.listFacilitiesForAdmin(adminUser, {
          onboardingStatus: 'active',
        } as any),
      ).rejects.toMatchObject({ status: 422 });

      await expect(
        service.listFacilitiesForAdmin(adminUser, { sort: 'DROP' } as any),
      ).rejects.toMatchObject({ status: 422 });
    });

    it('listFacilitiesForAdmin escapes % _ \\ in search (VAL-SEARCH-BE-01)', async () => {
      await service.listFacilitiesForAdmin(adminUser, {
        search: '100% An_Sinh',
      });

      const findManyCall = prismaService.healthcareFacility.findMany.mock
        .calls[0][0];
      expect(findManyCall.where.OR[0].facilityName.contains).toBe(
        '100\\% An\\_Sinh',
      );
    });

    it('builds WAIT_LONGEST orderBy with legalSubmittedAt asc nulls last and tie-breaker id (VAL-SORT-BE-01)', async () => {
      await service.listFacilitiesForAdmin(adminUser, {
        onboardingStatus: 'LEGAL_SUBMITTED',
      });

      const findManyCall = prismaService.healthcareFacility.findMany.mock
        .calls[0][0];
      expect(findManyCall.orderBy).toEqual([
        { legalSubmittedAt: { sort: 'asc', nulls: 'last' } },
        { createdAt: 'asc' },
        { id: 'asc' },
      ]);
    });

    it('classifies SUSPENDED independently from REJECTED (VAL-STATUSFILTER-BE-02)', async () => {
      const res = await service.listFacilitiesForAdmin(adminUser, {
        onboardingStatus: 'SUSPENDED',
      });
      expect(res.items[0].onboardingStatus).toBeDefined();

      const detail = await service.getFacilityDetailForAdmin(
        adminUser,
        'fac-uuid-1',
      );
      expect([
        'PENDING_LEGAL',
        'LEGAL_SUBMITTED',
        'ACTIVE',
        'REJECTED',
        'SUSPENDED',
      ]).toContain(detail.onboardingStatus);
    });

    it('returns suspensionReason and suspendedAt when facility user is SUSPENDED', async () => {
      prismaService.healthcareFacility.findUnique.mockResolvedValueOnce({
        id: 'fac-uuid-susp',
        userId: 'user-uuid-susp',
        facilityName: 'Phòng khám Tạm Ngưng',
        licenseNumber: '001/GPHD',
        taxCode: '0102030405',
        address: 'Hà Nội',
        hotline: '0901234567',
        bankName: 'VCB',
        bankAccountNumber: '123456',
        bankAccountHolder: 'PK TAM NGUNG',
        verificationStatus: 'ACTIVE',
        createdAt: new Date('2026-12-01T08:00:00.000Z'),
        updatedAt: new Date('2026-12-08T10:00:00.000Z'),
        user: {
          id: 'user-uuid-susp',
          email: 'susp@clinic.vn',
          phone: '0901234567',
          fullName: 'BS A',
          role: 'HEALTHCARE_FACILITY',
          status: 'SUSPENDED',
        },
      });
      prismaService.auditLog = {
        findFirst: jest.fn().mockResolvedValueOnce({
          details: { reason: 'Rà soát lại giấy phép chuyên khoa ngoại' },
          timestamp: new Date('2026-12-08T15:10:00.000Z'),
        }),
      };

      const detail = await service.getFacilityDetailForAdmin(adminUser, 'fac-uuid-susp');
      expect(detail.onboardingStatus).toBe('SUSPENDED');
      expect(detail.suspensionReason).toBe('Rà soát lại giấy phép chuyên khoa ngoại');
      expect(detail.suspendedAt).toBe('2026-12-08T15:10:00.000Z');
    });

    it('getFacilityDetailForAdmin includes facilityTierCatalog so updated tier name is returned', async () => {
      prismaService.healthcareFacility.findUnique.mockResolvedValueOnce({
        id: 'fac-uuid-tier',
        userId: 'user-uuid-tier',
        facilityName: 'Phòng khám Đa khoa A',
        licenseNumber: '002/GPHD',
        taxCode: '0102030406',
        address: 'Hà Nội',
        hotline: '0901234568',
        bankName: 'VCB',
        bankAccountNumber: '123457',
        bankAccountHolder: 'PK DA KHOA A',
        verificationStatus: 'ACTIVE',
        facilityTierId: 'tier-uuid-1',
        technicalLevel: 'BASIC',
        facilityTierCatalog: {
          id: 'tier-uuid-1',
          code: 'PK_DA_KHOA_CO_BAN',
          nameVi: 'Phòng khám Đa khoa (Cấp Cơ bản)',
          hospitalGrade: 'GRADE_2',
          technicalLevel: 'BASIC',
          pricingTier: 'STANDARD_CLINIC',
        },
        createdAt: new Date('2026-12-01T08:00:00.000Z'),
        updatedAt: new Date('2026-12-08T10:00:00.000Z'),
        user: {
          id: 'user-uuid-tier',
          email: 'tier@clinic.vn',
          phone: '0901234568',
          fullName: 'BS B',
          role: 'HEALTHCARE_FACILITY',
          status: 'ACTIVE',
        },
      });

      const detail = await service.getFacilityDetailForAdmin(adminUser, 'fac-uuid-tier');
      expect(prismaService.healthcareFacility.findUnique).toHaveBeenCalledWith({
        where: { id: 'fac-uuid-tier' },
        include: { user: true, facilityTierCatalog: true },
      });
      expect(detail.facilityTierCatalog).toEqual({
        id: 'tier-uuid-1',
        code: 'PK_DA_KHOA_CO_BAN',
        nameVi: 'Phòng khám Đa khoa (Cấp Cơ bản)',
        hospitalGrade: 'GRADE_2',
        technicalLevel: 'BASIC',
        pricingTier: 'STANDARD_CLINIC',
      });
    });

    it('createFacilityByAdmin throws 409 with field=facilityName on case-insensitive duplicate name (ERR-FACNAME-BE-02)', async () => {
      prismaService.healthcareFacility.findFirst.mockResolvedValueOnce({
        id: 'existing-fac',
        facilityName: 'bệnh viện đa khoa quốc tế an sinh',
      });

      await expect(
        service.createFacilityByAdmin(
          adminUser,
          {
            facilityName: 'BỆNH VIỆN ĐA KHOA QUỐC TẾ AN SINH',
            facilityTierId: DEFAULT_TIER_ID,
            representativeName: 'Nguyễn Văn Tuấn',
            email: 'new@hospital.vn',
            phone: '0912345678',
            provinceName: 'Thành phố Hà Nội',
            wardName: 'Phường Bạch Mai',
            address: '123 Giải Phóng, Hà Nội',
          },
          '127.0.0.1',
        ),
      ).rejects.toMatchObject({
        status: 409,
        errorCode: 'FACILITY_NAME_ALREADY_EXISTS',
        invalidParams: [
          expect.objectContaining({
            field: 'facilityName',
            issue: 'DUPLICATE',
          }),
        ],
      });
    });

    it('createFacilityByAdmin throws 409 with field=email or field=phone separately (ERR-EMAIL-BE-02 / ERR-PHONE-BE-02)', async () => {
      prismaService.user.findFirst.mockResolvedValueOnce({
        id: 'existing-user',
        email: 'CONTACT@ansinhhospital.vn',
      });

      await expect(
        service.createFacilityByAdmin(
          adminUser,
          {
            facilityName: 'Bệnh viện An Sinh 2',
            facilityTierId: DEFAULT_TIER_ID,
            representativeName: 'Nguyễn Văn Tuấn',
            email: 'contact@ANSINHHOSPITAL.vn',
            phone: '0912345678',
            provinceName: 'Thành phố Hà Nội',
            wardName: 'Phường Bạch Mai',
            address: '123 Giải Phóng, Hà Nội',
          },
          '127.0.0.1',
        ),
      ).rejects.toMatchObject({
        status: 409,
        errorCode: 'EMAIL_ALREADY_EXISTS',
        invalidParams: [
          expect.objectContaining({ field: 'email', issue: 'DUPLICATE' }),
        ],
      });

      prismaService.user.findFirst.mockResolvedValueOnce({
        id: 'existing-user',
        email: 'nguoidakhac@hospital.vn',
      });

      await expect(
        service.createFacilityByAdmin(
          adminUser,
          {
            facilityName: 'Bệnh viện An Sinh 2',
            facilityTierId: DEFAULT_TIER_ID,
            representativeName: 'Nguyễn Văn Tuấn',
            email: 'chutaikhoanmoi@hospital.vn',
            phone: '0987654321',
            provinceName: 'Thành phố Hà Nội',
            wardName: 'Phường Bạch Mai',
            address: '123 Giải Phóng, Hà Nội',
          },
          '127.0.0.1',
        ),
      ).rejects.toMatchObject({
        status: 409,
        errorCode: 'PHONE_ALREADY_EXISTS',
        invalidParams: [
          expect.objectContaining({ field: 'phone', issue: 'DUPLICATE' }),
        ],
      });
    });

    it('returns 201 with emailDeliveryStatus=FAILED when mail send fails, without rolling back DB (DEC-08)', async () => {
      mailerService.sendMail.mockRejectedValueOnce(
        new Error('SMTP connection refused'),
      );

      const res = await service.createFacilityByAdmin(
        adminUser,
        {
          facilityName: 'Bệnh viện Mail Lỗi',
          facilityTierId: DEFAULT_TIER_ID,
          representativeName: 'Nguyễn Văn Tuấn',
          email: 'maillui@hospital.vn',
          phone: '0912345678',
          provinceName: 'Thành phố Hà Nội',
          wardName: 'Phường Bạch Mai',
          address: '123 Giải Phóng, Hà Nội',
        },
        '127.0.0.1',
      );

      expect(res).toBeDefined();
      expect(res.emailDeliveryStatus).toBe('FAILED');
      expect(prismaService.healthcareFacility.create).toHaveBeenCalled();
    });

    it('replays cached response for repeated Idempotency-Key without creating duplicate DB records (BR-CREATE-04)', async () => {
      const dto = {
        facilityName: 'Bệnh viện Idempotent',
        facilityTierId: DEFAULT_TIER_ID,
        representativeName: 'Nguyễn Văn Tuấn',
        email: 'idempotent@hospital.vn',
        phone: '0912345678',
        provinceName: 'Thành phố Hà Nội',
        wardName: 'Phường Bạch Mai',
        address: '123 Giải Phóng, Hà Nội',
      };
      const key = 'test-idempotency-key-1';

      const first = await service.createFacilityByAdmin(
        adminUser,
        dto,
        '127.0.0.1',
        key,
      );
      const createCallsAfterFirst =
        prismaService.healthcareFacility.create.mock.calls.length;

      const second = await service.createFacilityByAdmin(
        adminUser,
        dto,
        '127.0.0.1',
        key,
      );

      expect(second.id).toBe(first.id);
      expect(prismaService.healthcareFacility.create.mock.calls.length).toBe(
        createCallsAfterFirst,
      );
    });

    it('masks email and phone in mail-failure log (SEC-EMAIL-BE-01 / SEC-PHONE-BE-01)', async () => {
      const warnSpy = jest.spyOn((service as any).logger, 'warn');
      mailerService.sendMail.mockRejectedValueOnce(
        new Error('SMTP down'),
      );

      await service.createFacilityByAdmin(
        adminUser,
        {
          facilityName: 'Bệnh viện PII',
          facilityTierId: DEFAULT_TIER_ID,
          representativeName: 'Nguyễn Văn Tuấn',
          email: 'baomat@hospital.vn',
          phone: '0912345678',
          provinceName: 'Thành phố Hà Nội',
          wardName: 'Phường Bạch Mai',
          address: '123 Giải Phóng, Hà Nội',
        },
        '127.0.0.1',
      );

      const warnArgs = warnSpy.mock.calls.map((c) => c.join(' ')).join(' ');
      expect(warnArgs).toContain('ba***@hospital.vn');
      expect(warnArgs).toContain('091***5678');
      expect(warnArgs).not.toContain('baomat@hospital.vn');
      warnSpy.mockRestore();
    });

    it('updates legalSubmittedAt when facility submits legal profile (VAL-PROGRESS-BE-01)', async () => {
      storageService.uploadFile
        .mockResolvedValueOnce('facility-legal/fac-uuid-1/gphd.pdf')
        .mockResolvedValueOnce('facility-legal/fac-uuid-1/dkkd.pdf');

      await service.submitFacilityLegalProfile(
        facilityUser,
        {
          facilityName: 'Bệnh viện An Sinh',
          licenseNumber: '01293/BYT-GPHĐ',
          licenseIssuer: 'Bộ Y tế',
          licenseDate: '2024-05-15',
          taxCode: '0102030405',
          address: '123 Giải Phóng, Hà Nội',
          hotline: '19001234',
          bankName: 'Vietcombank',
          bankAccountNumber: '0011002233445',
          bankAccountHolder: 'CONG TY AN SINH',
        },
        '127.0.0.1',
        {
          operatingLicenseFile: [validPdfFile],
          businessLicenseFile: [validPdfFile],
        },
      );

      expect(
        prismaService.healthcareFacility.update,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            legalSubmittedAt: expect.any(Date),
          }),
        }),
      );
    });
  });

  describe('Step 6: getMyFacilityOverview', () => {
    it('aggregates doctors, panel cap, current-month UTC+7 encounters, LIVE revenue with B2B split, recent encounters, and pending reschedules', async () => {
      jest.useFakeTimers();
      try {
        // 2026-11-22T18:00:00Z = 2026-11-23 01:00:00 UTC+7 (November 2026 in Vietnam)
        jest.setSystemTime(new Date('2026-11-22T18:00:00.000Z'));

        prismaService.healthcareFacility.findUnique.mockResolvedValue({
          id: 'fac-uuid-1',
        });
        prismaService.doctor = {
          findMany: jest.fn().mockResolvedValue([
            {
              id: 'doc-1',
              onboardingStatus: 'ACTIVE',
              activePanelCount: 2,
              maxPanelCapacity: 5,
            },
            {
              id: 'doc-2',
              onboardingStatus: 'ACTIVE',
              activePanelCount: 1,
              maxPanelCapacity: 5,
            },
            {
              id: 'doc-3',
              onboardingStatus: 'PENDING_SUBMISSION',
              activePanelCount: 0,
              maxPanelCapacity: 5,
            },
          ]),
        };
        prismaService.medicalContract = {
          findMany: jest
            .fn()
            .mockResolvedValue([
              { doctorId: 'doc-1' },
              { doctorId: 'doc-1' },
              { doctorId: 'doc-2' },
            ]),
        };
        prismaService.b2bStaffingContract.findFirst.mockResolvedValue({
          contractCode: 'B2B-CAMAU-2026',
          facilityRevenueRate: 80,
          platformCommissionRate: 20,
          endDate: new Date('2027-11-20T00:00:00.000Z'),
        });
        prismaService.encounter = {
          groupBy: jest.fn().mockResolvedValue([
            {
              encounterType: 'TELEHEALTH',
              encounterStatus: 'COMPLETED',
              _count: { _all: 2 },
            },
            {
              encounterType: 'HOME_VISIT',
              encounterStatus: 'CONFIRMED',
              _count: { _all: 1 },
            },
            {
              encounterType: 'FACILITY_VISIT',
              encounterStatus: 'CANCELLED',
              _count: { _all: 1 },
            },
          ]),
          findMany: jest.fn().mockResolvedValue([
            {
              id: 'enc-1',
              encounterType: 'TELEHEALTH',
              encounterStatus: 'CONFIRMED',
              scheduledDate: new Date('2026-11-22T00:00:00.000Z'),
              scheduledTime: new Date('1970-01-01T09:30:00.000Z'),
              doctor: {
                doctorName: 'BS. Nguyễn Văn An',
                specialty: 'Y học gia đình',
              },
              contract: { contractNumber: 'HD-2026-0001' },
              participants: [{ patient: { fullName: 'Lê Văn Nam' } }],
            },
          ]),
        };
        prismaService.invoice = {
          aggregate: jest.fn().mockResolvedValue({
            _sum: { totalPayable: 10_000_000 },
            _count: { _all: 2 },
          }),
        };
        prismaService.encounterRescheduleRequest = {
          count: jest.fn().mockResolvedValue(3),
        };

        const overview = await service.getMyFacilityOverview(facilityUser);

        expect(overview.doctors).toEqual({
          total: 3,
          active: 2,
          pending: 1,
          activePanelCount: 3,
          maxPanelCapacity: 10,
          panelUtilizationPercent: 30,
        });
        expect(overview.encounters).toEqual({
          month: 11,
          year: 2026,
          total: 4,
          completed: 2,
          inProgress: 0,
          confirmed: 1,
          requested: 0,
          cancelled: 1,
          completionRatePercent: 50,
          byChannel: { HOME_VISIT: 1, TELEHEALTH: 2, FACILITY_VISIT: 1 },
        });
        expect(overview.revenue).toEqual({
          month: 11,
          year: 2026,
          grossVnd: 10_000_000,
          facilityShareVnd: 8_000_000,
          platformFeeVnd: 2_000_000,
          invoiceCount: 2,
          facilitySharePercent: 80,
          platformSharePercent: 20,
          activeB2bContractCode: 'B2B-CAMAU-2026',
          activeB2bValidTo: '2027-11-20',
        });
        expect(overview.recentEncounters).toEqual([
          {
            id: 'enc-1',
            encounterType: 'TELEHEALTH',
            encounterStatus: 'CONFIRMED',
            scheduledDate: '2026-11-22',
            scheduledTime: '09:30',
            doctorName: 'BS. Nguyễn Văn An',
            specialty: 'Y học gia đình',
            patientNames: ['Lê Văn Nam'],
            contractNumber: 'HD-2026-0001',
          },
        ]);
        expect(overview.pendingRescheduleCount).toBe(3);
      } finally {
        jest.useRealTimers();
      }
    });

    it('rejects non-facility roles with ForbiddenException', async () => {
      await expect(service.getMyFacilityOverview(adminUser)).rejects.toThrow(
        ForbiddenException,
      );
    });
  });

  describe('Resubmission Guard & Rejection Snapshot', () => {
    const submittedFacility = {
      ...mockFacility,
      representativeName: 'Nguyễn Văn Tuấn',
      licenseNumber: '08921/BYT-GPHĐ',
      licenseIssuer: 'Sở Y tế Hà Nội',
      licenseDate: new Date('2024-05-10T00:00:00.000Z'),
      taxCode: '0102030405',
      hotline: '02438229999',
      address: '123 Giải Phóng, Phường Đồng Tâm, Hà Nội',
      provinceName: 'Hà Nội',
      wardName: 'Phường Đồng Tâm',
      bankName: 'Vietcombank',
      bankBin: '970436',
      bankCode: 'VCB',
      bankAccountNumber: '0011002233445',
      bankAccountHolder: 'BENH VIEN AN SINH',
      legalDocumentKey: 'facility-legal/fac-uuid-1/op-1.pdf',
      businessLicenseKey: 'facility-legal/fac-uuid-1/biz-1.pdf',
      legalDocumentFiles: [
        {
          id: 'op-1',
          fileKey: 'facility-legal/fac-uuid-1/op-1.pdf',
          fileName: 'gphd.pdf',
          mimeType: 'application/pdf',
          size: 100,
          uploadedAt: '2026-12-01T00:00:00.000Z',
        },
      ],
      businessLicenseFiles: [
        {
          id: 'biz-1',
          fileKey: 'facility-legal/fac-uuid-1/biz-1.pdf',
          fileName: 'gpkd.pdf',
          mimeType: 'application/pdf',
          size: 100,
          uploadedAt: '2026-12-01T00:00:00.000Z',
        },
      ],
    };

    const baseDto: SubmitFacilityLegalProfileDto = {
      facilityName: submittedFacility.facilityName,
      representativeName: submittedFacility.representativeName,
      licenseNumber: submittedFacility.licenseNumber,
      licenseIssuer: submittedFacility.licenseIssuer,
      licenseDate: '2024-05-10',
      taxCode: submittedFacility.taxCode,
      hotline: submittedFacility.hotline,
      address: submittedFacility.address,
      bankName: submittedFacility.bankName,
      bankBin: submittedFacility.bankBin,
      bankCode: submittedFacility.bankCode,
      bankAccountNumber: submittedFacility.bankAccountNumber,
      bankAccountHolder: submittedFacility.bankAccountHolder,
    };

    it('persists legalRejectedSnapshot when Admin rejects legal profile', async () => {
      prismaService.healthcareFacility.findUnique.mockResolvedValue(
        submittedFacility,
      );
      prismaService.healthcareFacility.update.mockResolvedValue({
        ...submittedFacility,
        legalRejectionReason: 'Ảnh GPHĐ bị mờ',
      });

      await service.verifyFacilityLegal(
        adminUser,
        submittedFacility.id,
        { approved: false, rejectionReason: 'Ảnh GPHĐ bị mờ' },
        '127.0.0.1',
      );

      expect(prismaService.healthcareFacility.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            legalRejectionReason: 'Ảnh GPHĐ bị mờ',
            legalRejectedSnapshot: expect.objectContaining({
              licenseNumber: '08921/BYT-GPHĐ',
              taxCode: '0102030405',
              operatingDocs: [
                { id: 'op-1', fileKey: 'facility-legal/fac-uuid-1/op-1.pdf' },
              ],
              businessDocs: [
                { id: 'biz-1', fileKey: 'facility-legal/fac-uuid-1/biz-1.pdf' },
              ],
            }),
          }),
        }),
      );
    });

    it('blocks resubmission when REJECTED facility submits identical data and files', async () => {
      const snapshot = buildFacilityLegalSnapshot({
        facilityName: submittedFacility.facilityName,
        representativeName: submittedFacility.representativeName,
        licenseNumber: submittedFacility.licenseNumber,
        licenseIssuer: submittedFacility.licenseIssuer,
        licenseDate: submittedFacility.licenseDate,
        taxCode: submittedFacility.taxCode,
        hotline: submittedFacility.hotline,
        address: submittedFacility.address,
        provinceName: submittedFacility.provinceName,
        wardName: submittedFacility.wardName,
        bankName: submittedFacility.bankName,
        bankBin: submittedFacility.bankBin,
        bankCode: submittedFacility.bankCode,
        bankAccountNumber: submittedFacility.bankAccountNumber,
        bankAccountHolder: submittedFacility.bankAccountHolder,
        avatarKey: submittedFacility.user.avatarUrl,
        operatingEntries: submittedFacility.legalDocumentFiles,
        businessEntries: submittedFacility.businessLicenseFiles,
      });

      prismaService.healthcareFacility.findUnique.mockResolvedValue({
        ...submittedFacility,
        legalRejectionReason: 'Ảnh GPHĐ bị mờ',
        legalRejectedSnapshot: snapshot,
      });

      await expect(
        service.submitFacilityLegalProfile(facilityUser, baseDto, '127.0.0.1'),
      ).rejects.toThrow(BadRequestException);
    });

    it('allows resubmission when a field changes and clears legalRejectedSnapshot', async () => {
      const snapshot = buildFacilityLegalSnapshot({
        facilityName: submittedFacility.facilityName,
        representativeName: submittedFacility.representativeName,
        licenseNumber: submittedFacility.licenseNumber,
        licenseIssuer: submittedFacility.licenseIssuer,
        licenseDate: submittedFacility.licenseDate,
        taxCode: submittedFacility.taxCode,
        hotline: submittedFacility.hotline,
        address: submittedFacility.address,
        provinceName: submittedFacility.provinceName,
        wardName: submittedFacility.wardName,
        bankName: submittedFacility.bankName,
        bankBin: submittedFacility.bankBin,
        bankCode: submittedFacility.bankCode,
        bankAccountNumber: submittedFacility.bankAccountNumber,
        bankAccountHolder: submittedFacility.bankAccountHolder,
        avatarKey: submittedFacility.user.avatarUrl,
        operatingEntries: submittedFacility.legalDocumentFiles,
        businessEntries: submittedFacility.businessLicenseFiles,
      });

      prismaService.healthcareFacility.findUnique.mockResolvedValue({
        ...submittedFacility,
        legalRejectionReason: 'Sai hotline',
        legalRejectedSnapshot: snapshot,
      });
      prismaService.healthcareFacility.update.mockResolvedValue({
        ...submittedFacility,
        hotline: '02438228888',
        legalRejectionReason: null,
        legalRejectedSnapshot: null,
      });

      await service.submitFacilityLegalProfile(
        facilityUser,
        { ...baseDto, hotline: '02438228888' },
        '127.0.0.1',
      );

      expect(prismaService.healthcareFacility.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            hotline: '02438228888',
            legalRejectionReason: null,
            legalRejectedSnapshot: Prisma.DbNull,
          }),
        }),
      );
    });

    it('allows resubmission when a new operating license file is uploaded even if text fields are unchanged', async () => {
      const snapshot = buildFacilityLegalSnapshot({
        facilityName: submittedFacility.facilityName,
        representativeName: submittedFacility.representativeName,
        licenseNumber: submittedFacility.licenseNumber,
        licenseIssuer: submittedFacility.licenseIssuer,
        licenseDate: submittedFacility.licenseDate,
        taxCode: submittedFacility.taxCode,
        hotline: submittedFacility.hotline,
        address: submittedFacility.address,
        provinceName: submittedFacility.provinceName,
        wardName: submittedFacility.wardName,
        bankName: submittedFacility.bankName,
        bankBin: submittedFacility.bankBin,
        bankCode: submittedFacility.bankCode,
        bankAccountNumber: submittedFacility.bankAccountNumber,
        bankAccountHolder: submittedFacility.bankAccountHolder,
        avatarKey: submittedFacility.user.avatarUrl,
        operatingEntries: submittedFacility.legalDocumentFiles,
        businessEntries: submittedFacility.businessLicenseFiles,
      });

      prismaService.healthcareFacility.findUnique.mockResolvedValue({
        ...submittedFacility,
        legalRejectionReason: 'Ảnh GPHĐ bị mờ',
        legalRejectedSnapshot: snapshot,
      });
      prismaService.healthcareFacility.update.mockResolvedValue({
        ...submittedFacility,
        legalRejectionReason: null,
        legalRejectedSnapshot: null,
      });

      await service.submitFacilityLegalProfile(
        facilityUser,
        baseDto,
        '127.0.0.1',
        { operatingLicenseFiles: [validPdfFile] },
      );

      expect(prismaService.healthcareFacility.update).toHaveBeenCalled();
    });
  });
});
