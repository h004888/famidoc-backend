import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import {
  normalizeCityLabel,
  VietnamAddressService,
  type VietnamAdminArea,
} from '../src/core/services/vietnam-address.service';

export interface ExtractedFacilityLocation {
  provinceName: string | null;
  wardName: string | null;
}

/**
 * Bóc tách tỉnh/thành phố và xã/phường từ chuỗi địa chỉ tự do cũ của CSYT.
 */
export function extractProvinceAndWardFromLegacyAddress(
  legacyAddress: string | null | undefined,
  areas: VietnamAdminArea[],
): ExtractedFacilityLocation {
  const raw = (legacyAddress ?? '').trim();
  if (!raw || raw.length < 3 || raw === 'Chưa cập nhật địa chỉ') {
    return { provinceName: null, wardName: null };
  }

  const parts = raw
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);

  let matchedArea: VietnamAdminArea | undefined;

  for (let i = parts.length - 1; i >= 0; i -= 1) {
    const partNorm = normalizeCityLabel(parts[i]!).toLowerCase();
    matchedArea = areas.find(
      (a) =>
        a.city.toLowerCase() === parts[i]!.toLowerCase() ||
        normalizeCityLabel(a.city).toLowerCase() === partNorm,
    );
    if (matchedArea) break;
  }

  if (!matchedArea) {
    const rawLower = raw.toLowerCase();
    if (
      /(?:^|[\s,])(hanoi|ha noi|gia lâm|tân xã)(?:$|[\s,])/i.test(rawLower)
    ) {
      matchedArea = areas.find((a) => a.city === 'Thành phố Hà Nội');
    } else {
      matchedArea = areas.find((a) => {
        const shortCity = normalizeCityLabel(a.city).toLowerCase();
        return (
          rawLower.includes(a.city.toLowerCase()) ||
          (shortCity.length >= 4 && rawLower.includes(shortCity))
        );
      });
    }
  }

  if (!matchedArea) {
    return { provinceName: null, wardName: null };
  }

  let matchedWard: string | null = null;
  for (const part of parts) {
    const found = matchedArea.districts.find(
      (w) => w.toLowerCase() === part.toLowerCase(),
    );
    if (found) {
      matchedWard = found;
      break;
    }
  }

  return {
    provinceName: matchedArea.city,
    wardName: matchedWard,
  };
}

export async function backfillFacilityAddresses(options?: {
  dryRun?: boolean;
}) {
  const dryRun = options?.dryRun ?? false;
  const prisma = new PrismaClient();
  const addressService = new VietnamAddressService();

  try {
    const areas = await addressService.getAreas();
    const facilities = await prisma.healthcareFacility.findMany({
      select: {
        id: true,
        facilityName: true,
        address: true,
        provinceName: true,
        wardName: true,
      },
    });

    let updated = 0;
    const unresolved: Array<{ id: string; facilityName: string; address: string }> = [];

    for (const fac of facilities) {
      if (fac.provinceName && fac.wardName) continue;
      const extracted = extractProvinceAndWardFromLegacyAddress(
        fac.address,
        areas,
      );
      if (!extracted.provinceName) {
        unresolved.push({
          id: fac.id,
          facilityName: fac.facilityName,
          address: fac.address,
        });
        continue;
      }

      if (!dryRun) {
        await prisma.healthcareFacility.update({
          where: { id: fac.id },
          data: {
            provinceName: fac.provinceName ?? extracted.provinceName,
            wardName: fac.wardName ?? extracted.wardName,
          },
        });
      }
      updated += 1;
    }

    return {
      total: facilities.length,
      updated,
      unresolved,
    };
  } finally {
    await prisma.$disconnect();
  }
}

if (
  typeof process !== 'undefined' &&
  process.argv[1]?.includes('backfill-facility-address')
) {
  const dryRun = process.argv.includes('--dry-run');
  void backfillFacilityAddresses({ dryRun }).then((res) => {
    console.log(
      `[backfill-facility-address] dryRun=${dryRun} total=${res.total} updated=${res.updated} unresolved=${res.unresolved.length}`,
    );
    if (res.unresolved.length > 0) {
      console.log('Unresolved:', JSON.stringify(res.unresolved, null, 2));
    }
  });
}
