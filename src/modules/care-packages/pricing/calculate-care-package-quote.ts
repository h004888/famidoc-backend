import { BadRequestException, NotFoundException } from '@nestjs/common';
import {
  CarePackageStatus,
  type CarePackage,
} from '../entities/care-package.entity';
import type { QuoteOptions } from './doctor-pricing';
import type { CarePackageQuote } from '../entities/care-package-quote.entity';
import { maxTotalVisitsFor } from '../rules/care-package-rules';

function validateQuotePackageAndMembers(
  carePackage: CarePackage,
  memberCount: number,
): void {
  // Kiểm tra lại cả khi module nội bộ gọi thẳng, không chỉ dựa vào DTO của HTTP.
  if (
    !Number.isSafeInteger(memberCount) ||
    memberCount < 1 ||
    memberCount > 100
  ) {
    throw new BadRequestException(
      'Số thành viên phải là số nguyên từ 1 đến 100.',
    );
  }
  if (carePackage.status !== CarePackageStatus.ACTIVE) {
    throw new NotFoundException('Không tìm thấy gói dịch vụ.');
  }
  if (memberCount > carePackage.maxMembers) {
    throw new BadRequestException({
      message: 'Số người vượt trần gói đang chọn.',
      code: 'PACKAGE_MEMBER_LIMIT',
      maxMembers: carePackage.maxMembers,
      requestedMembers: memberCount,
      suggestHigherPackage: true,
    });
  }
}

function resolveQuotePricingAndQuotas(
  carePackage: CarePackage,
  options?: QuoteOptions,
) {
  const tierSurcharge = options?.tierSurcharge;
  const extraVisits = options?.extraHomeVisits ?? 0;
  if (!Number.isInteger(extraVisits) || extraVisits < 0 || extraVisits > 100)
    throw new BadRequestException('Số lượt mua thêm phải từ 0 đến 100.');
  const unitPrice =
    carePackage.homeVisitUnitPriceVnd ??
    (carePackage.quotas.homeVisits > 0
      ? carePackage.priceVnd / carePackage.quotas.homeVisits
      : 0);
  const homeSurcharge = tierSurcharge?.homeVisitVnd ?? 0;
  const videoSurcharge = tierSurcharge?.videoVnd ?? 0;
  if (
    !Number.isSafeInteger(homeSurcharge) ||
    homeSurcharge < 0 ||
    !Number.isSafeInteger(videoSurcharge) ||
    videoSurcharge < 0
  )
    throw new BadRequestException('Phụ thu theo hạng không hợp lệ.');
  if (extraVisits && (!Number.isSafeInteger(unitPrice) || unitPrice <= 0))
    throw new BadRequestException('Gói chưa có đơn giá khám tại nhà hợp lệ.');
  // Lượt mua thêm chỉ cộng đơn giá gốc; phụ thu theo hạng được tính chung bên dưới theo tổng lượt.
  const extraTotal = extraVisits ? BigInt(extraVisits) * BigInt(unitPrice) : 0n;
  const quotas = structuredClone(carePackage.quotas);
  quotas.homeVisits += extraVisits;
  // S4 lúc mua: lượt nhà mua thêm không được đẩy tổng lượt vượt trần của kỳ hạn.
  if (
    extraVisits > 0 &&
    quotas.homeVisits +
      (carePackage.videoQuotaPolicy === 'CONTRACT'
        ? 0
        : quotas.videoConsultations) >
      maxTotalVisitsFor(carePackage.durationMonths)
  )
    throw new BadRequestException(
      `Mua thêm ${extraVisits} lượt nhà sẽ vượt trần ${maxTotalVisitsFor(carePackage.durationMonths)} lượt của kỳ hạn.`,
    );
  if (carePackage.videoQuotaPolicy === 'CONTRACT') {
    // S3: video thỏa thuận cộng lượt nhà không vượt trần 7 lượt/tháng của kỳ hạn.
    const videoCap = Math.max(
      0,
      maxTotalVisitsFor(carePackage.durationMonths) - quotas.homeVisits,
    );
    if (
      options?.videoConsultations !== undefined &&
      (!Number.isInteger(options.videoConsultations) ||
        options.videoConsultations < 1 ||
        options.videoConsultations > videoCap)
    )
      throw new BadRequestException(
        `Số lượt video thỏa thuận phải từ 1 đến ${videoCap}.`,
      );
    quotas.videoConsultations = options?.videoConsultations ?? 0;
  } else if (
    options?.videoConsultations !== undefined &&
    options.videoConsultations !== quotas.videoConsultations
  ) {
    throw new BadRequestException(
      'Không được tự thay đổi hạn mức video cố định của gói.',
    );
  }
  // Phụ thu tính theo lượt của cả gia đình (không nhân số người): lượt tại nhà + lượt video.
  const tierTotal =
    BigInt(quotas.homeVisits) * BigInt(homeSurcharge) +
    BigInt(quotas.videoConsultations) * BigInt(videoSurcharge);
  return {
    tierSurcharge,
    extraVisits,
    unitPrice,
    homeSurcharge,
    videoSurcharge,
    tierTotal,
    extraTotal,
    quotas,
  };
}

