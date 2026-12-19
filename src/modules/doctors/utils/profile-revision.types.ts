import type { DoctorCredentialType, DoctorDegree } from '@prisma/client';
import type { DoctorCredentialFileEntry } from './doctor-credential-files.util';
import type { FacilityLegalStoredEntry } from './facility-legal-files.util';

export const PENDING_REVISION_STATUSES = [
  'PENDING_FACILITY_REVIEW',
  'PENDING_ADMIN_REVIEW',
] as const;

export interface RevisionCredential {
  credentialType: DoctorCredentialType;
  certificateNumber: string;
  /** YYYY-MM-DD */
  issueDate: string;
  issuingAuthority: string;
  files: DoctorCredentialFileEntry[];
}

export interface DoctorRevisionChanges {
  doctorName?: string;
  specialty?: string;
  specialtyIds?: string[];
  /** Tên mọi chuyên khoa đề xuất, chuyên khoa chính đứng đầu (để người duyệt so sánh). */
  specialtyNames?: string[];
  academicTitle?: string;
  degreeId?: string | null;
  academicTitleId?: string | null;
  doctorDegree?: DoctorDegree;
  experienceYears?: number;
  credentials?: RevisionCredential[];
}

export const FACILITY_REVISION_TEXT_FIELDS = [
  'facilityName',
  'address',
  'provinceName',
  'wardName',
  'representativeName',
  'licenseNumber',
  'licenseIssuer',
  'licenseDate',
  'taxCode',
  'bankName',
  'bankBin',
  'bankCode',
  'bankAccountNumber',
  'bankAccountHolder',
] as const;

export type FacilityRevisionTextField =
  (typeof FACILITY_REVISION_TEXT_FIELDS)[number];

export type FacilityRevisionChanges = Partial<
  Record<FacilityRevisionTextField, string | null>
> & {
  operatingFiles?: FacilityLegalStoredEntry[];
  businessFiles?: FacilityLegalStoredEntry[];
};

/** Tệp được tải mới cùng bản chỉnh sửa; bị xóa khi bản bị từ chối hoặc hủy. */
export interface RevisionUploadedFile {
  slot: string;
  id: string;
  fileKey: string;
  fileName: string;
  mimeType: string;
  size: number;
}

export function readRevisionUploads(value: unknown): RevisionUploadedFile[] {
  return Array.isArray(value) ? (value as RevisionUploadedFile[]) : [];
}
