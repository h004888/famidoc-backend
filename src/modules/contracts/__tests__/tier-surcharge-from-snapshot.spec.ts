import { buildTierSurchargeFromSnapshot } from '../tier-surcharge-from-snapshot';

/**
 * BE-P01: dòng "Phụ thu theo hạng" trên PDF/Documenso phải dựng lại được từ
 * snapshot giá đã chốt (pricing + benefits) thay vì khoá `pricing.tierSurcharge`
 * không tồn tại trong snapshot báo giá.
 */
describe('buildTierSurchargeFromSnapshot', () => {
  it('dựng đúng dòng phụ thu từ snapshot pricing + benefits', () => {
    const result = buildTierSurchargeFromSnapshot(
      {
        facilityTier: 'CENTRAL',
        doctorGroup: 'GROUP_3',
        doctorSurchargePerVisitVnd: 400_000,
        tierSurchargePerVideoVnd: 140_000,
        doctorSurchargeTotalVnd: 19_440_000,
      } as any,
      { quotas: { homeVisits: 15, videoConsultations: 96 } } as any,
    );

    expect(result).toEqual({
      facilityTierLabel: 'CSYT tuyến trung ương',
      doctorGroupLabel: 'PGS / GS',
      homeVisits: 15,
      homeVisitPerVisitVnd: 400_000,
      videoConsultations: 96,
      videoPerVisitVnd: 140_000,
      totalVnd: 19_440_000,
    });
  });

  it('thiếu facilityTier hoặc doctorGroup → không có dòng phụ thu', () => {
    expect(
      buildTierSurchargeFromSnapshot(
        { doctorSurchargePerVisitVnd: 400_000 } as any,
        { quotas: { homeVisits: 15, videoConsultations: 96 } } as any,
      ),
    ).toBeUndefined();
    expect(
      buildTierSurchargeFromSnapshot(
        { facilityTier: 'CENTRAL' } as any,
        { quotas: { homeVisits: 15, videoConsultations: 96 } } as any,
      ),
    ).toBeUndefined();
    expect(buildTierSurchargeFromSnapshot(undefined, undefined)).toBeUndefined();
  });

  it('thiếu doctorSurchargeTotalVnd → tự tính số lượt × đơn giá', () => {
    const result = buildTierSurchargeFromSnapshot(
      {
        facilityTier: 'CENTRAL',
        doctorGroup: 'GROUP_3',
        doctorSurchargePerVisitVnd: 400_000,
        tierSurchargePerVideoVnd: 140_000,
      } as any,
      { quotas: { homeVisits: 15, videoConsultations: 96 } } as any,
    );

    expect(result?.totalVnd).toBe(15 * 400_000 + 96 * 140_000);
  });

  it('ưu tiên nhãn đã lưu trong snapshot; hợp đồng cũ không có nhãn thì fallback sang labelMaps từ DB', () => {
    const dbLabelMaps = {
      facilityLabels: { CENTRAL: 'BV Tuyến TW (đã đổi tên)', LEGACY_TIER: 'Hạng cũ đã tắt' },
      groupLabels: { GROUP_3: 'PGS / GS (đã đổi tên)', LEGACY_GRP: 'Nhóm cũ đã tắt' },
    };

    const withStoredLabels = buildTierSurchargeFromSnapshot(
      {
        facilityTier: 'CENTRAL',
        doctorGroup: 'GROUP_3',
        facilityTierLabel: 'Nhãn chốt lúc ký',
        doctorGroupLabel: 'Nhóm chốt lúc ký',
        doctorSurchargePerVisitVnd: 400_000,
        tierSurchargePerVideoVnd: 140_000,
      },
      { quotas: { homeVisits: 10, videoConsultations: 20 } },
      dbLabelMaps,
    );
    expect(withStoredLabels?.facilityTierLabel).toBe('Nhãn chốt lúc ký');
    expect(withStoredLabels?.doctorGroupLabel).toBe('Nhóm chốt lúc ký');

    const legacyWithoutStoredLabels = buildTierSurchargeFromSnapshot(
      {
        facilityTier: 'LEGACY_TIER',
        doctorGroup: 'LEGACY_GRP',
        doctorSurchargePerVisitVnd: 100_000,
        tierSurchargePerVideoVnd: 50_000,
      },
      { quotas: { homeVisits: 5, videoConsultations: 10 } },
      dbLabelMaps,
    );
    expect(legacyWithoutStoredLabels?.facilityTierLabel).toBe('Hạng cũ đã tắt');
    expect(legacyWithoutStoredLabels?.doctorGroupLabel).toBe('Nhóm cũ đã tắt');
  });
});
