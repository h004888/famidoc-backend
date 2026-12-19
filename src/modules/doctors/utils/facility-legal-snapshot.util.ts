import type { FacilityLegalStoredEntry } from './facility-legal-files.util';

export interface FacilityLegalSnapshotDocRef {
  id: string;
  fileKey: string;
}

export interface FacilityLegalSnapshot {
  facilityName: string;
  representativeName: string;
  licenseNumber: string;
  licenseIssuer: string;
  licenseDate: string | null;
  taxCode: string;
  hotline: string;
  address: string;
  provinceName: string | null;
  wardName: string | null;
  bankName: string;
  bankBin: string | null;
  bankCode: string | null;
  bankAccountNumber: string;
  bankAccountHolder: string;
  avatarKey: string | null;
  operatingDocs: FacilityLegalSnapshotDocRef[];
  businessDocs: FacilityLegalSnapshotDocRef[];
}

export interface FacilityLegalSnapshotInput {
  facilityName: string;
  representativeName?: string | null;
  licenseNumber: string;
  licenseIssuer?: string | null;
  licenseDate?: Date | string | null;
  taxCode: string;
  hotline: string;
  address: string;
  provinceName?: string | null;
  wardName?: string | null;
  bankName: string;
  bankBin?: string | null;
  bankCode?: string | null;
  bankAccountNumber: string;
  bankAccountHolder: string;
  avatarKey?: string | null;
  operatingEntries: Pick<FacilityLegalStoredEntry, 'id' | 'fileKey'>[];
  businessEntries: Pick<FacilityLegalStoredEntry, 'id' | 'fileKey'>[];
}

function normalizeDateYmd(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString().slice(0, 10);
  }
  const trimmed = String(value).trim();
  if (!trimmed) return null;
  const ymd = /^(\d{4}-\d{2}-\d{2})/.exec(trimmed);
  if (ymd) return ymd[1];
  const parsed = new Date(trimmed);
  return Number.isNaN(parsed.getTime()) ? trimmed : parsed.toISOString().slice(0, 10);
}

function normalizeDocRefs(
  entries: Pick<FacilityLegalStoredEntry, 'id' | 'fileKey'>[],
): FacilityLegalSnapshotDocRef[] {
  return entries
    .map((entry) => ({
      id: String(entry.id ?? '').trim(),
      fileKey: String(entry.fileKey ?? '').trim(),
    }))
    .filter((entry) => entry.id && entry.fileKey)
    .sort((a, b) =>
      a.id === b.id ? a.fileKey.localeCompare(b.fileKey) : a.id.localeCompare(b.id),
    );
}

export function buildFacilityLegalSnapshot(
  input: FacilityLegalSnapshotInput,
): FacilityLegalSnapshot {
  return {
    facilityName: input.facilityName.trim(),
    representativeName: (input.representativeName ?? '').trim(),
    licenseNumber: input.licenseNumber.trim(),
    licenseIssuer: (input.licenseIssuer ?? '').trim(),
    licenseDate: normalizeDateYmd(input.licenseDate),
    taxCode: input.taxCode.trim(),
    hotline: input.hotline.trim(),
    address: input.address.trim(),
    provinceName: input.provinceName?.trim() || null,
    wardName: input.wardName?.trim() || null,
    bankName: input.bankName.trim(),
    bankBin: input.bankBin?.trim() || null,
    bankCode: input.bankCode?.trim().toUpperCase() || null,
    bankAccountNumber: input.bankAccountNumber.trim(),
    bankAccountHolder: input.bankAccountHolder.trim(),
    avatarKey: input.avatarKey?.trim() || null,
    operatingDocs: normalizeDocRefs(input.operatingEntries),
    businessDocs: normalizeDocRefs(input.businessEntries),
  };
}

function areDocRefsEqual(
  a: FacilityLegalSnapshotDocRef[],
  b: FacilityLegalSnapshotDocRef[],
): boolean {
  if (a.length !== b.length) return false;
  return a.every(
    (item, index) => item.id === b[index]?.id && item.fileKey === b[index]?.fileKey,
  );
}

export function isFacilityLegalSnapshotEqual(
  previous: unknown,
  candidate: FacilityLegalSnapshot,
): boolean {
  if (!previous || typeof previous !== 'object') return false;
  const prev = previous as Partial<FacilityLegalSnapshot>;
  if (!Array.isArray(prev.operatingDocs) || !Array.isArray(prev.businessDocs)) {
    return false;
  }

  return (
    (prev.facilityName ?? '') === candidate.facilityName &&
    (prev.representativeName ?? '') === candidate.representativeName &&
    (prev.licenseNumber ?? '') === candidate.licenseNumber &&
    (prev.licenseIssuer ?? '') === candidate.licenseIssuer &&
    (prev.licenseDate ?? null) === candidate.licenseDate &&
    (prev.taxCode ?? '') === candidate.taxCode &&
    (prev.hotline ?? '') === candidate.hotline &&
    (prev.address ?? '') === candidate.address &&
    (prev.provinceName ?? null) === candidate.provinceName &&
    (prev.wardName ?? null) === candidate.wardName &&
    (prev.bankName ?? '') === candidate.bankName &&
    (prev.bankBin ?? null) === candidate.bankBin &&
    (prev.bankCode ?? null) === candidate.bankCode &&
    (prev.bankAccountNumber ?? '') === candidate.bankAccountNumber &&
    (prev.bankAccountHolder ?? '') === candidate.bankAccountHolder &&
    (prev.avatarKey ?? null) === candidate.avatarKey &&
    areDocRefsEqual(normalizeDocRefs(prev.operatingDocs), candidate.operatingDocs) &&
    areDocRefsEqual(normalizeDocRefs(prev.businessDocs), candidate.businessDocs)
  );
}
