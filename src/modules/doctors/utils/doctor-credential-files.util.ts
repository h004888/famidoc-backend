import {
  BadRequestException,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  randomUUID,
} from 'crypto';
import {
  StorageService,
} from '../../../core/services/storage.service';
import {
  validateUploadedDocumentFile,
} from '../../../core/validation/document-file.validator';
import { normalizeUploadedFilename } from '../../../core/utils/filename-encoding.util';
import {
  toVietnamCalendarDate,
} from '../../../core/business/business-helpers';
import {
  DoctorCredentialType,
  type Prisma,
} from '@prisma/client';
import type {
  UploadedDoctorCredentialFiles,
} from '../services/interfaces/doctors.service.interface';
import type {
  SubmitDoctorCredentialsDto,
} from '../dtos/submit-credentials.dto';
import {
  cleanSingleLine,
} from './doctor-provision-validation.util';
import {
  DOCTOR_CREDENTIAL_FILE_MAX_BYTES,
  DOCTOR_CREDENTIAL_LABELS,
  DOCTOR_CREDENTIAL_MAX_FILES,
  type CredentialInvalidParam,
} from './doctor-credential-validation.util';

/** Một tệp scan của giấy tờ chuyên môn bác sĩ (lưu trong cột JSONB doctor_credentials.files). */
export interface DoctorCredentialFileEntry {
  id: string;
  fileKey: string;
  fileName: string;
  mimeType: string;
  size: number;
  uploadedAt: string;
}

export interface DoctorCredentialFilePlan {
  kept: DoctorCredentialFileEntry[];
  newFiles: Array<{
    file: Express.Multer.File;
    contentType: string;
    extension: string;
  }>;
}

export function resolveCredentialLabel(type: DoctorCredentialType): string {
  switch (type) {
    case DoctorCredentialType.PRACTICE_LICENSE_CCHN:
      return 'Chứng chỉ / Giấy phép hành nghề KBCB (CCHN/GPHN)';
    case DoctorCredentialType.DEGREE:
      return 'Bằng tốt nghiệp / chuyên môn';
    case DoctorCredentialType.FAMILY_MEDICINE_CERT:
      return 'Chứng chỉ / chứng nhận Y học gia đình';
  }
}

/** Lấy các tệp tải lên của một loại giấy tờ (hỗ trợ trường mới nhiều tệp + trường cũ 1 tệp). */
export function pickUploadedCredentialFiles(
  type: DoctorCredentialType,
  index: number,
  uploadedFiles?: UploadedDoctorCredentialFiles,
): Express.Multer.File[] {
  if (!uploadedFiles) return [];
  let files: Express.Multer.File[] = [];
  if (type === DoctorCredentialType.PRACTICE_LICENSE_CCHN) {
    files = [
      ...(uploadedFiles.cchnFiles ?? []),
      ...(uploadedFiles.cchnFile ?? []),
      ...(uploadedFiles.practiceLicenseFile ?? []),
    ];
  } else if (type === DoctorCredentialType.DEGREE) {
    files = [...(uploadedFiles.degreeFiles ?? []), ...(uploadedFiles.degreeFile ?? [])];
  } else if (type === DoctorCredentialType.FAMILY_MEDICINE_CERT) {
    files = [
      ...(uploadedFiles.familyMedicineFiles ?? []),
      ...(uploadedFiles.familyMedicineFile ?? []),
      ...(uploadedFiles.familyMedicineCertFile ?? []),
    ];
  }
  if (files.length === 0 && uploadedFiles.files?.[index]) {
    files = [uploadedFiles.files[index]];
  }
  return files;
}

/** Đọc danh sách tệp đã lưu; dữ liệu cũ chỉ có 1 fileKey → tự sinh 1 bản ghi "legacy". */
export function readDoctorCredentialFiles(credential: any): DoctorCredentialFileEntry[] {
  const raw = Array.isArray(credential?.files) ? credential.files : [];
  const entries: DoctorCredentialFileEntry[] = raw
    .filter((item: unknown) => item && typeof item === 'object')
    .map((item: Record<string, unknown>) => ({
      id: typeof item.id === 'string' ? item.id : '',
      fileKey: typeof item.fileKey === 'string' ? item.fileKey : '',
      fileName: typeof item.fileName === 'string' ? item.fileName : 'tai-lieu.pdf',
      mimeType: typeof item.mimeType === 'string' ? item.mimeType : 'application/pdf',
      size: Number(item.size ?? 0) || 0,
      uploadedAt:
        typeof item.uploadedAt === 'string' ? item.uploadedAt : new Date(0).toISOString(),
    }))
    .filter((entry: DoctorCredentialFileEntry) => entry.id && entry.fileKey);
  if (entries.length > 0) return entries;
  if (credential?.fileKey) {
    const ext = /\.(png|jpe?g)$/i.exec(credential.fileKey)?.[1]?.toLowerCase();
    return [
      {
        id: 'legacy',
        fileKey: credential.fileKey,
        fileName: `${String(credential.credentialType ?? 'tai-lieu').toLowerCase()}.${ext ?? 'pdf'}`,
        mimeType: ext ? (ext === 'png' ? 'image/png' : 'image/jpeg') : 'application/pdf',
        size: 0,
        uploadedAt: new Date(0).toISOString(),
      },
    ];
  }
  return [];
}

/**
 * Lập kế hoạch tệp cho từng giấy tờ TRƯỚC khi tải lên kho: tệp giữ lại + tệp mới,
 * kiểm tra 1–5 tệp/giấy tờ, định dạng (chữ ký tệp PDF/PNG/JPEG) và dung lượng.
 */
