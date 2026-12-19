import { ForbiddenException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import type { AuthenticatedUser } from '../auth/authenticated-request';

export interface ContractParties {
  id: string;
  familyId: string;
  contractNumber?: string | null;
  careGroupName?: string | null;
  homeVisitAddress?: string | null;
  doctor?: { userId: string } | null;
  facility: { userId: string };
  familyUnit: { representativeUserId: string };
}
export function getContractSignerRole(
  contract: ContractParties,
  actor: AuthenticatedUser,
) {
  if (actor.role === 'ADMIN') return 'ADMIN' as const;
  if (
    actor.role === 'FAMILY_REP' &&
    contract.familyUnit.representativeUserId === actor.id
  )
    return 'FAMILY_REP' as const;
  if (
    actor.role === 'HEALTHCARE_FACILITY' &&
    contract.facility.userId === actor.id
  )
    return 'HEALTHCARE_FACILITY' as const;
  if (actor.role === 'DOCTOR' && contract.doctor?.userId === actor.id)
    return 'ASSIGNED_DOCTOR' as const;
  throw new ForbiddenException('Bạn không phải là một bên của hợp đồng này');
}
export function createTermsHash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}
export function todayInVietnam(now = new Date()): Date {
  const date = new Date(now.getTime() + 7 * 3600000);
  return new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
  );
}
export function toVietnamCalendarDate(raw: string): Date | null {
  const trimmed = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const [year, month, day] = trimmed.split('-').map(Number);
    const utcDate = new Date(Date.UTC(year, month - 1, day));
    if (
      utcDate.getUTCFullYear() !== year ||
      utcDate.getUTCMonth() !== month - 1 ||
      utcDate.getUTCDate() !== day
    ) {
      return null;
    }
    return utcDate;
  }
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) {
    return null;
  }
  return todayInVietnam(parsed);
}
export function getVietnamMonthWindow(year: number, month: number) {
  return {
    start: new Date(Date.UTC(year, month - 1, 1) - 7 * 3600000),
    end: new Date(Date.UTC(year, month, 1) - 7 * 3600000),
  };
}
// Ngày 22 hằng tháng: chốt số liệu và lập bảng quyết toán cho tháng trước.
export const SETTLEMENT_RELEASE_DAY = 22;
// Ngày 25 hằng tháng: Admin thực hiện chi trả cho CSYT.
export const SETTLEMENT_PAYOUT_DAY = 25;
export function getSettlementReleaseDateParts(year: number, month: number) {
  const releaseYear = month === 12 ? year + 1 : year;
  const releaseMonth = month === 12 ? 1 : month + 1;
  return {
    year: releaseYear,
    month: releaseMonth,
    day: SETTLEMENT_RELEASE_DAY,
  };
}
export function getSettlementEligibleDate(year: number, month: number): Date {
  const {
    year: releaseYear,
    month: releaseMonth,
    day,
  } = getSettlementReleaseDateParts(year, month);
  return new Date(
    Date.UTC(releaseYear, releaseMonth - 1, day) - 7 * 3600000,
  );
}
export function formatSettlementReleaseDateVi(
  year: number,
  month: number,
): string {
  const {
    year: releaseYear,
    month: releaseMonth,
    day,
  } = getSettlementReleaseDateParts(year, month);
  return `${String(day).padStart(2, '0')}/${String(releaseMonth).padStart(2, '0')}/${releaseYear}`;
}
export function isSettlementPeriodEligible(
  year: number,
  month: number,
  now = new Date(),
): boolean {
  const vnNow = new Date(now.getTime() + 7 * 3600000);
  const currentIndex = vnNow.getUTCFullYear() * 12 + (vnNow.getUTCMonth() + 1);
  const release = getSettlementReleaseDateParts(year, month);
  const releaseIndex = release.year * 12 + release.month;
  if (currentIndex > releaseIndex) return true;
  if (currentIndex < releaseIndex) return false;
  return vnNow.getUTCDate() >= release.day;
}
export async function writeBusinessAudit(
  tx: Prisma.TransactionClient,
  actorId: string,
  action: string,
  resourceName: string,
  resourceId: string,
) {
  await tx.auditLog.create({
    data: {
      actorUserId: actorId,
      action,
      resourceName,
      resourceId,
      clientIp: 'unknown',
    },
  });
}
function formatContractTagContent(
  content: string,
  careGroupName?: string | null,
  contractNumber?: string | null,
): string {
  const groupLabel = careGroupName?.trim();
  const codeLabel = contractNumber?.trim();
  const contractTag =
    groupLabel && codeLabel
      ? `[${groupLabel} / ${codeLabel}]`
      : groupLabel
        ? `[${groupLabel}]`
        : codeLabel
          ? `[${codeLabel}]`
          : '';
  return contractTag && !content.includes(contractTag)
    ? `${contractTag} ${content}`
    : content;
}

