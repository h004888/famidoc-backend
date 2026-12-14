import { todayInVietnam } from '../../../core/business/business-helpers';
import { calculateRevenueShares } from './revenue-sharing';

const dayMs = 86_400_000;
const avgDaysPerMonth = 30.4375;

export const EQUAL_MONTHLY_RECOGNITION_BASIS = 'EQUAL_MONTHLY';

export interface ServiceInvoice {
  settlementItems?: {
    recognitionYear: number | null;
    recognitionMonth: number | null;
    recognitionBasis: string;
    grossAmount: unknown;
    vatAmount: unknown;
    netAmount: unknown;
    platformFeeAmount: unknown;
    facilityShareAmount: unknown;
    serviceFrom: Date | null;
    serviceUntil: Date | null;
  }[];
  totalPayable: unknown;
  // Hoa hồng nền tảng (%) theo hợp đồng B2B của cơ sở; bỏ trống thì dùng mặc định 15%.
  platformRatePercent?: number;
  paidAt: Date | null;
  addendumId: string | null;
  addendum?: { activatedAt: Date | null } | null;
  contract: {
    startDate: Date;
    endDate: Date;
    terminatedAt: Date | null;
    servicePackage?: { durationMonths?: number | null } | null;
  } | null;
}

function getMonthIndex(utcDate: Date): number {
  return utcDate.getUTCFullYear() * 12 + (utcDate.getUTCMonth() + 1);
}

/**
 * Chốt 15% phí nền tảng / 85% quỹ CSYT ngay khi thu tiền, sau đó chia đều thành N kỳ bằng nhau.
 * Phần dư làm tròn (1-2 đồng nếu có) được dồn vào kỳ cuối (installmentNumber === totalInstallments)
 * để tổng tất cả các kỳ luôn khớp tuyệt đối 100% với số tiền gốc.
 */
export function allocateEqualMonthlyInstallment(
  totalAmountVnd: number,
  installmentNumber: number,
  totalInstallments: number,
  platformRatePercent?: number,
) {
  if (
    !Number.isSafeInteger(totalAmountVnd) ||
    totalAmountVnd < 0 ||
    !Number.isInteger(totalInstallments) ||
    totalInstallments < 1 ||
    !Number.isInteger(installmentNumber) ||
    installmentNumber < 1 ||
    installmentNumber > totalInstallments
  ) {
    return null;
  }

  const upfront = calculateRevenueShares(
    totalAmountVnd,
    0,
    platformRatePercent,
  );
  if (upfront.grossVnd === 0) return null;

  const basePlatformFee = Math.floor(
    upfront.platformFeeVnd / totalInstallments,
  );
  const baseFacilityShare = Math.floor(
    upfront.facilityShareVnd / totalInstallments,
  );
  const isFinal = installmentNumber === totalInstallments;

  const platformFeeVnd = isFinal
    ? upfront.platformFeeVnd - basePlatformFee * (totalInstallments - 1)
    : basePlatformFee;
  const facilityShareVnd = isFinal
    ? upfront.facilityShareVnd - baseFacilityShare * (totalInstallments - 1)
    : baseFacilityShare;
  const grossVnd = platformFeeVnd + facilityShareVnd;
  if (grossVnd <= 0) return null;

  const disbursedFacilitySoFar = isFinal
    ? upfront.facilityShareVnd
    : baseFacilityShare * installmentNumber;

  return {
    grossVnd,
    vatVnd: 0,
    netVnd: grossVnd,
    platformFeeVnd,
    facilityShareVnd,
    installmentNumber,
    totalInstallments,
    totalPlatformFeeVnd: upfront.platformFeeVnd,
    totalFacilityPoolVnd: upfront.facilityShareVnd,
    remainingFacilityPoolVnd: Math.max(
      0,
      upfront.facilityShareVnd - disbursedFacilitySoFar,
    ),
  };
}

/**
 * Tính số tiền quyết toán cho một hóa đơn trong kỳ tháng `period`:
 * - Chốt 15% / 85% ngay khi hóa đơn đã thanh toán (PAID).
 * - Gói mua bất kỳ ngày nào trong Tháng M -> Kỳ 1 thuộc báo cáo Tháng M (chốt ngày 22 và chi trả ngày 25 Tháng M+1),
 *   rồi chia đều N kỳ liên tiếp theo số tháng của gói.
 * - Nếu hợp đồng bị chấm dứt (terminatedAt), dừng ngay các kỳ từ tháng chấm dứt trở đi để tránh thâm hụt.
 */
