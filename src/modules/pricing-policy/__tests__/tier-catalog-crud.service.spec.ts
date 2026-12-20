import { TierCatalogCrudService } from '../tier-catalog-crud.service';

function makePrismaMock() {
  return {
    facilityPricingTier: {
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    },
    doctorPricingGroup: {
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    },
    facilityTierCatalog: {
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn(),
      count: jest.fn().mockResolvedValue(0),
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    },
    doctorDegreeCatalog: {
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn(),
      count: jest.fn().mockResolvedValue(0),
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    },
    doctorAcademicTitleCatalog: {
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn(),
      count: jest.fn().mockResolvedValue(0),
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    },
    doctorClinicalTierCatalog: {
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    },
    healthcareFacility: { count: jest.fn().mockResolvedValue(0) },
    doctor: { count: jest.fn().mockResolvedValue(0) },
    matchingSession: { count: jest.fn().mockResolvedValue(0) },
    matchingQueueRequest: { count: jest.fn().mockResolvedValue(0) },
    pricingPolicy: { findMany: jest.fn().mockResolvedValue([]) },
  };
}

describe('TierCatalogCrudService', () => {
  it('blocks deleting or deactivating isBase facility pricing tier', async () => {
    const prisma = makePrismaMock();
    prisma.facilityPricingTier.findUnique.mockResolvedValue({
      id: 'tier-base',
      code: 'STANDARD_CLINIC',
      isBase: true,
      isActive: true,
    });
    const service = new TierCatalogCrudService(prisma as never);

    await expect(service.deleteFacilityPricingTier('tier-base')).rejects.toThrow(
      /cơ bản/i,
    );
    await expect(
      service.updateFacilityPricingTier('tier-base', { isActive: false }),
    ).rejects.toThrow(/cơ bản/i);
  });

  it('rejects changing immutable code on update', async () => {
    const prisma = makePrismaMock();
    prisma.doctorPricingGroup.findUnique.mockResolvedValue({
      id: 'grp-1',
      code: 'GROUP_1',
      isBase: false,
    });
    const service = new TierCatalogCrudService(prisma as never);

    await expect(
      service.updateDoctorPricingGroup('grp-1', { code: 'GROUP_NEW' }),
    ).rejects.toThrow(/code/i);
  });

  it('soft-deactivates referenced facility pricing tier instead of hard-deleting', async () => {
    const prisma = makePrismaMock();
    prisma.facilityPricingTier.findUnique.mockResolvedValue({
      id: 'tier-1',
      code: 'CENTRAL',
      isBase: false,
    });
    prisma.healthcareFacility.count.mockResolvedValue(2);
    const service = new TierCatalogCrudService(prisma as never);

    const res = await service.deleteFacilityPricingTier('tier-1');
    expect(res).toMatchObject({ deleted: false, deactivated: true, id: 'tier-1' });
    expect(prisma.facilityPricingTier.update).toHaveBeenCalledWith({
      where: { id: 'tier-1' },
      data: { isActive: false },
    });
    expect(prisma.facilityPricingTier.delete).not.toHaveBeenCalled();
  });

  it('hard-deletes unreferenced facility pricing tier', async () => {
    const prisma = makePrismaMock();
    prisma.facilityPricingTier.findUnique.mockResolvedValue({
      id: 'tier-unused',
      code: 'TEMP_TIER',
      isBase: false,
    });
    const service = new TierCatalogCrudService(prisma as never);

    const res = await service.deleteFacilityPricingTier('tier-unused');
    expect(res).toEqual({ deleted: true, deactivated: false, id: 'tier-unused' });
    expect(prisma.facilityPricingTier.delete).toHaveBeenCalledWith({
      where: { id: 'tier-unused' },
    });
  });

  it('soft-deactivates referenced doctor degree catalog item and validates active group on create', async () => {
    const prisma = makePrismaMock();
    prisma.doctorDegreeCatalog.findUnique.mockResolvedValue({
      id: 'deg-1',
      code: 'THS',
    });
    prisma.doctor.count.mockResolvedValue(3);
    const service = new TierCatalogCrudService(prisma as never);

    const res = await service.deleteDoctorDegree('deg-1');
    expect(res).toMatchObject({ deleted: false, deactivated: true, id: 'deg-1' });

    prisma.doctorDegreeCatalog.findUnique.mockResolvedValue(null);
    prisma.doctorPricingGroup.findFirst.mockResolvedValue(null);
    await expect(
      service.createDoctorDegree({
        code: 'NEW_DEG',
        nameVi: 'Học vị mới',
        priceGroup: 'NON_EXISTENT',
      }),
    ).rejects.toThrow(/không tồn tại/i);
  });
});
