import { HttpStatus } from '@nestjs/common';
import { BaseApiException } from '../../../core/exceptions/api.exception';
import { ContractErrorCode } from '../../../core/constants/error-codes.constant';
import { readFrozenContractTerms } from '../pricing/contract-change-pricing';

const snapshot = (overrides: { totalPriceVnd?: unknown; pricing?: unknown } = {}) =>
  ({
    package: { id: 'pkg-1', durationMonths: 12, code: 'GOI' },
    pricing: {
      basePriceVnd: 1_000_000,
      totalPriceVnd: 1_500_000,
      ...(overrides.pricing as object),
    },
    members: { requestedCount: 1 },
    benefits: { quotas: { homeVisits: 15, videoConsultations: 96 } },
    ...(overrides.totalPriceVnd !== undefined
      ? { pricing: { ...(overrides.pricing as object), totalPriceVnd: overrides.totalPriceVnd } }
      : {}),
  }) as never;

describe('readFrozenContractTerms — E2-A/E2-C', () => {
  it('trả bản clone khi snapshot hợp lệ', () => {
    const terms = readFrozenContractTerms(snapshot());
    expect(terms.pricing.totalPriceVnd).toBe(1_500_000);
    expect(terms).not.toBe(snapshot());
  });

  it('dùng fallback totalAmount khi hợp đồng cũ thiếu pricing.totalPriceVnd', () => {
    const terms = readFrozenContractTerms(
      snapshot({ totalPriceVnd: null }),
      2_850_000,
    );
    expect(terms.pricing.totalPriceVnd).toBe(2_850_000);
  });

  it('ném CONTRACT_SNAPSHOT_INVALID khi thiếu tổng tiền và không có fallback', () => {
    try {
      readFrozenContractTerms(snapshot({ totalPriceVnd: null }));
      throw new Error('expected throw');
    } catch (error) {
      expect(error).toBeInstanceOf(BaseApiException);
      const ex = error as BaseApiException;
      expect(ex.getStatus()).toBe(HttpStatus.CONFLICT);
      expect(
        (ex.toProblemDetails('/test') as { errorCode?: string }).errorCode,
      ).toBe(ContractErrorCode.CONTRACT_SNAPSHOT_INVALID);
    }
  });

  it('ném lỗi khi snapshot thiếu benefits.quotas', () => {
    const broken = { ...(snapshot() as object), benefits: {} } as never;
    expect(() => readFrozenContractTerms(broken, 1_000)).toThrow(
      BaseApiException,
    );
  });
});
