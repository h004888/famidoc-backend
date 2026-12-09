import { buildPricingBreakdown } from '../contract-pricing-breakdown';
import { ContractsServiceImpl } from '../services/impl/contracts.service.impl';

/**
 * BE-P07: breakdown phụ thu theo hạng phải hiển thị được ở summary/hợp đồng
 * (nhãn hạng CSYT + nhóm trình độ, số lượt × đơn giá, tổng) — field additive.
 */
const fullSnapshot = {
  pricing: {
    facilityTier: 'CENTRAL',
    doctorGroup: 'GROUP_3',
    doctorSurchargePerVisitVnd: 400_000,
    tierSurchargePerVideoVnd: 140_000,
    doctorSurchargeTotalVnd: 19_440_000,
  },
  benefits: {
    quotas: { homeVisits: 15, videoConsultations: 96 },
  },
};

const expectedBreakdown = {
  facilityTier: 'CENTRAL',
  doctorGroup: 'GROUP_3',
  facilityTierLabel: 'CSYT tuyến trung ương',
  doctorGroupLabel: 'PGS / GS',
  homeVisitPerVisitVnd: 400_000,
  videoPerVisitVnd: 140_000,
  homeVisits: 15,
  videoConsultations: 96,
  tierSurchargeTotalVnd: 19_440_000,
};

describe('buildPricingBreakdown', () => {
  it('snapshot đầy đủ → đủ nhãn hạng, đơn giá, số lượt và tổng phụ thu', () => {
    expect(buildPricingBreakdown(fullSnapshot as any)).toEqual(
      expectedBreakdown,
    );
  });

  it('snapshot thiếu hạng → undefined', () => {
    expect(buildPricingBreakdown(undefined)).toBeUndefined();
    expect(buildPricingBreakdown({})).toBeUndefined();
    expect(
      buildPricingBreakdown({ pricing: { facilityTier: 'CENTRAL' } } as any),
    ).toBeUndefined();
    expect(
      buildPricingBreakdown({ benefits: { quotas: { homeVisits: 15 } } } as any),
    ).toBeUndefined();
  });
});

describe('toContractSummary – pricingBreakdown (BE-P07)', () => {
  it('trả thêm pricingBreakdown đúng như helper', () => {
    const service = new ContractsServiceImpl({} as any);
    const summary = (service as any).toContractSummary({
      id: 'c1',
      contractNumber: 'MC1',
      familyId: 'fam-1',
      facilityId: 'fac-1',
      doctorId: 'doc-1',
      packageId: 'pkg-1',
      totalAmount: '19440000',
      remainingHomeVisits: 15,
      remainingTelehealth: 96,
      startDate: new Date(),
      endDate: new Date(),
      contractStatus: 'ACTIVE',
      upgradedFromId: null,
      memberCount: 3,
      isDemo: false,
      billingSnapshot: fullSnapshot,
    });

    expect(summary.pricingBreakdown).toEqual(expectedBreakdown);
  });

  it('hợp đồng cũ không lưu hạng → pricingBreakdown null', () => {
    const service = new ContractsServiceImpl({} as any);
    const summary = (service as any).toContractSummary({
      id: 'c1',
      contractNumber: 'MC1',
      familyId: 'fam-1',
      facilityId: 'fac-1',
      doctorId: 'doc-1',
      packageId: 'pkg-1',
      totalAmount: '1000000',
      remainingHomeVisits: 1,
      remainingTelehealth: 1,
      startDate: new Date(),
      endDate: new Date(),
      contractStatus: 'ACTIVE',
      upgradedFromId: null,
      memberCount: 1,
      isDemo: false,
      billingSnapshot: {},
    });

    expect(summary.pricingBreakdown).toBeNull();
  });
});