export interface NotifyContractPartiesOptions {
  excludeUserIds?: Array<string | null | undefined>;
  referenceId?: string;
}

export interface NotifyAdminsOptions {
  excludeUserIds?: Array<string | null | undefined>;
  referenceId?: string;
  contractNumber?: string | null;
  careGroupName?: string | null;
}

export async function notifyContractParties(
  tx: Prisma.TransactionClient,
  contract: ContractParties,
  title: string,
  content: string,
  type: string,
  options?: NotifyContractPartiesOptions,
) {
  const excluded = new Set(
    (options?.excludeUserIds ?? []).filter((id): id is string => Boolean(id)),
  );
  const userIds = [
    contract.familyUnit.representativeUserId,
    contract.facility.userId,
    contract.doctor?.userId,
  ].filter(
    (id): id is string =>
      typeof id === 'string' && id.length > 0 && !excluded.has(id),
  );
  const users = new Set(userIds);
  if (users.size === 0) return;
  const finalContent = formatContractTagContent(
    content,
    contract.careGroupName,
    contract.contractNumber,
  );
  // Chỉ thông báo trạng thái nghiệp vụ; không đưa chẩn đoán/bệnh án vào thông báo chung.
  await tx.notification.createMany({
    data: [...users].map((userId) => ({
      userId,
      title,
      content: finalContent,
      type,
      referenceId: options?.referenceId ?? contract.id,
    })),
  });
}

/** Gửi thông báo in-app tới toàn bộ tài khoản ADMIN đang hoạt động. */
export async function notifyAdmins(
  tx: Prisma.TransactionClient,
  title: string,
  content: string,
  type: string,
  options?: NotifyAdminsOptions,
) {
  if (!tx.user?.findMany || !tx.notification?.createMany) return;
  const excluded = new Set(
    (options?.excludeUserIds ?? []).filter((id): id is string => Boolean(id)),
  );
  const admins = await tx.user.findMany({
    where: { role: 'ADMIN', status: 'ACTIVE' },
    select: { id: true },
  });
  const adminIds = admins
    .map((admin) => admin.id)
    .filter((id) => !excluded.has(id));
  if (adminIds.length === 0) return;
  const finalContent = formatContractTagContent(
    content,
    options?.careGroupName,
    options?.contractNumber,
  );
  await tx.notification.createMany({
    data: adminIds.map((userId) => ({
      userId,
      title,
      content: finalContent,
      type,
      referenceId: options?.referenceId,
    })),
  });
}

export const PLACEHOLDER_HOME_ADDRESS = 'Chưa cập nhật địa chỉ';

export function isValidHomeVisitAddress(
  address?: string | null,
): address is string {
  if (typeof address !== 'string') return false;
  const trimmed = address.trim();
  if (!trimmed) return false;
  return (
    trimmed.toLocaleLowerCase('vi') !==
    PLACEHOLDER_HOME_ADDRESS.toLocaleLowerCase('vi')
  );
}
