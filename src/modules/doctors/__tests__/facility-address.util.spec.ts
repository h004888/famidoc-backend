import { VietnamAddressService } from '../../../core/services/vietnam-address.service';
import {
  composeFacilityFullAddress,
  facilityStreetAddress,
  resolveFacilityAddress,
} from '../utils/facility-address.util';

describe('facility-address.util', () => {
  const current = {
    address: '123 Giải Phóng, Phường Bạch Mai, Thành phố Hà Nội',
    provinceName: 'Thành phố Hà Nội',
    wardName: 'Phường Bạch Mai',
  };
  const addressService = {
    validateProvinceWard: jest.fn(),
  } as unknown as jest.Mocked<VietnamAddressService>;

  beforeEach(() => {
    addressService.validateProvinceWard.mockReset().mockResolvedValue(true);
  });

  it('tách và ghép lại phần số nhà, tên đường', () => {
    expect(facilityStreetAddress(current)).toBe('123 Giải Phóng');
    expect(
      composeFacilityFullAddress(
        current.address,
        current.wardName,
        current.provinceName,
      ),
    ).toBe(current.address);
  });

  it('không đổi gì về địa chỉ thì trả null', async () => {
    await expect(
      resolveFacilityAddress(addressService, {}, current),
    ).resolves.toBeNull();
    await expect(
      resolveFacilityAddress(
        addressService,
        { address: current.address },
        current,
      ),
    ).resolves.toBeNull();
  });

  it('đổi địa chỉ mà thiếu Tỉnh/Phường thì từ chối', async () => {
    await expect(
      resolveFacilityAddress(addressService, { address: '45 Lê Lợi' }, current),
    ).rejects.toThrow('Vui lòng chọn Tỉnh/Thành phố và Phường/Xã');
    await expect(
      resolveFacilityAddress(
        addressService,
        { provinceName: 'Thành phố Huế' },
        current,
      ),
    ).rejects.toThrow('Vui lòng chọn Phường/Xã');
  });

  it('từ chối Tỉnh/Phường ngoài danh mục hành chính', async () => {
    addressService.validateProvinceWard.mockResolvedValue(false);
    await expect(
      resolveFacilityAddress(
        addressService,
        { address: '45 Lê Lợi', provinceName: 'X', wardName: 'Y' },
        current,
      ),
    ).rejects.toThrow('không hợp lệ theo danh mục hành chính');
  });

  it('ghép địa chỉ đầy đủ mới, giữ số nhà cũ khi chỉ đổi khu vực', async () => {
    const area = {
      provinceName: 'Thành phố Huế',
      wardName: 'Phường Thuận Hóa',
    };
    await expect(
      resolveFacilityAddress(addressService, area, current),
    ).resolves.toEqual({
      ...area,
      address: '123 Giải Phóng, Phường Thuận Hóa, Thành phố Huế',
    });
  });
});
