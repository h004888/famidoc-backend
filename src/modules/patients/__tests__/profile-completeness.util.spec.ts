import {
  computeProfileCompleteness,
  isValidPatientFullName,
} from '../utils/profile-completeness.util';

describe('computeProfileCompleteness', () => {
  it('returns missing dateOfBirth and gender when both are null', () => {
    expect(
      computeProfileCompleteness({ dateOfBirth: null, gender: null }),
    ).toEqual({
      isComplete: false,
      missing: ['dateOfBirth', 'gender'],
    });
  });

  it('returns missing only dateOfBirth when gender is present', () => {
    expect(
      computeProfileCompleteness({ dateOfBirth: null, gender: 'FEMALE' }),
    ).toEqual({
      isComplete: false,
      missing: ['dateOfBirth'],
    });
  });

  it('returns isComplete true and empty missing when both are present', () => {
    expect(
      computeProfileCompleteness({
        dateOfBirth: new Date('1990-01-01'),
        gender: 'MALE',
      }),
    ).toEqual({
      isComplete: true,
      missing: [],
    });
  });
});

describe('isValidPatientFullName', () => {
  it('từ chối họ tên ngắn hơn 5 ký tự hoặc chứa chữ số', () => {
    expect(isValidPatientFullName('An B')).toBe(false);
    expect(isValidPatientFullName('Nguyen Van 1')).toBe(false);
  });

  it('chấp nhận họ tên từ 5 đến 100 chữ cái và khoảng trắng', () => {
    expect(isValidPatientFullName('Nguyen Van A')).toBe(true);
  });
});
