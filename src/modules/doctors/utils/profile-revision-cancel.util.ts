import type { Prisma } from '@prisma/client';
import type { StorageService } from '../../../core/services/storage.service';
import {
  PENDING_REVISION_STATUSES,
  readRevisionUploads,
} from './profile-revision.types';

export type RevisionSubject =
  | { doctorId: string }
  | { facilityId: string }
  | { userId: string };

/**
 * Hủy bản chỉnh sửa đang chờ trong cùng transaction với thay đổi trạng thái
 * (đình chỉ, thay thế bác sĩ). Trả về key tệp cần dọn SAU khi commit.
 */
export async function cancelPendingProfileRevisions(
  tx: Prisma.TransactionClient,
  subject: RevisionSubject,
  reason: string,
): Promise<string[]> {
  if (!tx.profileRevisionRequest?.findMany) return [];
  const where: Prisma.ProfileRevisionRequestWhereInput = {
    status: { in: [...PENDING_REVISION_STATUSES] },
    ...('userId' in subject
      ? {
          OR: [
            { doctor: { userId: subject.userId } },
            { facility: { userId: subject.userId } },
          ],
        }
      : subject),
  };
  const pending = await tx.profileRevisionRequest.findMany({
    where,
    select: { id: true, proposedFiles: true },
  });
  if (!pending.length) return [];

  await tx.profileRevisionRequest.updateMany({
    where: { id: { in: pending.map((row) => row.id) } },
    data: { status: 'CANCELLED', cancelReason: reason, updatedAt: new Date() },
  });
  return pending.flatMap((row) =>
    readRevisionUploads(row.proposedFiles).map((file) => file.fileKey),
  );
}

/** Dọn tệp mồ côi (best-effort); lỗi xóa không làm hỏng thao tác chính. */
export async function deleteStoredFilesQuietly(
  storage: StorageService | undefined,
  keys: string[],
): Promise<void> {
  if (!storage) return;
  await Promise.all(
    keys.map((key) => storage.deleteFile(key).catch(() => undefined)),
  );
}