export function planDoctorCredentialFiles(
  dto: SubmitDoctorCredentialsDto,
  existingCredentials: any[],
  uploadedFiles?: UploadedDoctorCredentialFiles,
): { plans: DoctorCredentialFilePlan[]; errors: CredentialInvalidParam[] } {
  const existingByType = new Map<DoctorCredentialType, any>(
    (existingCredentials ?? []).map((c: any) => [c.credentialType, c]),
  );
  const errors: CredentialInvalidParam[] = [];
  const plans = (dto.credentials ?? []).map((item, index) => {
    const label = DOCTOR_CREDENTIAL_LABELS[item.credentialType] ?? 'giấy tờ';
    const field = `credentials.${index}.files`;
    const existing = readDoctorCredentialFiles(existingByType.get(item.credentialType));
    const uploads = pickUploadedCredentialFiles(item.credentialType, index, uploadedFiles);

    let kept: DoctorCredentialFileEntry[];
    if (Array.isArray(item.keepFileIds)) {
      const keepIds = new Set(item.keepFileIds);
      kept = existing.filter((entry) => keepIds.has(entry.id));
    } else {
      // Client cũ: có tệp mới → thay toàn bộ; không có → giữ nguyên tệp đã nộp.
      kept = uploads.length > 0 ? [] : existing;
    }

    const newFiles: DoctorCredentialFilePlan['newFiles'] = [];
    uploads.forEach((file, fileIndex) => {
      try {
        const validated = validateUploadedDocumentFile(file, {
          maxBytes: DOCTOR_CREDENTIAL_FILE_MAX_BYTES,
          label: `Tệp "${file.originalname || `số ${fileIndex + 1}`}" của ${label}`,
        });
        newFiles.push({ file, contentType: validated.contentType, extension: validated.extension });
      } catch (err: any) {
        errors.push({
          field,
          issue: 'invalid_file',
          message: err?.message || `Tệp scan ${label} không hợp lệ.`,
        });
      }
    });

    const total = kept.length + uploads.length;
    if (total === 0) {
      errors.push({
        field,
        issue: 'required',
        message: `Vui lòng tải lên ít nhất 1 tệp scan (PDF, PNG hoặc JPEG) cho ${label}.`,
      });
    } else if (total > DOCTOR_CREDENTIAL_MAX_FILES) {
      errors.push({
        field,
        issue: 'too_many_files',
        message: `${label} chỉ được tối đa ${DOCTOR_CREDENTIAL_MAX_FILES} tệp scan (hiện có ${total} tệp).`,
      });
    }
    return { kept, newFiles };
  });
  return { plans, errors };
}

export async function uploadAndPrepareDoctorCredentials(
  storage: StorageService | undefined,
  logger: Logger,
  actualDoctorId: string,
  dto: SubmitDoctorCredentialsDto,
  plans: DoctorCredentialFilePlan[],
  folder = `doctor-credentials/${actualDoctorId}`,
) {
  const preparedCredentials: Array<{
    id: string;
    doctorId: string;
    credentialType: DoctorCredentialType;
    certificateNumber: string;
    issueDate: Date;
    issuingAuthority: string;
    fileKey: string;
    fileUrl: string;
    files: Prisma.InputJsonValue;
    facilityVerified: boolean;
    platformApproved: boolean;
    rejectionReason: null;
  }> = [];

  for (let i = 0; i < dto.credentials.length; i++) {
    const item = dto.credentials[i];
    const plan = plans[i];
    const label = resolveCredentialLabel(item.credentialType);
    const credId = randomUUID();
    const files: DoctorCredentialFileEntry[] = [...plan.kept];

    if (plan.newFiles.length > 0 && !storage) {
      throw new ServiceUnavailableException('Kho lưu trữ chưa sẵn sàng.');
    }
    for (const upload of plan.newFiles) {
      try {
        const fileKey = await storage!.uploadFile(
          {
            ...upload.file,
            mimetype: upload.contentType,
            originalname: `${item.credentialType.toLowerCase()}-${randomUUID()}.${upload.extension}`,
          },
          folder,
        );
        const normalizedName = normalizeUploadedFilename(upload.file.originalname);
        const originalName =
          normalizedName
            ? normalizedName.slice(0, 240)
            : `${item.credentialType.toLowerCase()}.${upload.extension}`;
        files.push({
          id: randomUUID(),
          fileKey,
          fileName: originalName,
          mimeType: upload.contentType,
          size: Number(upload.file.size ?? upload.file.buffer?.length ?? 0),
          uploadedAt: new Date().toISOString(),
        });
      } catch (err: any) {
        logger.error(
          `Upload chứng chỉ bác sĩ (${item.credentialType}) thất bại: ${err?.message || err}`,
        );
        throw new ServiceUnavailableException(
          `Không thể lưu tệp ${label} lên hệ thống lưu trữ.`,
        );
      }
    }

    if (files.length === 0) {
      throw new BadRequestException(
        `Vui lòng tải lên tệp scan (PDF, PNG hoặc JPEG) cho ${label}.`,
      );
    }

    preparedCredentials.push({
      id: credId,
      doctorId: actualDoctorId,
      credentialType: item.credentialType,
      certificateNumber: cleanSingleLine(item.certificateNumber),
      issueDate: toVietnamCalendarDate(item.issueDate) ?? new Date(item.issueDate),
      issuingAuthority: cleanSingleLine(item.issuingAuthority),
      fileKey: files[0].fileKey,
      fileUrl: `/api/v1/doctors/${actualDoctorId}/credentials/${credId}/file`,
      files: files as unknown as Prisma.InputJsonValue,
      facilityVerified: false,
      platformApproved: false,
      rejectionReason: null,
    });
  }

  return preparedCredentials;
}
