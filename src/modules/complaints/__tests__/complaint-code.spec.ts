import {
  buildComplaintCodePrefix,
  buildFamilyComplaintSlug,
  buildNextComplaintCode,
} from '../utils/complaint-code';

describe('complaint-code (CP-<TEN_GIA_DINH>-001)', () => {
  it('chuẩn hóa tên tiếng Việt có dấu, chữ đ/Đ, khoảng trắng và giới hạn 24 ký tự', () => {
    expect(buildFamilyComplaintSlug('Nguyễn Văn Đạt')).toBe('NGUYENVANDAT');
    expect(buildFamilyComplaintSlug('Đỗ Thị Ánh Tuyết')).toBe('DOTHIANHTUYET');
    expect(buildFamilyComplaintSlug('   ')).toBe('GIADINH');
    expect(buildFamilyComplaintSlug(null)).toBe('GIADINH');
    expect(
      buildFamilyComplaintSlug('Nguyễn Hoàng Phương Thảo Minh Anh Quân'),
    ).toHaveLength(24);
  });

  it('tăng số thứ tự theo mã hiện có cùng tiền tố gia đình', () => {
    expect(buildComplaintCodePrefix('Nguyễn Văn A')).toBe('CP-NGUYENVANA-');
    expect(buildNextComplaintCode('Nguyễn Văn A', [])).toBe('CP-NGUYENVANA-001');
    expect(
      buildNextComplaintCode('Nguyễn Văn A', [
        'CP-NGUYENVANA-001',
        'CP-NGUYENVANA-002',
      ]),
    ).toBe('CP-NGUYENVANA-003');
    expect(
      buildNextComplaintCode('Nguyễn Văn A', [
        'CP-NGUYENVANA-001',
        'CP-NGUYENVANA-009',
        'CP-NGUYENVANA-BAD',
      ]),
    ).toBe('CP-NGUYENVANA-010');
  });
});
