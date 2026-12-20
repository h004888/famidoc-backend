import { Test, TestingModule } from '@nestjs/testing';
import { PrismaService } from '../../../core/database/prisma.service';
import { PricingPolicyService } from '../pricing-policy.service';

describe('PricingPolicyService.getCatalogs & DB-driven getPricingOptions', () => {
  let service: PricingPolicyService;
  let prisma: any;

  beforeEach(async () => {
    prisma = {
      facilityTierCatalog: { findMany: jest.fn() },
      doctorClinicalTierCatalog: { findMany: jest.fn() },
      doctorDegreeCatalog: { findMany: jest.fn() },
      doctorAcademicTitleCatalog: { findMany: jest.fn() },
      medicalSpecialty: { findMany: jest.fn() },
      $queryRaw: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PricingPolicyService,
        { provide: PrismaService, useValue: prisma },
      ],
    }).compile();

    service = module.get<PricingPolicyService>(PricingPolicyService);
  });

  it('returns all 5 active catalogs sorted by sortOrder in normalized DTO shape', async () => {
    prisma.facilityTierCatalog.findMany.mockResolvedValue([
      {
        id: 'ft-1',
        code: 'SPECIAL',
        nameVi: 'Bệnh viện Hạng Đặc biệt',
        pricingTier: 'CENTRAL',
        sortOrder: 1,
      },
    ]);
    prisma.doctorClinicalTierCatalog.findMany.mockResolvedValue([
      {
        id: 'ct-1',
        code: 'JUNIOR',
        nameVi: 'Bác sĩ Trẻ / Cơ bản',
        shortName: 'Cơ bản',
        sortOrder: 1,
      },
      {
        id: 'ct-2',
        code: 'STANDARD',
        nameVi: 'Bác sĩ Tiêu chuẩn',
        shortName: 'Tiêu chuẩn',
        sortOrder: 2,
      },
      {
        id: 'ct-3',
        code: 'SENIOR',
        nameVi: 'Bác sĩ Chuyên gia / Cao cấp',
        shortName: 'Chuyên gia',
        sortOrder: 3,
      },
    ]);
    prisma.doctorDegreeCatalog.findMany.mockResolvedValue([
      {
        id: 'dg-1',
        code: 'BS',
        nameVi: 'Bác sĩ Đa khoa',
        shortName: 'BS',
        priceGroup: 'BASIC',
        sortOrder: 1,
      },
    ]);
    prisma.doctorAcademicTitleCatalog.findMany.mockResolvedValue([
      {
        id: 'at-1',
        code: 'PGS',
        nameVi: 'Phó Giáo sư',
        shortName: 'PGS',
        priceGroup: 'GROUP_3',
        sortOrder: 1,
      },
    ]);
    prisma.medicalSpecialty.findMany.mockResolvedValue([
      {
        id: 'sp-1',
        code: 'FAMILY_MEDICINE',
        nameVi: 'Y học gia đình',
        shortName: 'Y học gia đình',
        category: 'PRIMARY_CARE',
        sortOrder: 1,
      },
    ]);

    const result = await (service as any).getCatalogs();

    expect(result.facilityTiers).toEqual([
      {
        id: 'ft-1',
        code: 'SPECIAL',
        nameVi: 'Bệnh viện Hạng Đặc biệt',
        pricingTier: 'CENTRAL',
        sortOrder: 1,
      },
    ]);
    expect(result.doctorClinicalTiers).toEqual([
      {
        id: 'ct-1',
        code: 'JUNIOR',
        nameVi: 'Bác sĩ Trẻ / Cơ bản',
        shortName: 'Cơ bản',
        sortOrder: 1,
      },
      {
        id: 'ct-2',
        code: 'STANDARD',
        nameVi: 'Bác sĩ Tiêu chuẩn',
        shortName: 'Tiêu chuẩn',
        sortOrder: 2,
      },
      {
        id: 'ct-3',
        code: 'SENIOR',
        nameVi: 'Bác sĩ Chuyên gia / Cao cấp',
        shortName: 'Chuyên gia',
        sortOrder: 3,
      },
    ]);
    expect(result.doctorDegrees).toEqual([
      {
        id: 'dg-1',
        code: 'BS',
        nameVi: 'Bác sĩ Đa khoa',
        shortName: 'BS',
        priceGroup: 'BASIC',
        sortOrder: 1,
      },
    ]);
    expect(result.doctorAcademicTitles).toEqual([
      {
        id: 'at-1',
        code: 'PGS',
        nameVi: 'Phó Giáo sư',
        shortName: 'PGS',
        priceGroup: 'GROUP_3',
        sortOrder: 1,
      },
    ]);
    expect(result.medicalSpecialties).toEqual([
      {
        id: 'sp-1',
        code: 'FAMILY_MEDICINE',
        nameVi: 'Y học gia đình',
        shortName: 'Y học gia đình',
        category: 'PRIMARY_CARE',
        sortOrder: 1,
      },
    ]);

    const tierCodes = result.doctorClinicalTiers.map((t: any) => t.code);
    expect(tierCodes).not.toContain('ADVANCED');
    expect(tierCodes).not.toContain('EXPERT');

    for (const model of [
      prisma.facilityTierCatalog,
      prisma.doctorClinicalTierCatalog,
      prisma.doctorDegreeCatalog,
      prisma.doctorAcademicTitleCatalog,
      prisma.medicalSpecialty,
    ]) {
      expect(model.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { isActive: true },
          orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }],
        }),
      );
    }
  });

  it('getPricingOptions reads doctorGroups from catalog tables without querying pg_enum', async () => {
    prisma.facilityTierCatalog.findMany.mockResolvedValue([
      { nameVi: 'Bệnh viện Hạng I', pricingTier: 'CENTRAL', sortOrder: 2 },
    ]);
    prisma.doctorDegreeCatalog.findMany.mockResolvedValue([
      { priceGroup: 'BASIC' },
      { priceGroup: 'GROUP_1' },
      { priceGroup: 'GROUP_2' },
    ]);
    prisma.doctorAcademicTitleCatalog.findMany.mockResolvedValue([
      { priceGroup: 'GROUP_3' },
    ]);

    const options = await service.getPricingOptions();

    expect(prisma.$queryRaw).not.toHaveBeenCalled();
    expect(options.doctorGroups).toEqual([
      { group: 'BASIC', label: 'Bác sĩ đa khoa (BS)', rankOrder: 1, isBase: true, sortOrder: 1, items: [] },
      { group: 'GROUP_1', label: 'ThS / CKI / BS nội trú', rankOrder: 2, isBase: false, sortOrder: 2, items: [] },
      { group: 'GROUP_2', label: 'CKII / Tiến sĩ', rankOrder: 3, isBase: false, sortOrder: 3, items: [] },
      { group: 'GROUP_3', label: 'PGS / GS', rankOrder: 4, isBase: false, sortOrder: 4, items: [] },
    ]);
  });
});
