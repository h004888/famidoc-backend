import {
  allocateEqualMonthlyInstallment,
  calculateMonthlyInvoiceShares,
} from '../pricing/monthly-recognition';

const date = (s: string) => new Date(s + 'T00:00:00Z');
const vnMonth = (year: number, month: number) => ({
  start: new Date(Date.UTC(year, month - 1, 1) - 7 * 3_600_000),
  end: new Date(Date.UTC(year, month, 1) - 7 * 3_600_000),
});

describe('Chốt 15%/85% ngay khi thu tiền và chia đều theo số tháng của gói', () => {
  it('gói 3 tháng 3.000.000đ chốt 450.000đ phí / 2.550.000đ quỹ CSYT và chia đều 3 kỳ 850.000đ dù mua ngày 10 hay ngày 28', () => {
    const buyOnDay10 = {
      totalPayable: 3_000_000,
      paidAt: new Date('2026-11-10T03:00:00Z'),
      addendumId: null,
      contract: {
        startDate: date('2026-11-10'),
        endDate: date('2027-02-10'),
        terminatedAt: null,
        servicePackage: { durationMonths: 3 },
      },
    };
    const now = date('2027-03-01');

    const m1 = calculateMonthlyInvoiceShares(buyOnDay10, vnMonth(2026, 11), now)!;
    const m2 = calculateMonthlyInvoiceShares(buyOnDay10, vnMonth(2026, 12), now)!;
    const m3 = calculateMonthlyInvoiceShares(buyOnDay10, vnMonth(2027, 1), now)!;
    const m4 = calculateMonthlyInvoiceShares(buyOnDay10, vnMonth(2027, 2), now);

    expect([m1.facilityShareVnd, m2.facilityShareVnd, m3.facilityShareVnd]).toEqual([
      850_000, 850_000, 850_000,
    ]);
    expect([m1.platformFeeVnd, m2.platformFeeVnd, m3.platformFeeVnd]).toEqual([
      150_000, 150_000, 150_000,
    ]);
    expect(m1).toMatchObject({
      installmentNumber: 1,
      totalInstallments: 3,
      totalFacilityPoolVnd: 2_550_000,
      remainingFacilityPoolVnd: 1_700_000,
    });
    expect(m3.remainingFacilityPoolVnd).toBe(0);
    expect(m4).toBeNull();
  });

  it('số tiền lẻ chia không hết dồn phần dư vào kỳ cuối để tổng 15% và 85% khớp tuyệt đối 100%', () => {
    const a = allocateEqualMonthlyInstallment(1_000_000, 1, 3)!;
    const b = allocateEqualMonthlyInstallment(1_000_000, 2, 3)!;
    const c = allocateEqualMonthlyInstallment(1_000_000, 3, 3)!;

    expect([a.facilityShareVnd, b.facilityShareVnd, c.facilityShareVnd]).toEqual([
      283_333, 283_333, 283_334,
    ]);
    expect([a.platformFeeVnd, b.platformFeeVnd, c.platformFeeVnd]).toEqual([
      50_000, 50_000, 50_000,
    ]);
    expect([a, b, c].reduce((sum, x) => sum + x.facilityShareVnd, 0)).toBe(850_000);
    expect([a, b, c].reduce((sum, x) => sum + x.platformFeeVnd, 0)).toBe(150_000);
    expect([a, b, c].reduce((sum, x) => sum + x.grossVnd, 0)).toBe(1_000_000);
  });

  it('không ghi nhận trước tháng mua hoặc cho tháng ở tương lai', () => {
    const invoice = {
      totalPayable: 1_000_000,
      paidAt: new Date('2026-11-10T03:00:00Z'),
      addendumId: null,
      contract: {
        startDate: date('2026-11-10'),
        endDate: date('2026-12-10'),
        terminatedAt: null,
        servicePackage: { durationMonths: 1 },
      },
    };
    expect(
      calculateMonthlyInvoiceShares(invoice, vnMonth(2026, 10), date('2026-12-20')),
    ).toBeNull();
    expect(
      calculateMonthlyInvoiceShares(invoice, vnMonth(2026, 11), date('2026-10-20')),
    ).toBeNull();
  });

  it('phụ lục chia đều theo số tháng hiệu lực còn lại từ tháng kích hoạt', () => {
    const invoice = {
      totalPayable: 200_000,
      paidAt: new Date('2026-12-14T01:00:00Z'),
      addendumId: 'addon',
      addendum: { activatedAt: new Date('2026-12-15T01:00:00Z') },
      contract: {
        startDate: date('2026-11-01'),
        endDate: date('2027-02-01'),
        terminatedAt: null,
      },
    };
    const dec = calculateMonthlyInvoiceShares(
      invoice,
      vnMonth(2026, 12),
      date('2027-02-01'),
    )!;
    const jan = calculateMonthlyInvoiceShares(
      invoice,
      vnMonth(2027, 1),
      date('2027-02-01'),
    )!;
    expect([dec.facilityShareVnd, jan.facilityShareVnd]).toEqual([85_000, 85_000]);
    expect([dec.platformFeeVnd, jan.platformFeeVnd]).toEqual([15_000, 15_000]);
  });

  it('ngừng giải ngân từ tháng chấm dứt hợp đồng trở đi để tránh thâm hụt tiền', () => {
    const invoice = {
      totalPayable: 3_000_000,
      paidAt: new Date('2026-11-01T03:00:00Z'),
      addendumId: null,
      contract: {
        startDate: date('2026-11-01'),
        endDate: date('2027-02-01'),
        terminatedAt: date('2026-12-10'),
        servicePackage: { durationMonths: 3 },
      },
    };
    const now = date('2027-02-01');
    // Kỳ 1 (tháng 11) trước tháng chấm dứt vẫn hợp lệ
    expect(
      calculateMonthlyInvoiceShares(invoice, vnMonth(2026, 11), now)?.facilityShareVnd,
    ).toBe(850_000);
    // Kỳ 2 (tháng 12 - tháng chấm dứt) và Kỳ 3 (tháng 01) đều dừng
    expect(calculateMonthlyInvoiceShares(invoice, vnMonth(2026, 12), now)).toBeNull();
    expect(calculateMonthlyInvoiceShares(invoice, vnMonth(2027, 1), now)).toBeNull();
  });

  it('không chia lại hóa đơn đã quyết toán trọn theo cách cũ (LEGACY_CASH)', () => {
    expect(
      calculateMonthlyInvoiceShares(
        {
          totalPayable: 1000,
          paidAt: date('2026-10-01'),
          addendumId: null,
          contract: {
            startDate: date('2026-10-01'),
            endDate: date('2027-01-01'),
            terminatedAt: null,
          },
          settlementItems: [
            {
              recognitionYear: 2026,
              recognitionMonth: 10,
              recognitionBasis: 'LEGACY_CASH',
              grossAmount: 1000,
              vatAmount: 0,
              netAmount: 1000,
              platformFeeAmount: 150,
              facilityShareAmount: 850,
              serviceFrom: null,
              serviceUntil: null,
            },
          ],
        },
        vnMonth(2026, 11),
      ),
    ).toBeNull();
  });
});
