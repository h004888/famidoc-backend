import { ServiceUnavailableException } from '@nestjs/common';
import { validateUploadedImageFile } from '../validation/image-file.validator';
import { isUploadedAvatarKey } from '../../shared/utils/avatar-url.util';
import type { StorageService } from './storage.service';

/** Kiểm tra rồi tải ảnh đại diện vào `avatars/{userId}/`, trả về key để lưu DB. */
export async function uploadAvatarFile(
  storage: StorageService | undefined,
  userId: string,
  file: Express.Multer.File,
): Promise<string> {
  const { contentType, extension } = validateUploadedImageFile(file);
  if (!storage) {
    throw new ServiceUnavailableException('Kho lưu trữ chưa sẵn sàng.');
  }
  try {
    return await storage.uploadFile(
      { ...file, mimetype: contentType, originalname: `avatar.${extension}` },
      `avatars/${userId}`,
    );
  } catch {
    throw new ServiceUnavailableException(
      'Không thể lưu ảnh đại diện lên hệ thống lưu trữ.',
    );
  }
}

/** Dọn ảnh cũ/ảnh mồ côi; chỉ đụng tới tệp do hệ thống lưu, lỗi xóa không làm hỏng thao tác chính. */
export async function deleteAvatarQuietly(
  storage: StorageService | undefined,
  key: string | null | undefined,
): Promise<void> {
  if (!storage || !key || !isUploadedAvatarKey(key)) return;
  try {
    await storage.deleteFile(key);
  } catch {
    // Best-effort: tệp mồ côi không ảnh hưởng dữ liệu nghiệp vụ.
  }
}
