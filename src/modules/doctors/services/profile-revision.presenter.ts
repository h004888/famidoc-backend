import { DoctorCredentialType } from '@prisma/client';
import {
  FACILITY_REVISION_TEXT_FIELDS,
  readRevisionUploads,
  type DoctorRevisionChanges,
  type FacilityRevisionChanges,
  type FacilityRevisionTextField,
  type RevisionCredential,
} from '../utils/profile-revision.types';

export interface RevisionFileView {
  id: string;
  fileName: string;
  mimeType: string;
  size: number;
  fileUrl: string;
}

export interface RevisionChangeView {
  field: string;
  label: string;
  currentValue: string;
  proposedValue: string;
  currentFiles?: string[];
  files?: RevisionFileView[];
}

const CREDENTIAL_LABELS: Record<DoctorCredentialType, string> = {
  PRACTICE_LICENSE_CCHN: 'Chứng chỉ hành nghề (CCHN)',
  DEGREE: 'Bằng tốt nghiệp / chuyên môn',
  FAMILY_MEDICINE_CERT: 'Chứng chỉ Y học gia đình',
};

const FACILITY_LABELS: Record<FacilityRevisionTextField, string> = {
  facilityName: 'Tên cơ sở y tế',
  address: 'Địa chỉ trụ sở',
  provinceName: 'Tỉnh/Thành phố',
  wardName: 'Phường/Xã',
  representativeName: 'Người đại diện',
  licenseNumber: 'Số giấy phép hoạt động',
  licenseIssuer: 'Nơi cấp giấy phép',
  licenseDate: 'Ngày cấp giấy phép',
  taxCode: 'Mã số thuế',
  bankName: 'Ngân hàng',
  bankBin: 'Mã BIN ngân hàng',
  bankCode: 'Mã ngân hàng',
  bankAccountNumber: 'Số tài khoản',
  bankAccountHolder: 'Chủ tài khoản',
};

const describeCredential = (value?: Partial<RevisionCredential>) =>
  value?.certificateNumber
    ? `Số ${value.certificateNumber} · cấp ngày ${value.issueDate?.split('-').reverse().join('/')} · ${value.issuingAuthority}`
    : 'Chưa có';

const toFileViews = (
  revisionId: string,
  files: Array<{ id: string; fileName: string; mimeType: string; size: number }>,
): RevisionFileView[] =>
  files.map((file) => ({
    id: file.id,
    fileName: file.fileName,
    mimeType: file.mimeType,
    size: file.size,
    fileUrl: `/api/v1/profile-revisions/${revisionId}/files/${file.id}`,
  }));

/**
 * Bảng so sánh cũ/mới cho màn duyệt. `current` là giá trị hiện hành lúc mở khi
 * bản còn chờ duyệt, hoặc giá trị lúc gửi với bản đã đóng.
 */
/** Liệt kê đủ chuyên khoa để thay đổi chuyên khoa phụ không bị ẩn. */
function describeSpecialties(names: unknown, primary: unknown): string {
  if (Array.isArray(names) && names.length > 1) {
    return [`${names[0]} (chính)`, ...names.slice(1)].join(', ');
  }
  if (Array.isArray(names) && names.length === 1) return String(names[0]);
  return typeof primary === 'string' && primary ? primary : 'Chưa có';
}

