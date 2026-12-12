import { buildMediaUrl } from './media-url.util';

export const AVATAR_KEY_PREFIX = 'avatars/';

/** thumb: topbar/sidebar; card: thẻ và trang chi tiết. */
export const AVATAR_PRESETS = {
  thumb: { width: 96, height: 96 },
  card: { width: 480, height: 480 },
} as const;

export type AvatarPreset = keyof typeof AVATAR_PRESETS;

/** Ảnh do chính người dùng tải lên hệ thống (khác ảnh Google hoặc ảnh seed). */
export function isUploadedAvatarKey(value: string | null | undefined): boolean {
  return Boolean(value?.startsWith(AVATAR_KEY_PREFIX));
}

/**
 * Đổi giá trị `User.avatarUrl` lưu trong DB thành URL client dùng được ngay.
 * URL tuyệt đối và đường dẫn local (`/images/...`) giữ nguyên, key S3 đi qua imgproxy.
 */
export function resolveAvatarUrl(
  value: string | null | undefined,
  preset: AvatarPreset = 'card',
): string | null {
  if (!value) return null;
  if (/^https?:\/\//i.test(value) || value.startsWith('/')) return value;
  return buildMediaUrl(value, {
    ...AVATAR_PRESETS[preset],
    resizingType: 'fill',
    format: 'webp',
  });
}

/**
 * Lưới an toàn cho response lồng sâu (lịch khám, telehealth, incident...): mọi
 * `avatarUrl` còn là key `avatars/...` được đổi thành URL trước khi trả client.
 * Chỉ duyệt mảng và plain object, giữ nguyên tham chiếu khi không có gì thay đổi.
 */
export function resolveNestedAvatarUrls<T>(value: T): T {
  if (Array.isArray(value)) {
    let changed = false;
    const next = value.map((item: unknown) => {
      const resolved = resolveNestedAvatarUrls(item);
      changed ||= resolved !== item;
      return resolved;
    });
    return (changed ? next : value) as T;
  }
  if (!value || typeof value !== 'object') return value;
  const prototype: unknown = Object.getPrototypeOf(value);
  const isDataObject =
    prototype === Object.prototype ||
    prototype === null ||
    // Instance DTO thuần dữ liệu (không phải Date, Decimal, Buffer, stream).
    !('toJSON' in value || 'pipe' in value || 'getStream' in value);
  if (!isDataObject) return value;

  let changed = false;
  const entries = Object.entries(value).map(([key, item]) => {
    const resolved =
      key === 'avatarUrl' && typeof item === 'string' && isUploadedAvatarKey(item)
        ? resolveAvatarUrl(item)
        : resolveNestedAvatarUrls(item);
    changed ||= resolved !== item;
    return [key, resolved] as const;
  });
  return (changed ? Object.fromEntries(entries) : value) as T;
}
