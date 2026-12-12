import { extractProvinceAndWardFromLegacyAddress } from '../../scripts/backfill-facility-address';
import type { VietnamAdminArea } from '../../src/core/services/vietnam-address.service';

const SAMPLE_AREAS: VietnamAdminArea[] = [
  {
    city: 'Thành phố Hà Nội',
    districts: ['Phường Ba Đình', 'Phường Đồng Tâm', 'Phường Bạch Mai'],
  },
  {
    city: 'Thành phố Hồ Chí Minh',
    districts: ['Phường Bến Nghé', 'Phường Tân Định'],
  },
  {
    city: 'Thành phố Đà Nẵng',
    districts: ['Phường Hải Châu', 'Phường Thanh Khê'],
  },
  {
    city: 'Tỉnh Bắc Ninh',
    districts: ['Phường Kinh Bắc', 'Phường Vũ Ninh'],
  },
];

describe('extractProvinceAndWardFromLegacyAddress', () => {
  it('extracts both provinceName and wardName when present in legacy address', () => {
    expect(
      extractProvinceAndWardFromLegacyAddress(
        '123 Giải Phóng, Phường Đồng Tâm, Quận Hai Bà Trưng, Hà Nội',
        SAMPLE_AREAS,
      ),
    ).toEqual({
      provinceName: 'Thành phố Hà Nội',
      wardName: 'Phường Đồng Tâm',
    });
  });

  it('maps TP.HCM alias to Thành phố Hồ Chí Minh', () => {
    expect(
      extractProvinceAndWardFromLegacyAddress(
        '15 Lê Lợi, TP.HCM',
        SAMPLE_AREAS,
      ),
    ).toEqual({
      provinceName: 'Thành phố Hồ Chí Minh',
      wardName: null,
    });
  });

  it('maps Đà Nẵng and Bắc Ninh to canonical v2 province names', () => {
    expect(
      extractProvinceAndWardFromLegacyAddress(
        '10 Nguyễn Văn Linh, Đà Nẵng',
        SAMPLE_AREAS,
      ),
    ).toEqual({
      provinceName: 'Thành phố Đà Nẵng',
      wardName: null,
    });

    expect(
      extractProvinceAndWardFromLegacyAddress(
        '25 Trần Hưng Đạo, Bắc Ninh',
        SAMPLE_AREAS,
      ),
    ).toEqual({
      provinceName: 'Tỉnh Bắc Ninh',
      wardName: null,
    });
  });

  it('returns null fields without crashing on invalid or placeholder addresses', () => {
    expect(
      extractProvinceAndWardFromLegacyAddress('Chưa cập nhật địa chỉ', SAMPLE_AREAS),
    ).toEqual({ provinceName: null, wardName: null });

    expect(
      extractProvinceAndWardFromLegacyAddress('ádasfsgdgerfadhasihd', SAMPLE_AREAS),
    ).toEqual({ provinceName: null, wardName: null });
  });
});
