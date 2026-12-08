// Sinh mã khiếu nại ngắn gọn, dễ tra cứu theo gia đình: CP-<TEN_GIA_DINH>-001, 002, ...
export function buildFamilyComplaintSlug(
  rawName: string | null | undefined,
): string {
  const cleaned = (rawName ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .replace(/[^a-zA-Z0-9]+/g, '')
    .toUpperCase()
    .slice(0, 24);
  return cleaned || 'GIADINH';
}

export function buildComplaintCodePrefix(
  familyName: string | null | undefined,
): string {
  return `CP-${buildFamilyComplaintSlug(familyName)}-`;
}

export function buildNextComplaintCode(
  familyName: string | null | undefined,
  existingCodesWithPrefix: readonly string[],
): string {
  const prefix = buildComplaintCodePrefix(familyName);
  let maxSeq = 0;
  for (const code of existingCodesWithPrefix) {
    if (!code.startsWith(prefix)) continue;
    const suffix = code.slice(prefix.length);
    if (/^\d+$/.test(suffix)) {
      const seq = Number(suffix);
      if (Number.isFinite(seq) && seq > maxSeq) maxSeq = seq;
    }
  }
  return `${prefix}${String(maxSeq + 1).padStart(3, '0')}`;
}
