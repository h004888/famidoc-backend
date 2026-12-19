import {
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
import type {
  FacilityLegalDocumentEntry,
  FacilityLegalDocumentType,
} from '../services/interfaces/doctors.service.interface';

export type FacilityLegalStoredEntry = FacilityLegalDocumentEntry & {
  fileKey: string;
};

/**
 * Đọc danh sách tệp scan đã lưu (JSON) và tự sinh bản ghi cho dữ liệu cũ
 * chỉ có 1 fileKey (trước khi hỗ trợ nhiều tệp).
 */
export function readFacilityLegalEntries(
  facility: {
    legalDocumentFiles?: unknown;
    businessLicenseFiles?: unknown;
    legalDocumentKey?: string | null;
    businessLicenseKey?: string | null;
  },
  type: FacilityLegalDocumentType,
): FacilityLegalStoredEntry[] {
  const raw =
    type === 'business'
      ? facility.businessLicenseFiles
      : facility.legalDocumentFiles;
  const parsed = Array.isArray(raw) ? raw : [];
  const entries = parsed
    .filter((item) => item && typeof item === 'object')
    .map((item) => {
      const record = item as Record<string, unknown>;
      return {
        id: String(record.id ?? ''),
        fileKey: String(record.fileKey ?? ''),
        fileName: String(record.fileName ?? 'tai-lieu.pdf'),
        mimeType: String(record.mimeType ?? 'application/pdf'),
        size: Number(record.size ?? 0),
        uploadedAt: String(record.uploadedAt ?? new Date(0).toISOString()),
      };
    })
    .filter((entry) => entry.id && entry.fileKey);

  if (entries.length > 0) {
    return entries;
  }

  const legacyKey =
    type === 'business'
      ? facility.businessLicenseKey
      : facility.legalDocumentKey;
  if (!legacyKey) {
    return [];
  }
  return [
    {
      id: `legacy-${type}`,
      fileKey: legacyKey,
      fileName:
        type === 'business'
          ? 'giay-phep-kinh-doanh.pdf'
          : 'giay-phep-hoat-dong.pdf',
      mimeType: 'application/pdf',
      size: 0,
      uploadedAt: new Date(0).toISOString(),
    },
  ];
}

export async function uploadFacilityLegalFiles(
  storage: StorageService | undefined,
  logger: Logger,
  facilityId: string,
  files: Express.Multer.File[],
  type: FacilityLegalDocumentType,
  folder = `facility-legal/${facilityId}`,
): Promise<FacilityLegalStoredEntry[]> {
  if (files.length === 0) return [];
  if (!storage) {
    throw new ServiceUnavailableException('Kho lưu trữ chưa sẵn sàng.');
  }
  const label =
    type === 'business'
      ? 'Bản scan Giấy phép kinh doanh'
      : 'Bản scan Giấy phép hoạt động KBCB';
  const entries: FacilityLegalStoredEntry[] = [];

  for (const file of files) {
    const validated = validateUploadedDocumentFile(file, {
      maxBytes: 10 * 1024 * 1024,
      label,
    });
    const normalizedName = normalizeUploadedFilename(file.originalname);
    const originalName =
      normalizedName
        ? normalizedName.slice(0, 240)
        : `${type}-license.${validated.extension}`;
    try {
      const fileKey = await storage.uploadFile(
        {
          ...file,
          mimetype: validated.contentType,
          originalname: `${type}-license-${randomUUID()}.${validated.extension}`,
        },
        folder,
      );
      entries.push({
        id: randomUUID(),
        fileKey,
        fileName: originalName,
        mimeType: validated.contentType,
        size: Number(file.size ?? 0),
        uploadedAt: new Date().toISOString(),
      });
    } catch (err: any) {
      logger.error(
        `Upload ${label} CSYT (${facilityId}) thất bại: ${err?.message || err}`,
      );
      throw new ServiceUnavailableException(
        `Không thể lưu ${label.toLowerCase()}.`,
      );
    }
  }

  return entries;
}
