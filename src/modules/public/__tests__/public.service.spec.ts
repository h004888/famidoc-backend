import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { PublicServiceImpl } from '../services/impl/public.service.impl';
import { PrismaService } from '../../../core/database/prisma.service';

describe('PublicServiceImpl', () => {
  let service: PublicServiceImpl;
  let prismaService: any;

  beforeEach(async () => {
    prismaService = {
      healthcareFacility: {
        count: jest.fn().mockResolvedValue(15),
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'facility-uuid-1',
            facilityName: 'Phòng khám Đa khoa Quốc tế FamiDoc',
            address: 'Số 10 Phố Huế, Hà Nội',
            hotline: '1900 6868',
          },
        ]),
      },
      doctor: {
        count: jest.fn().mockResolvedValue(50),
        findMany: jest.fn(),
      },
      servicePackage: {
        count: jest.fn().mockResolvedValue(8),
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'pkg-uuid-1',
            packageCode: 'PKG-BASIC',
            packageName: 'Gói Cơ Bản',
            durationMonths: 6,
            basePrice: '5000000',
            periodicVisitsQuota: 2,
            telehealthQuota: 6,
            maxMembers: 3,
            description: 'Gói cơ bản chăm sóc y tế gia đình',
          },
        ]),
        findUnique: jest.fn(),
      },
      familyUnit: {
        count: jest.fn().mockResolvedValue(150),
      },
      platformCareItem: {
        findMany: jest.fn().mockResolvedValue([]),
      },
      doctorReview: {
        findMany: jest.fn().mockResolvedValue([]),
      },
      auditLog: {
        create: jest.fn().mockResolvedValue({ id: 1n }),
      },
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PublicServiceImpl,
        {
          provide: PrismaService,
          useValue: prismaService,
        },
      ],
    }).compile();

    service = module.get<PublicServiceImpl>(PublicServiceImpl);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('getPublicPortalOverview', () => {
    it('should return platform overview with legal standards, metrics, and featured items', async () => {
      const result = await service.getPublicPortalOverview();

      expect(result).toBeDefined();
      expect(result.platformInfo.platformName).toBe('FamiDoc');
      expect(result.platformInfo.legalBasis).toContain(
        'Luật Khám bệnh, chữa bệnh',
      );
      expect(result.platformInfo.securityStandards).toContain('ISO 27799');

      expect(result.heroBanners.length).toBeGreaterThan(0);
      expect(result.corePillars.length).toBe(4);

      expect(result.metrics).toEqual({
        totalPartnerFacilities: 15,
        totalDoctors: 50,
        totalActivePackages: 8,
        totalFamiliesServed: 150,
      });

      expect(result.featuredFacilities).toHaveLength(1);
      expect(result.featuredFacilities[0].id).toBe('facility-uuid-1');

      expect(result.featuredPackages).toHaveLength(1);
      expect(result.featuredPackages[0].id).toBe('pkg-uuid-1');
      expect(result.featuredPackages[0].basePrice).toBe(5000000);
      expect(typeof result.featuredPackages[0].basePrice).toBe('number');

      expect(prismaService.healthcareFacility.count).toHaveBeenCalledWith({
        where: { verificationStatus: 'ACTIVE' },
      });
      expect(prismaService.doctor.count).toHaveBeenCalledWith({
        where: { onboardingStatus: 'ACTIVE' },
      });
      expect(prismaService.servicePackage.count).toHaveBeenCalledWith({
        where: { status: 'ACTIVE', deletedAt: null },
      });
      expect(prismaService.familyUnit.count).toHaveBeenCalledWith({
        where: { status: 'ACTIVE' },
      });
    });
  });

  describe('searchPublicPackages', () => {
    it('should search and return paginated packages with default parameters', async () => {
      const mockPackages = [
        {
          id: 'pkg-1',
          packageCode: 'PKG-STANDARD',
          packageName: 'Gói Tiêu Chuẩn',
          durationMonths: 12,
          basePrice: '12000000',
          periodicVisitsQuota: 4,
          telehealthQuota: 12,
          maxMembers: 4,
          includedMembers: 4,
          additionalMemberMonthlyPrice: '200000',
          quotaPeriod: 'PER_TERM',
          description: 'Gói chăm sóc tiêu chuẩn',
          publishedAt: new Date('2026-01-01'),
        },
      ];

      prismaService.servicePackage.count.mockResolvedValue(1);
      prismaService.servicePackage.findMany.mockResolvedValue(mockPackages);

      const result = await service.searchPublicPackages({
        page: 1,
        limit: 10,
        sortBy: 'basePrice' as any,
        sortOrder: 'asc' as any,
      });

      expect(result).toBeDefined();
      expect(result.items).toHaveLength(1);
      expect(result.items[0].id).toBe('pkg-1');
      expect(result.items[0].basePrice).toBe(12000000);
      expect(result.items[0].additionalMemberMonthlyPrice).toBe(200000);
      expect(result.meta).toEqual({
        total: 1,
        page: 1,
        limit: 10,
        totalPages: 1,
      });

      expect(prismaService.servicePackage.findMany).toHaveBeenCalledWith({
        where: {
          status: 'ACTIVE',
          deletedAt: null,
        },
        skip: 0,
        take: 10,
        orderBy: { basePrice: 'asc' },
      });
    });

    it('should filter by search keyword, price range, durationMonths and maxMembers', async () => {
      prismaService.servicePackage.count.mockResolvedValue(0);
      prismaService.servicePackage.findMany.mockResolvedValue([]);

      await service.searchPublicPackages({
        search: 'Tiêu chuẩn',
        durationMonths: 12,
        minPrice: 5000000,
        maxPrice: 15000000,
        maxMembers: 4,
        page: 2,
        limit: 5,
        sortBy: 'packageName' as any,
        sortOrder: 'desc' as any,
      });

      expect(prismaService.servicePackage.findMany).toHaveBeenCalledWith({
        where: {
          status: 'ACTIVE',
          deletedAt: null,
          OR: [
            { packageName: { contains: 'Tiêu chuẩn', mode: 'insensitive' } },
            { packageCode: { contains: 'Tiêu chuẩn', mode: 'insensitive' } },
            { description: { contains: 'Tiêu chuẩn', mode: 'insensitive' } },
          ],
          durationMonths: 12,
          basePrice: {
            gte: 5000000,
            lte: 15000000,
          },
          maxMembers: {
            gte: 4,
          },
        },
        skip: 5,
        take: 5,
        orderBy: { packageName: 'desc' },
      });
    });
  });

  describe('getPublicPackageDetail', () => {
    const mockPackage = {
      id: 'pkg-uuid-detail',
      packageCode: 'PKG-PREMIUM',
      packageName: 'Gói Cao Cấp',
      durationMonths: 12,
      basePrice: '18000000',
      periodicVisitsQuota: 6,
      telehealthQuota: 24,
      maxMembers: 6,
      includedMembers: 4,
      additionalMemberMonthlyPrice: '250000',
      quotaPeriod: 'PER_TERM',
      status: 'ACTIVE',
      deletedAt: null,
      description: 'Gói chăm sóc y tế toàn diện cao cấp cho đại gia đình',
      publishedAt: new Date('2026-01-01'),
    };

    it('should return package detail with benefits and sample contract terms', async () => {
      prismaService.servicePackage.findUnique.mockResolvedValue(mockPackage);

      const result = await service.getPublicPackageDetail('pkg-uuid-detail');

      expect(result).toBeDefined();
      expect(result.id).toBe('pkg-uuid-detail');
      expect(result.basePrice).toBe(18000000);
      expect(typeof result.basePrice).toBe('number');
      expect(result.benefits.periodicVisitsQuota).toBe(6);
      expect(result.benefits.telehealthQuota).toBe(24);
      expect(result.benefits.clinicalServices.length).toBeGreaterThan(0);
      expect(result.benefits.emergencySupport).toBeDefined();
      expect(result.sampleTerms.rescheduleNoticeHours).toContain('4 giờ');
      expect(result.sampleTerms.cancellationPolicy).toBeDefined();
      expect(result.sampleTerms.dataPrivacyPolicy).toContain('ISO 27799');

      expect(prismaService.servicePackage.findUnique).toHaveBeenCalledWith({
        where: { id: 'pkg-uuid-detail' },
      });
    });

    it('should throw NotFoundException if package does not exist', async () => {
      prismaService.servicePackage.findUnique.mockResolvedValue(null);

      await expect(
        service.getPublicPackageDetail('non-existing-id'),
      ).rejects.toThrow(NotFoundException);
    });

    it('should throw NotFoundException if package is not ACTIVE', async () => {
      prismaService.servicePackage.findUnique.mockResolvedValue({
        ...mockPackage,
        status: 'DRAFT',
      });

      await expect(
        service.getPublicPackageDetail('pkg-uuid-detail'),
      ).rejects.toThrow(NotFoundException);
    });

    it('should throw NotFoundException if package is deleted', async () => {
      prismaService.servicePackage.findUnique.mockResolvedValue({
        ...mockPackage,
        deletedAt: new Date(),
      });

      await expect(
        service.getPublicPackageDetail('pkg-uuid-detail'),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('lookupHealthcareFacilities', () => {
    it('should return paginated active facilities with tier and totalActiveDoctors', async () => {
      const mockFacilities = [
        {
          id: 'fac-1',
          facilityName: 'Phòng khám Đa khoa FamiDoc Hà Nội',
          licenseNumber: 'GPHN-01',
          taxCode: '0101234567',
          address: '10 Phố Huế, Hà Nội',
          hotline: '1900 6868',
          facilityTier: 'CENTRAL',
          technicalLevel: 'SPECIALIZED',
          facilityTierCatalog: { nameVi: 'Bệnh viện Tuyến Trung ương' },
          doctors: [
            { specialty: 'Tim mạch' },
            { specialty: 'Nội tổng quát' },
            { specialty: 'Tim mạch' },
            { specialty: '  ' },
          ],
          _count: { doctors: 5 },
        },
      ];

      prismaService.healthcareFacility.count.mockResolvedValue(1);
      prismaService.healthcareFacility.findMany.mockResolvedValue(
        mockFacilities,
      );

      const result = await service.lookupHealthcareFacilities({
        page: 1,
        limit: 10,
      });

      expect(result).toBeDefined();
      expect(result.items).toHaveLength(1);
      expect(result.items[0]).toEqual({
        id: 'fac-1',
        facilityName: 'Phòng khám Đa khoa FamiDoc Hà Nội',
        licenseNumber: 'GPHN-01',
        taxCode: '0101234567',
        address: '10 Phố Huế, Hà Nội',
        hotline: '1900 6868',
        facilityTier: 'CENTRAL',
        technicalLevel: 'SPECIALIZED',
        facilityTierName: 'Bệnh viện Tuyến Trung ương',
        imageUrl: null,
        totalActiveDoctors: 5,
        specialties: ['Nội tổng quát', 'Tim mạch'],
      });
      expect(result.meta).toEqual({
        total: 1,
        page: 1,
        limit: 10,
        totalPages: 1,
      });

      expect(prismaService.healthcareFacility.findMany).toHaveBeenCalledWith({
        where: { verificationStatus: 'ACTIVE' },
        skip: 0,
        take: 10,
        select: expect.objectContaining({
          id: true,
          facilityName: true,
          licenseNumber: true,
          taxCode: true,
          address: true,
          hotline: true,
          facilityTier: true,
          technicalLevel: true,
          facilityTierCatalog: { select: { nameVi: true } },
          _count: expect.any(Object),
        }),
        orderBy: { facilityName: 'asc' },
      });
    });

    it('trả ảnh đại diện của CSYT trong danh sách và chi tiết', async () => {
      const facility = {
        id: 'fac-1',
        verificationStatus: 'ACTIVE',
        user: { avatarUrl: '/images/medsev/facility.png' },
        doctors: [],
        _count: { doctors: 0 },
      };
      prismaService.healthcareFacility.count.mockResolvedValue(1);
      prismaService.healthcareFacility.findMany.mockResolvedValue([facility]);
      prismaService.healthcareFacility.findUnique = jest
        .fn()
        .mockResolvedValue(facility);

      const list = await service.lookupHealthcareFacilities({});
      const detail = await service.getPublicFacilityDetail('fac-1');

      expect(list.items[0].imageUrl).toBe('/images/medsev/facility.png');
      expect(detail.imageUrl).toBe('/images/medsev/facility.png');
    });

    it('should filter facilities by search keyword on facilityName only', async () => {
      prismaService.healthcareFacility.count.mockResolvedValue(0);
      prismaService.healthcareFacility.findMany.mockResolvedValue([]);

      await service.lookupHealthcareFacilities({
        search: '  Bạch   Mai  ',
        page: 2,
        limit: 5,
      });

      expect(prismaService.healthcareFacility.findMany).toHaveBeenCalledWith({
        where: {
          verificationStatus: 'ACTIVE',
          facilityName: { contains: 'Bạch Mai', mode: 'insensitive' },
        },
        skip: 5,
        take: 5,
        select: expect.any(Object),
        orderBy: { facilityName: 'asc' },
      });
    });

    it('should filter facilities by city variants, facilityTier, and onlyWithDoctors', async () => {
      prismaService.healthcareFacility.count.mockResolvedValue(0);
      prismaService.healthcareFacility.findMany.mockResolvedValue([]);

      await service.lookupHealthcareFacilities({
        city: 'TP. Hồ Chí Minh',
        facilityTier: 'PROVINCIAL' as any,
        onlyWithDoctors: true,
        page: 1,
        limit: 6,
      });

      expect(prismaService.healthcareFacility.findMany).toHaveBeenCalledWith({
        where: {
          verificationStatus: 'ACTIVE',
          facilityTier: 'PROVINCIAL',
          doctors: { some: { onboardingStatus: 'ACTIVE' } },
          AND: [
            {
              OR: expect.arrayContaining([
                { provinceName: { contains: 'TP. Hồ Chí Minh', mode: 'insensitive' } },
                { address: { contains: 'TP. Hồ Chí Minh', mode: 'insensitive' } },
                { address: { contains: 'Hồ Chí Minh', mode: 'insensitive' } },
                { address: { contains: 'Ho Chi Minh', mode: 'insensitive' } },
                { address: { contains: 'TP.HCM', mode: 'insensitive' } },
                { address: { contains: 'TPHCM', mode: 'insensitive' } },
                { address: { contains: 'TP HCM', mode: 'insensitive' } },
              ]),
            },
          ],
        },
        skip: 0,
        take: 6,
        select: expect.any(Object),
        orderBy: { facilityName: 'asc' },
      });
    });
  });

  describe('lookupDoctorDirectory', () => {
    it('should return paginated active doctors with calculated availability', async () => {
      const mockDoctors = [
        {
          id: 'doc-1',
          doctorName: 'BS. CKI Nguyễn Văn A',
          specialty: 'Y học gia đình',
          academicTitle: 'ThS.BS',
          experienceYears: 10,
          bio: 'Chuyên gia Y học gia đình',
          ratingAvg: '4.90',
          totalReviews: 30,
          activePanelCount: 20,
          maxPanelCapacity: 30,
          facility: {
            id: 'fac-1',
            facilityName: 'Phòng khám Hà Nội',
            address: 'Hà Nội',
            hotline: '1900 6868',
          },
        },
      ];

      prismaService.doctor.count.mockResolvedValue(1);
      prismaService.doctor.findMany.mockResolvedValue(mockDoctors);

      const result = await service.lookupDoctorDirectory({
        page: 1,
        limit: 10,
      });

      expect(result).toBeDefined();
      expect(result.items).toHaveLength(1);
      expect(result.items[0].id).toBe('doc-1');
      expect(result.items[0].ratingAvg).toBe(4.9);
      expect(typeof result.items[0].ratingAvg).toBe('number');
      expect(result.items[0].isAvailable).toBe(true);
      expect(result.items[0].facility!.facilityName).toBe('Phòng khám Hà Nội');

      expect(prismaService.doctor.findMany).toHaveBeenCalledWith({
        where: { onboardingStatus: 'ACTIVE', acceptingNewContracts: true },
        skip: 0,
        take: 10,
        select: expect.any(Object),
        orderBy: [
          { ratingAvg: 'desc' },
          { totalReviews: 'desc' },
          { experienceYears: 'desc' },
        ],
      });
    });

    it('should filter doctors by search, specialty, facilityId and minExperienceYears', async () => {
      prismaService.doctor.count.mockResolvedValue(0);
      prismaService.doctor.findMany.mockResolvedValue([]);

      await service.lookupDoctorDirectory({
        search: 'Nguyễn',
        specialty: 'Y học gia đình',
        facilityId: '3fa85f64-5717-4562-b3fc-2c963f66afa6',
        minExperienceYears: 5,
        page: 2,
        limit: 5,
      });

      expect(prismaService.doctor.findMany).toHaveBeenCalledWith({
        where: {
          onboardingStatus: 'ACTIVE',
          acceptingNewContracts: true,
          OR: [
            { doctorName: { contains: 'Nguyễn', mode: 'insensitive' } },
            { academicTitle: { contains: 'Nguyễn', mode: 'insensitive' } },
            { specialty: { contains: 'Nguyễn', mode: 'insensitive' } },
            { bio: { contains: 'Nguyễn', mode: 'insensitive' } },
            {
              facility: {
                facilityName: { contains: 'Nguyễn', mode: 'insensitive' },
              },
            },
          ],
          AND: [
            {
              OR: [
                { specialty: { contains: 'Y học gia đình', mode: 'insensitive' } },
                {
                  doctorSpecialties: {
                    some: {
                      specialty: {
                        nameVi: { contains: 'Y học gia đình', mode: 'insensitive' },
                      },
                    },
                  },
                },
              ],
            },
          ],
          facilityId: '3fa85f64-5717-4562-b3fc-2c963f66afa6',
          experienceYears: { gte: 5 },
        },
        skip: 5,
        take: 5,
        select: expect.any(Object),
        orderBy: [
          { ratingAvg: 'desc' },
          { totalReviews: 'desc' },
          { experienceYears: 'desc' },
        ],
      });
    });

    it('should filter doctors by provinceName and address variants for any Vietnam province', async () => {
      prismaService.doctor.count.mockResolvedValue(0);
      prismaService.doctor.findMany.mockResolvedValue([]);

      await service.lookupDoctorDirectory({
        city: 'Tỉnh Bắc Ninh',
        page: 1,
        limit: 10,
      });

      expect(prismaService.doctor.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            AND: expect.arrayContaining([
              {
                OR: expect.arrayContaining([
                  { facility: { provinceName: { contains: 'Tỉnh Bắc Ninh', mode: 'insensitive' } } },
                  { facility: { provinceName: { contains: 'Bắc Ninh', mode: 'insensitive' } } },
                  { facility: { address: { contains: 'Tỉnh Bắc Ninh', mode: 'insensitive' } } },
                  { facility: { address: { contains: 'Bắc Ninh', mode: 'insensitive' } } },
                ]),
              },
            ]),
          }),
        }),
      );
    });

    it('should expand academicTitle and city aliases for diacritic/abbreviation variants', async () => {
      prismaService.doctor.count.mockResolvedValue(0);
      prismaService.doctor.findMany.mockResolvedValue([]);

      await service.lookupDoctorDirectory({
        academicTitle: 'ThS',
        city: 'Hà Nội',
        page: 1,
        limit: 6,
      });

      expect(prismaService.doctor.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            AND: [
              {
                OR: expect.arrayContaining([
                  { facility: { provinceName: { contains: 'Hà Nội', mode: 'insensitive' } } },
                  { facility: { address: { contains: 'Hà Nội', mode: 'insensitive' } } },
                  { facility: { address: { contains: 'Ha Noi', mode: 'insensitive' } } },
                ]),
              },
              {
                OR: [
                  { academicTitle: { contains: 'ThS', mode: 'insensitive' } },
                  { academicTitle: { contains: 'Thạc sĩ', mode: 'insensitive' } },
                ],
              },
            ],
          }),
        }),
      );
    });

    it('should sort doctors by Vietnamese given name (last word) when sortBy is doctorName', async () => {
      const mockDoctors = [
        {
          id: 'doc-3',
          doctorName: 'Bùi Đức Long',
          specialty: 'Nhi khoa Gia đình',
          academicTitle: 'ThS.BS',
          experienceYears: 10,
          ratingAvg: '4.90',
          totalReviews: 10,
          activePanelCount: 0,
          maxPanelCapacity: 10,
          facility: { id: 'fac-1', facilityName: 'BV A', address: 'Hà Nội' },
        },
        {
          id: 'doc-1',
          doctorName: 'BS. CKI Nguyễn Hoàng Anh',
          specialty: 'Y học gia đình',
          academicTitle: 'BS.CKI',
          experienceYears: 8,
          ratingAvg: '5.00',
          totalReviews: 0,
          activePanelCount: 0,
          maxPanelCapacity: 10,
          facility: { id: 'fac-1', facilityName: 'BV A', address: 'Hà Nội' },
        },
        {
          id: 'doc-2',
          doctorName: 'Bùi Lan Hương',
          specialty: 'Lão khoa & Bệnh Mạn tính',
          academicTitle: 'BS.CKII',
          experienceYears: 12,
          ratingAvg: '4.95',
          totalReviews: 20,
          activePanelCount: 0,
          maxPanelCapacity: 10,
          facility: { id: 'fac-1', facilityName: 'BV A', address: 'Hà Nội' },
        },
      ];

      prismaService.doctor.count.mockResolvedValue(3);
      prismaService.doctor.findMany.mockResolvedValue(mockDoctors);

      const result = await service.lookupDoctorDirectory({
        sortBy: 'doctorName' as any,
        sortOrder: 'asc' as any,
        page: 1,
        limit: 6,
      });

      expect(result.items.map((d) => d.doctorName)).toEqual([
        'BS. CKI Nguyễn Hoàng Anh',
        'Bùi Lan Hương',
        'Bùi Đức Long',
      ]);
    });
  });

  describe('submitConsultationRequest', () => {
    const validDto = {
      fullName: 'Nguyễn Văn Minh',
      phone: '0912345678',
      email: 'minh.nguyen@famidoc.vn',
      address: 'Số 25 Phố Huế, Hà Nội',
      preferredPackageId: 'pkg-valid-id',
      healthNeeds: 'Cần bác sĩ gia đình thăm khám định kỳ cho bố mẹ cao tuổi',
      familyMemberCount: 4,
    };

    it('should submit consultation request with valid preferred package and save to Redis & AuditLog', async () => {
      prismaService.servicePackage.findUnique.mockResolvedValue({
        id: 'pkg-valid-id',
        status: 'ACTIVE',
        deletedAt: null,
      });

      const result = await service.submitConsultationRequest(
        validDto,
        '192.168.1.1',
        'Mozilla/5.0',
      );

      expect(result).toBeDefined();
      expect(result.ticketId).toMatch(/^CRQ-/);
      expect(result.status).toBe('RECEIVED');
      expect(result.message).toContain('tiếp nhận thành công');
      expect(result.submittedAt).toBeInstanceOf(Date);

      expect(prismaService.servicePackage.findUnique).toHaveBeenCalledWith({
        where: { id: 'pkg-valid-id' },
      });
      expect(prismaService.auditLog.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          action: 'CONSULTATION_REQUEST_SUBMITTED',
          resourceName: 'ConsultationRequest',
          resourceId: result.ticketId,
          clientIp: '192.168.1.1',
          userAgent: 'Mozilla/5.0',
        }),
      });
    });

    it('should submit consultation request without preferred package successfully', async () => {
      const { preferredPackageId: _preferredPackageId, ...dtoWithoutPkg } =
        validDto;

      const result = await service.submitConsultationRequest(dtoWithoutPkg);

      expect(result).toBeDefined();
      expect(result.ticketId).toMatch(/^CRQ-/);
      expect(result.status).toBe('RECEIVED');
      expect(prismaService.servicePackage.findUnique).not.toHaveBeenCalled();
      expect(prismaService.auditLog.create).toHaveBeenCalled();
    });

    it('should throw BadRequestException if preferred package does not exist or not active', async () => {
      prismaService.servicePackage.findUnique.mockResolvedValue(null);

      await expect(service.submitConsultationRequest(validDto)).rejects.toThrow(
        BadRequestException,
      );
    });
  });

  describe('getPublicFacilityDetail', () => {
    it('should return facility details with valid columns and deduplicated specialties when ACTIVE', async () => {
      prismaService.healthcareFacility.findUnique = jest
        .fn()
        .mockResolvedValue({
          id: 'fac-1',
          facilityName: 'Bệnh viện Đa khoa Quốc tế',
          licenseNumber: 'LIC-001',
          taxCode: '0109998887',
          address: 'Hà Nội',
          hotline: '1900 6868',
          contactEmail: 'info@bv.vn',
          verificationStatus: 'ACTIVE',
          facilityTier: 'CENTRAL',
          technicalLevel: 'SPECIALIZED',
          facilityTierCatalog: {
            nameVi: 'Bệnh viện Tuyến Trung ương',
            hospitalGrade: 'SPECIAL',
            facilityCategory: 'HOSPITAL',
          },
          createdAt: new Date(),
          doctors: [
            { specialty: 'Y học gia đình' },
            { specialty: 'Nội tổng quát' },
            { specialty: 'Y học gia đình' },
            { specialty: '  ' },
          ],
          _count: {
            doctors: 8,
          },
        });

      const result = await service.getPublicFacilityDetail('fac-1');
      expect(result).toBeDefined();
      expect(result.id).toBe('fac-1');
      expect(result).not.toHaveProperty('licenseNumber');
      expect(result).not.toHaveProperty('taxCode');
      expect(result.email).toBe('info@bv.vn');
      expect(result.contactEmail).toBe('info@bv.vn');
      expect(result.facilityTier).toBe('CENTRAL');
      expect(result.facilityTierName).toBe('Bệnh viện Tuyến Trung ương');
      expect(result.totalActiveDoctors).toBe(8);
      expect(result.specialties).toEqual(['Nội tổng quát', 'Y học gia đình']);
      expect(result.verificationStatus).toBe('ACTIVE');

      const findUniqueArg =
        prismaService.healthcareFacility.findUnique.mock.calls[0][0];
      expect(findUniqueArg.select).not.toHaveProperty('email');
      expect(findUniqueArg.select).not.toHaveProperty('operatingStatus');
      expect(findUniqueArg.select).toHaveProperty('contactEmail', true);
      expect(findUniqueArg.select).not.toHaveProperty('licenseNumber');
      expect(findUniqueArg.select).not.toHaveProperty('taxCode');
    });

    it('should return empty specialties when ACTIVE facility has 0 active doctors', async () => {
      prismaService.healthcareFacility.findUnique = jest
        .fn()
        .mockResolvedValue({
          id: 'fac-empty',
          facilityName: 'Phòng khám Mới',
          licenseNumber: 'LIC-002',
          taxCode: '0109998888',
          address: 'Đà Nẵng',
          hotline: '1900 1234',
          contactEmail: null,
          verificationStatus: 'ACTIVE',
          facilityTier: 'STANDARD_CLINIC',
          technicalLevel: 'INITIAL',
          facilityTierCatalog: null,
          createdAt: new Date(),
          doctors: [],
          _count: { doctors: 0 },
        });

      const result = await service.getPublicFacilityDetail('fac-empty');
      expect(result.totalActiveDoctors).toBe(0);
      expect(result.specialties).toEqual([]);
      expect(result.tier).toBe('STANDARD_CLINIC');
    });

    it('should throw NotFoundException if facility does not exist or not ACTIVE', async () => {
      prismaService.healthcareFacility.findUnique = jest
        .fn()
        .mockResolvedValue({
          id: 'fac-2',
          verificationStatus: 'PENDING',
        });

      await expect(
        service.getPublicFacilityDetail('fac-2'),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('getPublicDoctorDetail', () => {
    it('should return doctor details when doctor exists and is ACTIVE', async () => {
      prismaService.doctor.findUnique = jest.fn().mockResolvedValue({
        id: 'doc-1',
        doctorName: 'BS. Trần Văn B',
        specialty: 'Y học gia đình',
        academicTitle: 'ThS.BS',
        experienceYears: 7,
        bio: 'Bác sĩ tận tâm',
        ratingAvg: 4.8,
        totalReviews: 20,
        activePanelCount: 15,
        maxPanelCapacity: 30,
        onboardingStatus: 'ACTIVE',
        credentials: [],
        treatedCases: [],
        facility: {
          id: 'fac-1',
          facilityName: 'Phòng khám Đa khoa Quốc tế',
          address: 'Hà Nội',
          hotline: '1900 6868',
        },
      });

      const result = await (service as any).getPublicDoctorDetail('doc-1');
      expect(result).toBeDefined();
      expect(result.id).toBe('doc-1');
      expect(result.isAvailable).toBe(true);
      expect(result.reviews.ratingAvg).toBe(4.8);
      expect(result.stats.ratingAvg).toBe(4.8);
    });

    it('should throw NotFoundException if doctor does not exist or not ACTIVE', async () => {
      prismaService.doctor.findUnique = jest.fn().mockResolvedValue(null);

      await expect(
        (service as any).getPublicDoctorDetail('doc-none'),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('getSupportedBanks', () => {
    const originalFetch = global.fetch;

    afterEach(() => {
      global.fetch = originalFetch;
      jest.restoreAllMocks();
    });

    it('fetches from VietQR API, normalizes, caches for 24h, and serves from cache on repeat calls', async () => {
      const fetchMock = jest.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          code: '00',
          data: [
            {
              id: 2,
              name: 'Ngân hàng TMCP Á Châu',
              code: 'ACB',
              bin: '970416',
              short_name: 'ACB',
              logo: 'https://api.vietqr.io/img/ACB.png',
              isTransfer: 1,
              lookupSupported: 1,
            },
            {
              id: 99,
              name: 'Ngân hàng Không Chuyển Khoản',
              code: 'NOCB',
              bin: '999999',
              shortName: 'NoTransfer',
              logo: '',
              transferSupported: 0,
              lookupSupported: 0,
            },
          ],
        }),
      });
      global.fetch = fetchMock as any;

      const first = await service.getSupportedBanks();
      expect(first.source).toBe('vietqr');
      expect(first.items).toHaveLength(2);
      expect(first.items[0]).toMatchObject({
        code: 'ACB',
        bin: '970416',
        shortName: 'ACB',
        transferSupported: 1,
      });
      expect(first.items[1].transferSupported).toBe(0);

      const second = await service.getSupportedBanks();
      expect(second.source).toBe('cache');
      expect(second.items).toEqual(first.items);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('falls back to built-in major Vietnamese banks when upstream fails and no cache exists', async () => {
      global.fetch = jest
        .fn()
        .mockRejectedValue(new Error('Network timeout')) as any;

      const result = await service.getSupportedBanks();

      expect(result.source).toBe('fallback');
      expect(result.items.length).toBeGreaterThanOrEqual(10);
      expect(
        result.items.some((b) => b.bin === '970436' && b.code === 'VCB'),
      ).toBe(true);
    });
  });
});
