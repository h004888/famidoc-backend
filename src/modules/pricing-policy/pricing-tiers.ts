import { DoctorDegree, DoctorPriceGroup, FacilityTier } from '@prisma/client';

/**
 * Quy tắc thuần (không I/O) cho giá theo hạng CSYT và trình độ bác sĩ.
 * - Hạng CSYT: gia đình chọn đúng một loại; hạng chỉ có hiệu lực khi Admin đã xác nhận.
 * - Trình độ: gia đình chọn mức tối thiểu; bác sĩ ở nhóm cao hơn vẫn đạt.
 *   Trình độ trên mức BS chỉ được tính khi bác sĩ có văn bằng (DEGREE) đã được duyệt.
 */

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

export const FACILITY_TIER_LABELS: Record<FacilityTier, string> = {
  STANDARD_CLINIC: 'Phòng khám thông thường',
  PREMIUM_PRIVATE: 'Phòng khám tư nhân cao cấp',
  PROVINCIAL: 'CSYT tuyến tỉnh/huyện',
  CENTRAL: 'CSYT tuyến trung ương',
};

export const DOCTOR_GROUP_LABELS: Record<DoctorPriceGroup, string> = {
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

export function groupRank(group: DoctorPriceGroup): number {
  return DOCTOR_PRICE_GROUPS.indexOf(group);
}

/** Các trình độ đạt tối thiểu nhóm `group` (dùng để lọc khi ghép bác sĩ). */
export function degreesAtLeast(group: DoctorPriceGroup): DoctorDegree[] {
  const min = groupRank(group);
  return (Object.keys(DEGREE_GROUP) as DoctorDegree[]).filter(
    (d) => groupRank(DEGREE_GROUP[d]) >= min,
  );
}

export interface FacilityTierSource {
  facilityTier?: FacilityTier | null;
  facilityTierVerifiedAt?: Date | string | null;
}

/** Hạng CSYT có hiệu lực tính giá: chưa được Admin xác nhận thì coi là phòng khám thông thường. */
export function effectiveFacilityTier(
  facility: FacilityTierSource | null | undefined,
): FacilityTier {
  if (!facility?.facilityTier) return FacilityTier.STANDARD_CLINIC;
  if (facility.facilityTier === FacilityTier.STANDARD_CLINIC) {
    return FacilityTier.STANDARD_CLINIC;
  }
  return facility.facilityTierVerifiedAt
    ? facility.facilityTier
    : FacilityTier.STANDARD_CLINIC;
}

export interface DoctorGroupSource {
  doctorDegree?: DoctorDegree | null;
  /** true khi bác sĩ có ít nhất một văn bằng DEGREE đã được nền tảng duyệt. */
  degreeVerified?: boolean;
}

/** Nhóm giá có hiệu lực của bác sĩ: trình độ chưa có văn bằng được duyệt thì tính mức BS. */
export function effectiveDoctorGroup(
  doctor: DoctorGroupSource | null | undefined,
): DoctorPriceGroup {
  if (!doctor?.doctorDegree) return DoctorPriceGroup.BASIC;
  const group = DEGREE_GROUP[doctor.doctorDegree];
  if (group === DoctorPriceGroup.BASIC) return group;
  return doctor.degreeVerified ? group : DoctorPriceGroup.BASIC;
}

/**
 * Chuyển học hàm/học vị nhập tự do (VD "PGS.TS.BS", "BS.CKII", "ThS.BS") sang trình độ chuẩn.
 * Ưu tiên mức cao nhất xuất hiện trong chuỗi; chuỗi rỗng trả về null.
 */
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

export type FacilityTierSurcharges = Record<FacilityTier, SurchargeRate>;
export type DoctorGroupSurcharges = Record<DoctorPriceGroup, SurchargeRate>;

export interface PricingPolicySnapshot {
  /** 0 = chưa có chính sách nào được lưu (mọi phụ thu = 0). */
  version: number;
  facilityTierSurcharges: FacilityTierSurcharges;
  doctorGroupSurcharges: DoctorGroupSurcharges;
  note: string | null;
  createdAt: string | null;
}

/** Một dòng phụ thu theo hạng CSYT, nạp từ bảng facility_tiers. */
export interface PricingFacilityTierOption {
  tier: FacilityTier;
  label: string;
  /** Tên các hạng catalog đang hoạt động gộp về tier này. */
  items: string[];
}

/** Một dòng phụ thu theo nhóm trình độ bác sĩ, nạp từ enum DoctorPriceGroup. */
export interface PricingDoctorGroupOption {
  group: DoctorPriceGroup;
  label: string;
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
    ) as FacilityTierSurcharges,
    doctorGroupSurcharges: Object.fromEntries(
      DOCTOR_PRICE_GROUPS.map((g) => [g, { ...ZERO }]),
    ) as DoctorGroupSurcharges,
    note: null,
    createdAt: null,
  };
}

/** Phụ thu mỗi lượt = phụ thu hạng CSYT + phụ thu nhóm bác sĩ. */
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

/** Hạng có hiệu lực của bác sĩ từ dữ liệu Prisma (cần doctorDegree, facility.facilityTier*, credentials). */
export function doctorPricingTierView(doc: {
  doctorDegree?: DoctorDegree | null;
  facility?: FacilityTierSource | null;
  credentials?: Array<{ credentialType: string; platformApproved: boolean }>;
}) {
  const facilityTier = effectiveFacilityTier(doc.facility);
  const doctorGroup = effectiveDoctorGroup({
    doctorDegree: doc.doctorDegree ?? null,
    degreeVerified: (doc.credentials ?? []).some(
      (c) => c.credentialType === 'DEGREE' && c.platformApproved,
    ),
  });
  return {
    doctorDegree: doc.doctorDegree ?? null,
    facilityTier,
    facilityTierLabel: FACILITY_TIER_LABELS[facilityTier],
    doctorGroup,
    doctorGroupLabel: DOCTOR_GROUP_LABELS[doctorGroup],
  };
}