export function buildRevisionChanges(
  revision: { id: string; subjectType: string; proposedChanges: unknown },
  current: Record<string, unknown>,
): RevisionChangeView[] {
  const views: RevisionChangeView[] = [];
  const text = (value: unknown) =>
    typeof value === 'string' && value ? value : 'Chưa có';

  if (revision.subjectType === 'DOCTOR') {
    const changes = revision.proposedChanges as DoctorRevisionChanges;
    if (changes.doctorName !== undefined) {
      views.push({
        field: 'doctorName',
        label: 'Họ và tên bác sĩ',
        currentValue: text(current.doctorName),
        proposedValue: text(changes.doctorName),
      });
    }
    if (changes.specialty !== undefined) {
      views.push({
        field: 'specialty',
        label: 'Chuyên khoa',
        currentValue: describeSpecialties(current.specialtyNames, current.specialty),
        proposedValue: describeSpecialties(
          changes.specialtyNames,
          changes.specialty,
        ),
      });
    }
    if (changes.academicTitle !== undefined) {
      views.push({
        field: 'academicTitle',
        label: 'Học hàm / học vị',
        currentValue: text(current.academicTitle),
        proposedValue: text(changes.academicTitle),
      });
    }
    if (changes.experienceYears !== undefined) {
      views.push({
        field: 'experienceYears',
        label: 'Số năm kinh nghiệm',
        currentValue:
          typeof current.experienceYears === 'number'
            ? `${current.experienceYears} năm`
            : 'Chưa có',
        proposedValue: `${changes.experienceYears} năm`,
      });
    }
    const currentCredentials = (current.credentials ?? []) as RevisionCredential[];
    for (const item of changes.credentials ?? []) {
      const before = currentCredentials.find(
        (c) => c.credentialType === item.credentialType,
      );
      views.push({
        field: `credentials.${item.credentialType}`,
        label: CREDENTIAL_LABELS[item.credentialType],
        currentValue: describeCredential(before),
        proposedValue: describeCredential(item),
        currentFiles: (before?.files ?? []).map((file) => file.fileName),
        files: toFileViews(revision.id, item.files),
      });
    }
    return views;
  }

  const changes = revision.proposedChanges as FacilityRevisionChanges;
  for (const field of FACILITY_REVISION_TEXT_FIELDS) {
    if (changes[field] === undefined) continue;
    views.push({
      field,
      label: FACILITY_LABELS[field],
      currentValue: text(current[field]),
      proposedValue: text(changes[field]),
    });
  }
  for (const [field, label] of [
    ['operatingFiles', 'Bản scan Giấy phép hoạt động KBCB'],
    ['businessFiles', 'Bản scan Giấy phép kinh doanh'],
  ] as const) {
    const files = changes[field];
    if (!files) continue;
    const before = (current[field] ?? []) as Array<{ fileName: string }>;
    views.push({
      field,
      label,
      currentValue: before.map((f) => f.fileName).join(', ') || 'Chưa có',
      proposedValue: files.map((f) => f.fileName).join(', '),
      currentFiles: before.map((f) => f.fileName),
      files: toFileViews(revision.id, files),
    });
  }
  return views;
}

export interface ProfileRevisionView {
  id: string;
  subjectType: string;
  subjectId: string | null;
  subjectName: string;
  facilityName: string | null;
  status: string;
  rejectionReason: string | null;
  cancelReason: string | null;
  createdAt: Date;
  updatedAt: Date;
  facilityReviewedAt: Date | null;
  adminReviewedAt: Date | null;
  changes: RevisionChangeView[];
}

export function toRevisionView(
  revision: any,
  current: Record<string, unknown>,
): ProfileRevisionView {
  return {
    id: revision.id,
    subjectType: revision.subjectType,
    subjectId: revision.doctorId ?? revision.facilityId ?? null,
    subjectName:
      revision.doctor?.doctorName ?? revision.facility?.facilityName ?? '',
    facilityName:
      revision.doctor?.facility?.facilityName ??
      revision.facility?.facilityName ??
      null,
    status: revision.status,
    rejectionReason: revision.rejectionReason ?? null,
    cancelReason: revision.cancelReason ?? null,
    createdAt: revision.createdAt,
    updatedAt: revision.updatedAt,
    facilityReviewedAt: revision.facilityReviewedAt ?? null,
    adminReviewedAt: revision.adminReviewedAt ?? null,
    changes: buildRevisionChanges(revision, current),
  };
}

export { readRevisionUploads };