// Hàm tính độc lập: không ghi dữ liệu, không gọi SePay và không kích hoạt gói.
export function calculateCarePackageQuote(
  carePackage: CarePackage,
  memberCount: number,
  options?: QuoteOptions,
): CarePackageQuote {
  validateQuotePackageAndMembers(carePackage, memberCount);

  // Nhà ít người hơn số người cơ bản vẫn trả giá gói, không tự giảm giá theo đầu người.
  const additionalCount = Math.max(
    0,
    memberCount - carePackage.includedMembers,
  );

  // Dùng BigInt khi nhân/cộng tiền để không làm tròn sai số trước khi kiểm tra trần.
  const basePrice = BigInt(carePackage.priceVnd);
  const monthlyExtraPrice = BigInt(carePackage.additionalMemberMonthlyPriceVnd);
  const termExtraPrice = monthlyExtraPrice * BigInt(carePackage.durationMonths);
  const additionalTotal = termExtraPrice * BigInt(additionalCount);
  const {
    tierSurcharge,
    extraVisits,
    unitPrice,
    homeSurcharge,
    videoSurcharge,
    tierTotal,
    extraTotal,
    quotas,
  } = resolveQuotePricingAndQuotas(carePackage, options);
  const totalPrice = basePrice + additionalTotal + tierTotal + extraTotal;

  // JSON trả tiền dạng number; chỉ chuyển khi mọi số tiền đều biểu diễn nguyên chính xác.
  // Trần DECIMAL(12,2) của hợp đồng/hóa đơn; VND chỉ dùng phần nguyên.
  const maximum = 9_999_999_999n;
  if (
    [
      basePrice,
      monthlyExtraPrice,
      termExtraPrice,
      additionalTotal,
      totalPrice,
    ].some((amount) => amount > maximum)
  ) {
    throw new BadRequestException(
      'Giá tính toán vượt quá giới hạn VND hệ thống hỗ trợ.',
    );
  }

  return {
    kind: 'NEW_PURCHASE_ESTIMATE',
    binding: false,
    calculatedAt: new Date().toISOString(),
    package: {
      id: carePackage.id,
      code: carePackage.code,
      version: carePackage.version,
      name: carePackage.name,
      durationMonths: carePackage.durationMonths,
    },
    members: {
      requestedCount: memberCount,
      includedCount: carePackage.includedMembers,
      additionalCount,
      maxCount: carePackage.maxMembers,
    },
    pricing: {
      currency: 'VND',
      basePriceVnd: Number(basePrice),
      additionalMemberMonthlyPriceVnd: Number(monthlyExtraPrice),
      additionalMemberTermPriceVnd: Number(termExtraPrice),
      additionalMembersTotalVnd: Number(additionalTotal),
      totalPriceVnd: Number(totalPrice),
      ...(options ||
      carePackage.homeVisitUnitPriceVnd !== undefined ||
      carePackage.videoQuotaPolicy
        ? {
            homeVisitUnitPriceVnd: unitPrice,
            ...(tierSurcharge
              ? {
                  facilityTier: tierSurcharge.facilityTier,
                  doctorGroup: tierSurcharge.doctorGroup,
                  pricingPolicyVersion: tierSurcharge.policyVersion,
                }
              : {}),
            // Giữ tên cũ: hợp đồng/phụ lục mua thêm lượt nhà đọc phụ thu mỗi lượt từ trường này.
            doctorSurchargePerVisitVnd: homeSurcharge,
            tierSurchargePerVideoVnd: videoSurcharge,
            doctorSurchargeTotalVnd: Number(tierTotal),
            extraHomeVisits: extraVisits,
            extraHomeVisitsTotalVnd: Number(extraTotal),
            settlementPolicy: 'SERVICE_DAYS_15_85' as const,
          }
        : {}),
    },
    benefits: {
      // Giữ nguyên chu kỳ và ba hạn mức của phiên bản gói, không nhân theo số người/tháng.
      quotaPeriod: carePackage.quotaPeriod,
      quotas,
      ...(carePackage.videoQuotaPolicy
        ? {
            videoQuotaPolicy: carePackage.videoQuotaPolicy,
            videoQuotaConfirmed:
              carePackage.videoQuotaPolicy !== 'CONTRACT' ||
              options?.videoConsultations !== undefined,
          }
        : {}),
      sharedAcrossMembers: true,
    },
  };
}
