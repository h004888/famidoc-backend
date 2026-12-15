import { Injectable, Logger } from '@nestjs/common';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const PROVINCES_V2_URL = 'https://provinces.open-api.vn/api/v2/?depth=2';
export const PROVINCES_V2_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

export interface VietnamAdminArea {
  city: string;
  districts: string[];
}

interface ProvinceV2Ward {
  name?: string;
}

interface ProvinceV2Item {
  name?: string;
  wards?: ProvinceV2Ward[];
}

/**
 * Chuẩn hóa tên tỉnh/thành phố về dạng ngắn gọn không tiền tố hành chính.
 */
export function normalizeCityLabel(raw: string): string {
  const cleaned = raw.trim();
  if (
    /^(tp\.?\s*hcm|hcm|tp\.?\s*hồ chí minh|thành phố hồ chí minh|hồ chí minh)$/i.test(
      cleaned,
    )
  ) {
    return 'Hồ Chí Minh';
  }
  if (/^(hn|hà nội|tp\.?\s*hà nội|thành phố hà nội)$/i.test(cleaned)) {
    return 'Hà Nội';
  }
  if (/^(đn|đà nẵng|tp\.?\s*đà nẵng|thành phố đà nẵng)$/i.test(cleaned)) {
    return 'Đà Nẵng';
  }
  return cleaned.replace(/^(thành phố|tỉnh|tp\.?)\s+/i, '').trim();
}

/**
 * Tạo tập biến thể tên tỉnh/thành phố để truy vấn khớp cả cột provinceName chuẩn lẫn address tự do cũ.
 */
export function buildCitySearchVariants(rawCity: string): string[] {
  const trimmed = rawCity.trim();
  if (!trimmed) return [];

  const normalized = normalizeCityLabel(trimmed);
  const variants = new Set<string>([trimmed, normalized]);

  const lowerNorm = normalized.toLowerCase();
  if (lowerNorm === 'hà nội') {
    ['Thành phố Hà Nội', 'TP. Hà Nội', 'Hà Nội', 'Ha Noi', 'Hanoi'].forEach(
      (v) => variants.add(v),
    );
  } else if (lowerNorm === 'hồ chí minh') {
    [
      'Thành phố Hồ Chí Minh',
      'TP. Hồ Chí Minh',
      'Hồ Chí Minh',
      'Ho Chi Minh',
      'TP.HCM',
      'TPHCM',
      'TP HCM',
    ].forEach((v) => variants.add(v));
  } else if (lowerNorm === 'đà nẵng') {
    ['Thành phố Đà Nẵng', 'TP. Đà Nẵng', 'Đà Nẵng', 'Da Nang'].forEach((v) =>
      variants.add(v),
    );
  } else if (lowerNorm === 'cà mau') {
    ['Tỉnh Cà Mau', 'Cà Mau', 'Ca Mau'].forEach((v) => variants.add(v));
  }

  return Array.from(variants).filter(Boolean);
}

let cachedFallbackAreas: VietnamAdminArea[] | null = null;

export function loadFallbackAreas(): VietnamAdminArea[] {
  if (cachedFallbackAreas) return cachedFallbackAreas;

  const candidates = [
    join(__dirname, 'data', 'vietnam-provinces-fallback.json'),
    join(
      process.cwd(),
      'src',
      'core',
      'services',
      'data',
      'vietnam-provinces-fallback.json',
    ),
    join(
      process.cwd(),
      'famidoc-backend',
      'src',
      'core',
      'services',
      'data',
      'vietnam-provinces-fallback.json',
    ),
  ];

  for (const filePath of candidates) {
    if (existsSync(filePath)) {
      const parsed = JSON.parse(
        readFileSync(filePath, 'utf-8'),
      ) as VietnamAdminArea[];
      if (Array.isArray(parsed) && parsed.length > 0) {
        cachedFallbackAreas = parsed;
        return parsed;
      }
    }
  }

  return [];
}

@Injectable()
export class VietnamAddressService {
  private readonly logger = new Logger(VietnamAddressService.name);
  private provincesV2Cache: {
    expiresAt: number;
    areas: VietnamAdminArea[];
  } | null = null;

  async getAreas(): Promise<VietnamAdminArea[]> {
    if (this.provincesV2Cache && this.provincesV2Cache.expiresAt > Date.now()) {
      return this.provincesV2Cache.areas;
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    timeout.unref?.();
    try {
      const response = await fetch(PROVINCES_V2_URL, {
        signal: controller.signal,
      });
      if (!response.ok) {
        return loadFallbackAreas();
      }
      const payload = (await response.json()) as ProvinceV2Item[];
      if (!Array.isArray(payload) || payload.length === 0) {
        return loadFallbackAreas();
      }

      const areas: VietnamAdminArea[] = payload
        .filter((item): item is ProvinceV2Item & { name: string } =>
          Boolean(item?.name?.trim()),
        )
        .map((item) => ({
          city: item.name.trim(),
          districts: Array.isArray(item.wards)
            ? item.wards
                .map((w) => w?.name?.trim())
                .filter((name): name is string => Boolean(name))
                .sort((a, b) => a.localeCompare(b, 'vi'))
            : [],
        }))
        .sort((a, b) => a.city.localeCompare(b.city, 'vi'));

      if (areas.length === 0) {
        return loadFallbackAreas();
      }

      this.provincesV2Cache = {
        expiresAt: Date.now() + PROVINCES_V2_CACHE_TTL_MS,
        areas,
      };
      return areas;
    } catch (err) {
      this.logger.warn(
        `Không thể tải danh mục hành chính v2 từ provinces.open-api.vn, dùng fallback tĩnh: ${(err as Error)?.message ?? err}`,
      );
      return loadFallbackAreas();
    } finally {
      clearTimeout(timeout);
    }
  }

  async validateProvinceWard(
    provinceName: string,
    wardName: string,
  ): Promise<boolean> {
    const cleanProvince = provinceName.trim();
    const cleanWard = wardName.trim();
    if (!cleanProvince || !cleanWard) return false;

    const areas = await this.getAreas();
    const matchedProvince = areas.find(
      (a) => a.city.toLowerCase() === cleanProvince.toLowerCase(),
    );
    if (!matchedProvince) return false;

    return matchedProvince.districts.some(
      (w) => w.toLowerCase() === cleanWard.toLowerCase(),
    );
  }

  normalizeCityLabel(raw: string): string {
    return normalizeCityLabel(raw);
  }

  buildCitySearchVariants(rawCity: string): string[] {
    return buildCitySearchVariants(rawCity);
  }
}
