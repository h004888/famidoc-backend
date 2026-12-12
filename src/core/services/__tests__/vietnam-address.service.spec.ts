import { VietnamAddressService } from '../vietnam-address.service';

describe('VietnamAddressService', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    jest.restoreAllMocks();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('fetches provinces v2 areas, sorts in Vietnamese, and caches for 24h', async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => [
        {
          name: 'Tỉnh Bắc Ninh',
          wards: [{ name: 'Phường Vũ Ninh' }, { name: 'Phường Kinh Bắc' }],
        },
        {
          name: 'Thành phố Hà Nội',
          wards: [{ name: 'Phường Hoàn Kiếm' }, { name: 'Phường Ba Đình' }],
        },
      ],
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    const service = new VietnamAddressService();
    const first = await service.getAreas();
    const second = await service.getAreas();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(first).toEqual([
      {
        city: 'Thành phố Hà Nội',
        districts: ['Phường Ba Đình', 'Phường Hoàn Kiếm'],
      },
      {
        city: 'Tỉnh Bắc Ninh',
        districts: ['Phường Kinh Bắc', 'Phường Vũ Ninh'],
      },
    ]);
    expect(second).toEqual(first);
  });

  it('falls back to static vietnam-provinces-fallback.json when external API fails', async () => {
    global.fetch = jest.fn().mockRejectedValue(new Error('Network down')) as unknown as typeof fetch;

    const service = new VietnamAddressService();
    const areas = await service.getAreas();

    expect(Array.isArray(areas)).toBe(true);
    expect(areas.length).toBeGreaterThan(0);
    expect(areas.some((a) => a.city.includes('Hà Nội'))).toBe(true);
  });

  it('validates province and ward pairs strictly', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => [
        {
          name: 'Thành phố Hà Nội',
          wards: [{ name: 'Phường Ba Đình' }, { name: 'Phường Đồng Tâm' }],
        },
      ],
    }) as unknown as typeof fetch;

    const service = new VietnamAddressService();

    expect(await service.validateProvinceWard('Thành phố Hà Nội', 'Phường Ba Đình')).toBe(true);
    expect(await service.validateProvinceWard('Tỉnh Không Tồn Tại', 'Phường Ba Đình')).toBe(false);
    expect(await service.validateProvinceWard('Thành phố Hà Nội', 'Phường Sai')).toBe(false);
  });

  it('normalizes city labels and builds comprehensive city search variants', () => {
    const service = new VietnamAddressService();

    expect(service.normalizeCityLabel('Thành phố Hà Nội')).toBe('Hà Nội');
    expect(service.normalizeCityLabel('Thành phố Hồ Chí Minh')).toBe('Hồ Chí Minh');
    expect(service.normalizeCityLabel('Tỉnh Bắc Ninh')).toBe('Bắc Ninh');

    const hcmVariants = service.buildCitySearchVariants('Thành phố Hồ Chí Minh');
    expect(hcmVariants).toEqual(
      expect.arrayContaining([
        'Thành phố Hồ Chí Minh',
        'TP. Hồ Chí Minh',
        'Hồ Chí Minh',
        'Ho Chi Minh',
        'TP.HCM',
        'TPHCM',
        'TP HCM',
      ]),
    );

    const bnVariants = service.buildCitySearchVariants('Tỉnh Bắc Ninh');
    expect(bnVariants).toEqual(expect.arrayContaining(['Tỉnh Bắc Ninh', 'Bắc Ninh']));
  });
});
