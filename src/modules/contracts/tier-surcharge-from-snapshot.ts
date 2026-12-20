import {
  DOCTOR_GROUP_LABELS,
  type DoctorPriceGroup,
  FACILITY_TIER_LABELS,
  type FacilityTier,
} from '../pricing-policy/pricing-tiers';

/**
 * Dòng "Phụ thu theo hạng" in trên hợp đồng PDF/Documenso.
 * Dựng lại từ snapshot giá đã chốt lúc tạo hợp đồng (`pricing` + `benefits.quotas`),
 * không đọc bảng giá hiện hành để hợp đồng cũ giữ nguyên số tiền.
 */
export interface TierSurchargeFromSnapshot {
  facilityTierLabel: string;
  doctorGroupLabel: string;
  homeVisits: number;
  homeVisitPerVisitVnd: number;
  videoConsultations: number;
  videoPerVisitVnd: number;
  totalVnd: number;
}

export interface TierLabelMaps {
  facilityLabels?: Record<string, string>;
  groupLabels?: Record<string, string>;
}

export interface SnapshotPricingLike {
  facilityTier?: FacilityTier | null;
  doctorGroup?: DoctorPriceGroup | null;
  facilityTierLabel?: string | null;
  doctorGroupLabel?: string | null;
  doctorSurchargePerVisitVnd?: number | null;
  tierSurchargePerVideoVnd?: number | null;
  doctorSurchargeTotalVnd?: number | null;
}

export interface SnapshotBenefitsLike {
  quotas?: {
    homeVisits?: number | null;
    videoConsultations?: number | null;
  } | null;
}

export function buildTierSurchargeFromSnapshot(
  pricing: SnapshotPricingLike | null | undefined,
  benefits: SnapshotBenefitsLike | null | undefined,
  labelMaps?: TierLabelMaps,
): TierSurchargeFromSnapshot | undefined {
  if (!pricing?.facilityTier || !pricing.doctorGroup) return undefined;

  const homeVisits = benefits?.quotas?.homeVisits ?? 0;
  const videoConsultations = benefits?.quotas?.videoConsultations ?? 0;
  const homeVisitPerVisitVnd = pricing.doctorSurchargePerVisitVnd ?? 0;
  const videoPerVisitVnd = pricing.tierSurchargePerVideoVnd ?? 0;
  const totalVnd =
    pricing.doctorSurchargeTotalVnd ??
    homeVisits * homeVisitPerVisitVnd +
      videoConsultations * videoPerVisitVnd;

  return {
    facilityTierLabel:
      pricing.facilityTierLabel ||
      labelMaps?.facilityLabels?.[pricing.facilityTier] ||
      FACILITY_TIER_LABELS[pricing.facilityTier] ||
      pricing.facilityTier,
    doctorGroupLabel:
      pricing.doctorGroupLabel ||
      labelMaps?.groupLabels?.[pricing.doctorGroup] ||
      DOCTOR_GROUP_LABELS[pricing.doctorGroup] ||
      pricing.doctorGroup,
    homeVisits,
    homeVisitPerVisitVnd,
    videoConsultations,
    videoPerVisitVnd,
    totalVnd,
  };
}
