import { BadRequestException, ConflictException, HttpStatus } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { ContractErrorCode } from '../../../core/constants/error-codes.constant';
import { BaseApiException } from '../../../core/exceptions/api.exception';
import type { BillingContract } from '../../payments/entities/payment.entity';
export type FrozenContractTerms = BillingContract['packageSnapshot'];
/**
 * Đọc snapshot giá/hạn mức đã đóng băng của hợp đồng.
 * `fallbackTotalPriceVnd` dùng cho hợp đồng cũ thiếu `pricing.totalPriceVnd`
 * (lấy từ `medical_contracts.totalAmount`) — tránh chặn gia hạn oan.
 */
export function readFrozenContractTerms(
  value: Prisma.JsonValue | null,
  fallbackTotalPriceVnd?: number | null,
): FrozenContractTerms {
  const terms = value as unknown as FrozenContractTerms;
  const hasTotal = Number.isSafeInteger(terms?.pricing?.totalPriceVnd);
  const canFallback = Number.isSafeInteger(fallbackTotalPriceVnd);
  if (
    !terms?.package ||
    !terms?.pricing ||
    !terms?.members ||
    !terms?.benefits?.quotas ||
    (!hasTotal && !canFallback)
  )
    throw new BaseApiException({
      errorCode: ContractErrorCode.CONTRACT_SNAPSHOT_INVALID,
      status: HttpStatus.CONFLICT,
      message:
        'Hợp đồng này thiếu dữ liệu giá/hạn mức đã chốt nên chưa thể tính tiếp. Vui lòng liên hệ Ban quản trị FamiDoc để kiểm tra.',
    });
  const cloned = structuredClone(terms);
  if (!hasTotal) {
    cloned.pricing.totalPriceVnd = Number(fallbackTotalPriceVnd);
  }
  return cloned;
}
export function calculateHomeVisitAddendum(
  terms: FrozenContractTerms,
  visits: number,
) {
  const quota = terms.benefits.quotas.homeVisits;
  if (quota <= 0 || terms.benefits.quotaPeriod !== 'PER_TERM')
    throw new ConflictException(
      'This contract has no supported home-visit price',
    );
  // Giá gốc và phụ thu đã khóa trong hợp đồng; không đọc bảng giá hiện hành.
  const unitPrice =
    (terms.pricing.homeVisitUnitPriceVnd ??
      terms.pricing.basePriceVnd / quota) +
    (terms.pricing.doctorSurchargePerVisitVnd ?? 0);
  if (!Number.isSafeInteger(unitPrice))
    throw new ConflictException(
      'Configure an explicit whole-VND home-visit unit price',
    );
  return ensureSupportedAmount(unitPrice * visits);
}
export function calculateMemberAddendum(
  terms: FrozenContractTerms,
  addedCount: number,
  startDate: Date,
  endDate: Date,
  today: Date,
) {
  if (addedCount === 0) return 0;
  const totalDays = BigInt(
    Math.round((endDate.getTime() - startDate.getTime()) / 86400000),
  );
  const remainingDays = BigInt(
    Math.round(
      (endDate.getTime() - Math.max(today.getTime(), startDate.getTime())) /
        86400000,
    ),
  );
  if (totalDays <= 0n || remainingDays <= 0n)
    throw new ConflictException('The contract has no remaining service days');
  const numerator =
    BigInt(addedCount) *
    BigInt(terms.pricing.additionalMemberMonthlyPriceVnd) *
    BigInt(terms.package.durationMonths) *
    remainingDays;
  // Cộng toàn bộ phụ phí rồi mới làm tròn lên 1.000đ một lần, đúng cách tính giữa kỳ.
  const denominator = totalDays * 1000n;
  return ensureSupportedAmount(
    Number(((numerator + denominator - 1n) / denominator) * 1000n),
  );
}
export function ensureSupportedAmount(amount: number) {
  if (!Number.isSafeInteger(amount) || amount <= 0 || amount > 9999999999)
    throw new BadRequestException(
      'Calculated amount is outside the supported VND range',
    );
  return amount;
}
