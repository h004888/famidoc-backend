import {
  computeMakeupGraceUntil,
  effectiveContractEnd,
  isWithinMakeupGrace,
} from '../pricing/contract-makeup-grace';

const d = (iso: string) => new Date(`${iso}T00:00:00Z`);
const iso = (v: Date | null) => v?.toISOString().slice(0, 10);

describe('contract-makeup-grace', () => {
  it('effectiveContractEnd lấy ngày muộn hơn giữa endDate và hạn đặc cách', () => {
    expect(iso(effectiveContractEnd({ endDate: d('2026-12-31') }))).toBe(
      '2026-12-31',
    );
    expect(
      iso(
        effectiveContractEnd({
          endDate: d('2026-12-31'),
          makeupGraceUntil: d('2027-01-07'),
        }),
      ),
    ).toBe('2027-01-07');
    expect(
      iso(
        effectiveContractEnd({
          endDate: d('2026-12-31'),
          makeupGraceUntil: d('2026-12-20'),
        }),
      ),
    ).toBe('2026-12-31');
  });

  it('computeMakeupGraceUntil = endDate + số ngày và không rút ngắn hạn đã cấp', () => {
    expect(iso(computeMakeupGraceUntil(d('2026-12-31'), 7))).toBe('2027-01-07');
    expect(
      iso(computeMakeupGraceUntil(d('2026-12-31'), 3, d('2027-01-07'))),
    ).toBe('2027-01-07');
  });

  it('isWithinMakeupGrace', () => {
    expect(isWithinMakeupGrace({}, d('2027-01-01'))).toBe(false);
    expect(
      isWithinMakeupGrace({ makeupGraceUntil: d('2027-01-07') }, d('2027-01-07')),
    ).toBe(true);
    expect(
      isWithinMakeupGrace({ makeupGraceUntil: d('2027-01-07') }, d('2027-01-08')),
    ).toBe(false);
  });
});
