import { ValidationIssue } from '../constants/error-codes.constant';
import { ValidationException } from '../exceptions/api.exception';

export interface ValidatedImageFile {
  contentType: 'image/jpeg' | 'image/png' | 'image/webp';
  extension: 'jpg' | 'png' | 'webp';
}

export const AVATAR_MAX_BYTES = 5 * 1024 * 1024;

const PNG_SIGNATURE = Buffer.from('89504e470d0a1a0a', 'hex');
const JPEG_SIGNATURE = Buffer.from('ffd8ff', 'hex');

function detectImageType(bytes: Buffer): ValidatedImageFile | null {
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(PNG_SIGNATURE)) {
    return { contentType: 'image/png', extension: 'png' };
  }
  if (bytes.length >= 3 && bytes.subarray(0, 3).equals(JPEG_SIGNATURE)) {
    return { contentType: 'image/jpeg', extension: 'jpg' };
  }
  if (
    bytes.length >= 12 &&
    bytes.subarray(0, 4).toString('ascii') === 'RIFF' &&
    bytes.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { contentType: 'image/webp', extension: 'webp' };
  }
  return null;
}

/**
 * Kiểm tra ảnh đại diện theo magic bytes (JPEG/PNG/WebP) và dung lượng,
 * không tin đuôi tệp hay Content-Type do client khai báo.
 */
export function validateUploadedImageFile(
  file: Pick<Express.Multer.File, 'buffer'> | undefined,
  field = 'avatar',
): ValidatedImageFile {
  const fail = (issue: string, message: string): never => {
    throw new ValidationException([{ field, issue, message }], message);
  };

  if (!file?.buffer?.length) {
    return fail(ValidationIssue.REQUIRED, 'Vui lòng tải lên ảnh đại diện.');
  }
  if (file.buffer.length > AVATAR_MAX_BYTES) {
    return fail('file_too_large', 'Ảnh đại diện vượt quá dung lượng tối đa 5 MB.');
  }
  const detected = detectImageType(file.buffer);
  return (
    detected ??
    fail('invalid_file', 'Ảnh đại diện chỉ chấp nhận định dạng JPEG, PNG hoặc WebP.')
  );
}
