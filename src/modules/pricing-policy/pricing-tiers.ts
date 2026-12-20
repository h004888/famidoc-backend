import { DoctorDegree } from '@prisma/client';

/**
 * Dynamic tier/group codes stored in DB (`facility_pricing_tiers` & `doctor_pricing_groups`).
 * Default constants below are kept as fallback keys/labels for legacy records and tests.
 */
export type FacilityTier = string;
export type DoctorPriceGroup = string;

export const FacilityTier = {
  STANDARD_CLINIC: 'STANDARD_CLINIC',
  PREMIUM_PRIVATE: 'PREMIUM_PRIVATE',
  PROVINCIAL: 'PROVINCIAL',
  CENTRAL: 'CENTRAL',
} as const;

export const DoctorPriceGroup = {
  BASIC: 'BASIC',
  GROUP_1: 'GROUP_1',
  GROUP_2: 'GROUP_2',
  GROUP_3: 'GROUP_3',
} as const;

export const DEFAULT_BASE_FACILITY_TIER = 'STANDARD_CLINIC';
export const DEFAULT_BASE_DOCTOR_GROUP = 'BASIC';

export const FACILITY_TIERS: FacilityTier[] = [
  FacilityTier.STANDARD_CLINIC,
  FacilityTier.PREMIUM_PRIVATE,
  FacilityTier.PROVINCIAL,
  FacilityTier.CENTRAL,
];

export const DOCTOR_PRICE_GROUPS: DoctorPriceGroup[] = [
  DoctorPriceGroup.BASIC,
  DoctorPriceGroup.GROUP_1,
  DoctorPriceGroup.GROUP_2,
  DoctorPriceGroup.GROUP_3,
];

export const FACILITY_TIER_LABELS: Record<string, string> = {
  STANDARD_CLINIC: 'Phòng khám thông thường',
  PREMIUM_PRIVATE: 'Phòng khám tư nhân cao cấp',
  PROVINCIAL: 'CSYT tuyến tỉnh/huyện',
  CENTRAL: 'CSYT tuyến trung ương',
};

export const DOCTOR_GROUP_LABELS: Record<string, string> = {
  BASIC: 'Bác sĩ đa khoa (BS)',
  GROUP_1: 'ThS / CKI / BS nội trú',
  GROUP_2: 'CKII / Tiến sĩ',
  GROUP_3: 'PGS / GS',
};

export const DOCTOR_DEGREE_LABELS: Record<DoctorDegree, string> = {
  BS: 'BS',
  BSNT: 'BSNT',
  THS: 'ThS.BS',
  CKI: 'BS.CKI',
  CKII: 'BS.CKII',
  TS: 'TS.BS',
  PGS: 'PGS.TS.BS',
  GS: 'GS.TS.BS',
};

export const DEGREE_GROUP: Record<DoctorDegree, DoctorPriceGroup> = {
  BS: DoctorPriceGroup.BASIC,
  BSNT: DoctorPriceGroup.GROUP_1,
  THS: DoctorPriceGroup.GROUP_1,
  CKI: DoctorPriceGroup.GROUP_1,
  CKII: DoctorPriceGroup.GROUP_2,
  TS: DoctorPriceGroup.GROUP_2,
  PGS: DoctorPriceGroup.GROUP_3,
  GS: DoctorPriceGroup.GROUP_3,
};

export function groupRank(
  group: DoctorPriceGroup,
  rankMap?: Record<string, number>,
): number {
  if (rankMap && typeof rankMap[group] === 'number') {
    return rankMap[group];
  }
  const idx = DOCTOR_PRICE_GROUPS.indexOf(group);
  return idx >= 0 ? idx + 1 : 0;
}

/** Các trình độ đạt tối thiểu nhóm `group` (dùng làm fallback khi chưa có bảng catalog). */
export function degreesAtLeast(
  group: DoctorPriceGroup,
  rankMap?: Record<string, number>,
): DoctorDegree[] {
  const min = groupRank(group, rankMap);
  return (Object.keys(DEGREE_GROUP) as DoctorDegree[]).filter(
    (d) => groupRank(DEGREE_GROUP[d], rankMap) >= min,
  );
}

export interface FacilityTierSource {
  facilityTier?: FacilityTier | null;
  facilityTierVerifiedAt?: Date | string | null;
}

/** Hạng CSYT có hiệu lực tính giá: chưa được Admin xác nhận thì coi là mức cơ bản. */
export function effectiveFacilityTier(
  facility: FacilityTierSource | null | undefined,
  baseTier: FacilityTier = DEFAULT_BASE_FACILITY_TIER,
): FacilityTier {
  if (!facility?.facilityTier) return baseTier;
  if (facility.facilityTier === baseTier) return baseTier;
  return facility.facilityTierVerifiedAt ? facility.facilityTier : baseTier;
}

export interface DoctorGroupSource {
  doctorDegree?: DoctorDegree | null;
  /** Nhóm giá đã giải mã từ degreeCatalog / academicTitleCatalog (ưu tiên hơn enum). */
  resolvedPriceGroup?: DoctorPriceGroup | null;
  /** true khi bác sĩ có ít nhất một văn bằng DEGREE đã được nền tảng duyệt. */
  degreeVerified?: boolean;
}

