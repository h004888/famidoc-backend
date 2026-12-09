import type { DoctorPriceGroup, FacilityTier } from '@prisma/client';
import {
  DOCTOR_GROUP_LABELS,
  FACILITY_TIER_LABELS,
} from '../pricing-policy/pricing-tiers';

/**
 * Breakdown phụ thu theo hạng CSYT + trình độ bác sĩ để hiển thị ở summary hợp đồng,
 * hoá đơn và email thông báo thanh toán. Chỉ đọc snapshot đã chốt, không đọc bảng giá hiện hành.
 */
export interface ContractPricingBreakdown {
  facilityTier: FacilityTier;
  doctorGroup: DoctorPriceGroup;
  facilityTierLabel: string;
  doctorGroupLabel: string;
  homeVisitPerVisitVnd: number;
  videoPerVisitVnd: number;
  homeVisits: number;
  videoConsultations: number;
  tierSurchargeTotalVnd: number;
}

export interface PricingBreakdownSnapshot {
  pricing?: {
    facilityTier?: FacilityTier | null;
    doctorGroup?: DoctorPriceGroup | null;
    doctorSurchargePerVisitVnd?: number | null;
    tierSurchargePerVideoVnd?: number | null;
    doctorSurchargeTotalVnd?: number | null;
  } | null;
  benefits?: {
    quotas?: {
      homeVisits?: number | null;
      videoConsultations?: number | null;
    } | null;
  } | null;
}

export function buildPricingBreakdown(
  snapshot: PricingBreakdownSnapshot | null | undefined,
): ContractPricingBreakdown | undefined {
  const pricing = snapshot?.pricing;
  if (!pricing?.facilityTier || !pricing.doctorGroup) return undefined;

  const homeVisits = snapshot?.benefits?.quotas?.homeVisits ?? 0;
  const videoConsultations =
    snapshot?.benefits?.quotas?.videoConsultations ?? 0;
  const homeVisitPerVisitVnd = pricing.doctorSurchargePerVisitVnd ?? 0;
  const videoPerVisitVnd = pricing.tierSurchargePerVideoVnd ?? 0;

  return {
    facilityTier: pricing.facilityTier,
    doctorGroup: pricing.doctorGroup,
    facilityTierLabel: FACILITY_TIER_LABELS[pricing.facilityTier],
    doctorGroupLabel: DOCTOR_GROUP_LABELS[pricing.doctorGroup],
    homeVisitPerVisitVnd,
    videoPerVisitVnd,
    homeVisits,
    videoConsultations,
    tierSurchargeTotalVnd:
      pricing.doctorSurchargeTotalVnd ??
      homeVisits * homeVisitPerVisitVnd +
        videoConsultations * videoPerVisitVnd,
  };
}