export function calculateMonthlyInvoiceShares(
  invoice: ServiceInvoice,
  period: { start: Date; end: Date },
  now = new Date(),
) {
  const last = new Date(period.end.getTime() + 7 * 3_600_000 - 1);
  const targetYear = last.getUTCFullYear();
  const targetMonth = last.getUTCMonth() + 1;

  const saved = invoice.settlementItems?.find(
    (i) =>
      i.recognitionYear === targetYear && i.recognitionMonth === targetMonth,
  );
  // Báo cáo kỳ đã lập dùng số chốt trong bảng kê, không tính lại theo dữ liệu hợp đồng đã đổi sau đó.
  if (saved)
    return {
      grossVnd: Number(saved.grossAmount),
      vatVnd: Number(saved.vatAmount),
      netVnd: Number(saved.netAmount),
      platformFeeVnd: Number(saved.platformFeeAmount),
      facilityShareVnd: Number(saved.facilityShareAmount),
      serviceFrom: saved.serviceFrom ?? todayInVietnam(period.start),
      serviceUntil: saved.serviceUntil ?? todayInVietnam(period.end),
    };

  if (
    invoice.settlementItems?.some((i) => i.recognitionBasis === 'LEGACY_CASH')
  )
    return null;

  const contract = invoice.contract;
  if (
    !contract ||
    !invoice.paidAt ||
    (invoice.addendumId && !invoice.addendum?.activatedAt)
  )
    return null;

  const from = new Date(
    Math.max(
      todayInVietnam(contract.startDate).getTime(),
      todayInVietnam(invoice.paidAt).getTime(),
      invoice.addendum?.activatedAt
        ? todayInVietnam(invoice.addendum.activatedAt).getTime()
        : 0,
    ),
  );
  const firstMonthIndex = getMonthIndex(from);
  const targetMonthIndex = targetYear * 12 + targetMonth;
  const nowMonthIndex = getMonthIndex(todayInVietnam(now));

  // Không ghi nhận cho các tháng ở tương lai.
  if (targetMonthIndex > nowMonthIndex) return null;

  // Ngừng giải ngân các kỳ từ tháng chấm dứt hợp đồng trở đi để tránh trả lố/thâm hụt tiền.
  if (contract.terminatedAt) {
    const terminatedMonthIndex = getMonthIndex(
      todayInVietnam(contract.terminatedAt),
    );
    if (targetMonthIndex >= terminatedMonthIndex) return null;
  }

  // Xác định tổng số kỳ N:
  // - Hóa đơn gốc: dùng durationMonths của gói (fallback ước lượng theo khoảng startDate -> endDate).
  // - Phụ lục: chia đều theo số tháng hiệu lực còn lại của hợp đồng (tối thiểu 1 kỳ).
  let totalInstallments: number;
  if (!invoice.addendumId) {
    const packageMonths = contract.servicePackage?.durationMonths;
    if (
      typeof packageMonths === 'number' &&
      Number.isInteger(packageMonths) &&
      packageMonths >= 1
    ) {
      totalInstallments = packageMonths;
    } else {
      const spanDays = Math.round(
        (todayInVietnam(contract.endDate).getTime() - from.getTime()) / dayMs,
      );
      if (spanDays <= 0) return null;
      totalInstallments = Math.max(1, Math.round(spanDays / avgDaysPerMonth));
    }
  } else {
    const endDateInclusive = new Date(
      todayInVietnam(contract.endDate).getTime() - 1,
    );
    const endMonthIndex = getMonthIndex(endDateInclusive);
    if (endMonthIndex < firstMonthIndex) return null;
    totalInstallments = Math.max(1, endMonthIndex - firstMonthIndex + 1);
  }

  const installmentNumber = targetMonthIndex - firstMonthIndex + 1;
  const allocation = allocateEqualMonthlyInstallment(
    Number(invoice.totalPayable),
    installmentNumber,
    totalInstallments,
    invoice.platformRatePercent,
  );
  if (!allocation) return null;

  return {
    ...allocation,
    serviceFrom: todayInVietnam(period.start),
    serviceUntil: todayInVietnam(period.end),
  };
}
