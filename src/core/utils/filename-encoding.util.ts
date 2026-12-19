/**
 * Chuẩn hóa tên file upload từ multer/busboy khi client gửi UTF-8 bytes
 * nhưng bị decode nhầm sang Latin-1 (mojibake).
 * Hàm đảm bảo idempotent: không làm hỏng tên file vốn đã là UTF-8 chuẩn.
 */
export function normalizeUploadedFilename(rawName?: string | null): string {
  if (typeof rawName !== 'string') {
    return '';
  }
  const trimmed = rawName.trim();
  if (!trimmed) {
    return '';
  }

  const hasExtendedLatin1 = /[\u0080-\u00ff]/.test(trimmed);
  const hasNonLatin1 = /[^\u0000-\u00ff]/.test(trimmed);

  if (hasExtendedLatin1 && !hasNonLatin1) {
    const decoded = Buffer.from(trimmed, 'latin1').toString('utf8');
    if (!decoded.includes('\ufffd') && decoded !== trimmed) {
      return decoded.normalize('NFC');
    }
  }

  return trimmed.normalize('NFC');
}
