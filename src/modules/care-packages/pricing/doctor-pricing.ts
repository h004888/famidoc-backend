import type { TierSurchargeSelection } from '../../pricing-policy/pricing-tiers';

/**
 * Tùy chọn báo giá. Phụ thu theo hạng CSYT + trình độ bác sĩ được backend tra từ chính sách
 * giá hiện hành (PricingPolicyService) rồi truyền vào đây; không bao giờ nhận đơn giá từ client.
 */
export interface QuoteOptions {
  tierSurcharge?: TierSurchargeSelection;
  extraHomeVisits?: number;
  videoConsultations?: number;
}