/** Nhóm giá có hiệu lực của bác sĩ: trình độ chưa có văn bằng được duyệt thì tính mức cơ bản. */
export function effectiveDoctorGroup(
  doctor: DoctorGroupSource | null | undefined,
  baseGroup: DoctorPriceGroup = DEFAULT_BASE_DOCTOR_GROUP,
): DoctorPriceGroup {
  if (!doctor) return baseGroup;
  const group =
    doctor.resolvedPriceGroup ??
    (doctor.doctorDegree ? DEGREE_GROUP[doctor.doctorDegree] : null);
  if (!group || group === baseGroup) return baseGroup;
  return doctor.degreeVerified ? group : baseGroup;
}

export function parseDoctorDegree(
  title: string | null | undefined,
): DoctorDegree | null {
  const raw = (title ?? '').trim();
  if (!raw) return null;
  if ((Object.keys(DEGREE_GROUP) as string[]).includes(raw.toUpperCase())) {
    return raw.toUpperCase() as DoctorDegree;
  }
  const v = raw
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/đ/gi, 'd')
    .toUpperCase();
  if (/(^|[^A-Z])P\.?\s?GS|PHO GIAO SU/.test(v)) return DoctorDegree.PGS;
  if (/(^|[^A-Z])GS|GIAO SU/.test(v)) return DoctorDegree.GS;
  if (/(^|[^A-Z])TS|TIEN SI/.test(v)) return DoctorDegree.TS;
  if (/CK\s?(II|2)|CHUYEN KHOA (II|2)/.test(v)) return DoctorDegree.CKII;
  if (/CK\s?(I|1)|CHUYEN KHOA (I|1)/.test(v)) return DoctorDegree.CKI;
  if (/THS|THAC SI/.test(v)) return DoctorDegree.THS;
  if (/BSNT|NOI TRU/.test(v)) return DoctorDegree.BSNT;
  return DoctorDegree.BS;
}

export interface SurchargeRate {
  homeVisitVnd: number;
  videoVnd: number;
}

export type FacilityTierSurcharges = Record<string, SurchargeRate>;
export type DoctorGroupSurcharges = Record<string, SurchargeRate>;

export interface PricingPolicySnapshot {
  version: number;
  facilityTierSurcharges: FacilityTierSurcharges;
  doctorGroupSurcharges: DoctorGroupSurcharges;
  note: string | null;
  createdAt: string | null;
}

export interface PricingFacilityTierOption {
  tier: FacilityTier;
  label: string;
  isBase?: boolean;
  sortOrder?: number;
  items: string[];
}

export interface PricingDoctorGroupOption {
  group: DoctorPriceGroup;
  label: string;
  rankOrder?: number;
  isBase?: boolean;
  sortOrder?: number;
  items?: string[];
}

export interface PricingOptions {
  facilityTiers: PricingFacilityTierOption[];
  doctorGroups: PricingDoctorGroupOption[];
}

const ZERO: SurchargeRate = { homeVisitVnd: 0, videoVnd: 0 };

export function emptyPricingPolicy(): PricingPolicySnapshot {
  return {
    version: 0,
    facilityTierSurcharges: Object.fromEntries(
      FACILITY_TIERS.map((t) => [t, { ...ZERO }]),
    ),
    doctorGroupSurcharges: Object.fromEntries(
      DOCTOR_PRICE_GROUPS.map((g) => [g, { ...ZERO }]),
    ),
    note: null,
    createdAt: null,
  };
}

export interface TierSurchargeSelection {
  facilityTier: FacilityTier;
  doctorGroup: DoctorPriceGroup;
  homeVisitVnd: number;
  videoVnd: number;
  policyVersion: number;
}

export function resolveTierSurcharge(
  policy: PricingPolicySnapshot,
  facilityTier: FacilityTier,
  doctorGroup: DoctorPriceGroup,
): TierSurchargeSelection {
  const f = policy.facilityTierSurcharges[facilityTier] ?? ZERO;
  const d = policy.doctorGroupSurcharges[doctorGroup] ?? ZERO;
  return {
    facilityTier,
    doctorGroup,
    homeVisitVnd: f.homeVisitVnd + d.homeVisitVnd,
    videoVnd: f.videoVnd + d.videoVnd,
    policyVersion: policy.version,
  };
}

export function doctorPricingTierView(doc: {
  doctorDegree?: DoctorDegree | null;
  resolvedPriceGroup?: DoctorPriceGroup | null;
  facility?: FacilityTierSource | null;
  credentials?: Array<{ credentialType: string; platformApproved: boolean }>;
}) {
  const facilityTier = effectiveFacilityTier(doc.facility);
  const doctorGroup = effectiveDoctorGroup({
    doctorDegree: doc.doctorDegree ?? null,
    resolvedPriceGroup: doc.resolvedPriceGroup ?? null,
    degreeVerified: (doc.credentials ?? []).some(
      (c) => c.credentialType === 'DEGREE' && c.platformApproved,
    ),
  });
  return {
    doctorDegree: doc.doctorDegree ?? null,
    facilityTier,
    facilityTierLabel: FACILITY_TIER_LABELS[facilityTier] ?? facilityTier,
    doctorGroup,
    doctorGroupLabel: DOCTOR_GROUP_LABELS[doctorGroup] ?? doctorGroup,
  };
}
