import { validateUploadedImageFile } from '../image-file.validator';

const withHeader = (hex: string, size = 64) => {
  const buffer = Buffer.alloc(size);
  Buffer.from(hex, 'hex').copy(buffer);
  return { buffer };
};

describe('validateUploadedImageFile', () => {
  it.each([
    ['ffd8ffe0', 'image/jpeg', 'jpg'],
    ['89504e470d0a1a0a', 'image/png', 'png'],
    ['524946460000000057454250', 'image/webp', 'webp'],
  ])('chấp nhận ảnh hợp lệ %s', (hex, contentType, extension) => {
    expect(validateUploadedImageFile(withHeader(hex))).toEqual({
      contentType,
      extension,
    });
  });

  it('từ chối PDF và tệp đổi đuôi không phải ảnh', () => {
    expect(() =>
      validateUploadedImageFile({ buffer: Buffer.from('%PDF-1.7 noi dung') }),
    ).toThrow('JPEG, PNG hoặc WebP');
    expect(() =>
      validateUploadedImageFile({ buffer: Buffer.from('<svg></svg>') }),
    ).toThrow('JPEG, PNG hoặc WebP');
  });

  it('từ chối tệp quá 5 MB và tệp rỗng', () => {
    expect(() =>
      validateUploadedImageFile(withHeader('ffd8ff', 5 * 1024 * 1024 + 1)),
    ).toThrow('5 MB');
    expect(() => validateUploadedImageFile(undefined)).toThrow('ảnh đại diện');
  });
});
