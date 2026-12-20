import { Test, TestingModule } from '@nestjs/testing';
import { PrismaService } from '../../../core/database/prisma.service';
import { PricingPolicyService } from '../pricing-policy.service';

const CATALOG_ROWS = [
  { nameVi: 'Bệnh viện Hạng Đặc biệt', pricingTier: 'CENTRAL', sortOrder: 1 },
  { nameVi: 'Bệnh viện Hạng I', pricingTier: 'CENTRAL', sortOrder: 2 },
  { nameVi: 'Bệnh viện Hạng II', pricingTier: 'PROVINCIAL', sortOrder: 3 },
  { nameVi: 'Bệnh viện Hạng III', pricingTier: 'PROVINCIAL', sortOrder: 4 },
  { nameVi: 'Bệnh viện Hạng IV / Trung tâm Y tế', pricingTier: 'STANDARD_CLINIC', sortOrder: 5 },
  { nameVi: 'Bệnh viện / Phòng khám tư nhân cao cấp', pricingTier: 'PREMIUM_PRIVATE', sortOrder: 6 },
  { nameVi: 'Phòng khám đa khoa / chuyên khoa tiêu chuẩn', pricingTier: 'STANDARD_CLINIC', sortOrder: 7 },
  { nameVi: 'Trạm Y tế xã / phường / thị trấn', pricingTier: 'STANDARD_CLINIC', sortOrder: 8 },
];

const PRICE_GROUP_ROWS = [
  { enumlabel: 'BASIC' },
  { enumlabel: 'GROUP_1' },
  { enumlabel: 'GROUP_2' },
  { enumlabel: 'GROUP_3' },
];

describe('PricingPolicyService.getPricingOptions', () => {
  let service: PricingPolicyService;
  let prisma: any;

  beforeEach(async () => {
    prisma = {
      facilityTierCatalog: { findMany: jest.fn() },
      $queryRaw: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [PricingPolicyService, { provide: PrismaService, useValue: prisma }],
    }).compile();

    service = module.get<PricingPolicyService>(PricingPolicyService);

    prisma.facilityTierCatalog.findMany.mockResolvedValue(CATALOG_ROWS);
    prisma.$queryRaw.mockResolvedValue(PRICE_GROUP_ROWS);
  });

  it('gộp 8 hạng catalog thành 4 dòng theo pricingTier, kèm nhãn Việt Nam và danh mục con', async () => {
    const result = await service.getPricingOptions();

    expect(result.facilityTiers).toEqual([
      {
        tier: 'STANDARD_CLINIC',
        label: 'Phòng khám thông thường',
        isBase: true,
        sortOrder: 1,
        items: [
          'Bệnh viện Hạng IV / Trung tâm Y tế',
          'Phòng khám đa khoa / chuyên khoa tiêu chuẩn',
          'Trạm Y tế xã / phường / thị trấn',
        ],
      },
      {
        tier: 'PREMIUM_PRIVATE',
        label: 'Phòng khám tư nhân cao cấp',
        isBase: false,
        sortOrder: 2,
        items: ['Bệnh viện / Phòng khám tư nhân cao cấp'],
      },
      {
        tier: 'PROVINCIAL',
        label: 'CSYT tuyến tỉnh/huyện',
        isBase: false,
        sortOrder: 3,
        items: ['Bệnh viện Hạng II', 'Bệnh viện Hạng III'],
      },
      {
        tier: 'CENTRAL',
        label: 'CSYT tuyến trung ương',
        isBase: false,
        sortOrder: 4,
        items: ['Bệnh viện Hạng Đặc biệt', 'Bệnh viện Hạng I'],
      },
    ]);

    expect(result.doctorGroups).toEqual([
      { group: 'BASIC', label: 'Bác sĩ đa khoa (BS)', rankOrder: 1, isBase: true, sortOrder: 1, items: [] },
      { group: 'GROUP_1', label: 'ThS / CKI / BS nội trú', rankOrder: 2, isBase: false, sortOrder: 2, items: [] },
      { group: 'GROUP_2', label: 'CKII / Tiến sĩ', rankOrder: 3, isBase: false, sortOrder: 3, items: [] },
      { group: 'GROUP_3', label: 'PGS / GS', rankOrder: 4, isBase: false, sortOrder: 4, items: [] },
    ]);
  });

  it('chỉ lấy catalog đang hoạt động, sắp xếp theo sortOrder rồi code', async () => {
    await service.getPricingOptions();

    expect(prisma.facilityTierCatalog.findMany).toHaveBeenCalledWith({
      where: { isActive: true },
      orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }],
      select: { nameVi: true, pricingTier: true, sortOrder: true },
    });
  });

  it('bỏ giá trị enum DoctorPriceGroup không có nhãn mapping', async () => {
    prisma.$queryRaw.mockResolvedValue([...PRICE_GROUP_ROWS, { enumlabel: 'GROUP_9' }]);

    const result = await service.getPricingOptions();

    expect(result.doctorGroups).toHaveLength(4);
    expect(result.doctorGroups.map((g) => g.group)).toEqual([
      'BASIC',
      'GROUP_1',
      'GROUP_2',
      'GROUP_3',
    ]);
  });
});
