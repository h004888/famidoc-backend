import { BadRequestException } from '@nestjs/common';
import {
  todayInVietnam,
  toVietnamCalendarDate,
} from '../../../core/business/business-helpers';
import {
  DoctorErrorCode,
  ValidationIssue,
} from '../../../core/constants/error-codes.constant';
import { BusinessConflictException } from '../../../core/exceptions/api.exception';
import type { PrismaService } from '../../../core/database/prisma.service';
import {
  FACILITY_LICENSE_MIN_DATE,
  getTaxCodeVariants,
  isFacilityLegalPlaceholder,
} from './facility-legal-normalize.util';

export function assertFacilityLicenseDate(value: string): Date {
  const parsed = toVietnamCalendarDate(value);
  const error = !parsed
    ? 'Ngày cấp giấy phép hoạt động không hợp lệ'
    : parsed > todayInVietnam()
      ? 'Ngày cấp giấy phép hoạt động không được ở tương lai'
      : parsed < new Date(`${FACILITY_LICENSE_MIN_DATE}T00:00:00.000Z`)
        ? 'Ngày cấp giấy phép hoạt động không được trước ngày 01/01/1950'
        : null;
  if (error || !parsed) {
    throw new BadRequestException(
      error ?? 'Ngày cấp giấy phép hoạt động không hợp lệ',
    );
  }
  return parsed;
}

export function assertNoFacilityLegalPlaceholder(values: unknown[]): void {
  if (values.some((value) => isFacilityLegalPlaceholder(value))) {
    throw new BadRequestException(
      'Hồ sơ pháp lý chứa giá trị giữ chỗ của hệ thống (PENDING_/CHƯA_CẬP_NHẬT). Vui lòng nhập thông tin thật.',
    );
  }
}

/** Số GPHĐ, mã số thuế và tên cơ sở không được trùng với cơ sở khác. */
export async function assertFacilityLegalIdentityAvailable(
  prisma: PrismaService,
  facilityId: string,
  identity: {
    licenseNumber?: string;
    taxCode?: string;
    facilityName?: string;
  },
): Promise<void> {
  const conflict = (
    errorCode: DoctorErrorCode,
    field: string,
    message: string,
  ) =>
    new BusinessConflictException(errorCode, message, message, {
      invalidParams: [{ field, message, issue: ValidationIssue.DUPLICATE }],
    });

  if (identity.licenseNumber) {
    const owner = await prisma.healthcareFacility.findFirst({
      where: {
        licenseNumber: {
          equals: identity.licenseNumber.trim(),
          mode: 'insensitive',
        },
        id: { not: facilityId },
      },
      select: { id: true },
    });
    if (owner) {
      throw conflict(
        DoctorErrorCode.FACILITY_LICENSE_NUMBER_ALREADY_EXISTS,
        'licenseNumber',
        'Số giấy phép hoạt động khám chữa bệnh đã được đăng ký bởi cơ sở y tế khác',
      );
    }
  }

  if (identity.taxCode) {
    const owner = await prisma.healthcareFacility.findFirst({
      where: {
        taxCode: { in: getTaxCodeVariants(identity.taxCode.trim()) },
        id: { not: facilityId },
      },
      select: { id: true },
    });
    if (owner) {
      throw conflict(
        DoctorErrorCode.FACILITY_TAX_CODE_ALREADY_EXISTS,
        'taxCode',
        'Mã số thuế doanh nghiệp đã được đăng ký bởi cơ sở y tế khác',
      );
    }
  }

  if (identity.facilityName) {
    const owner = await prisma.healthcareFacility.findFirst({
      where: {
        facilityName: {
          equals: identity.facilityName.trim(),
          mode: 'insensitive',
        },
        id: { not: facilityId },
      },
      select: { id: true },
    });
    if (owner) {
      throw conflict(
        DoctorErrorCode.FACILITY_NAME_ALREADY_EXISTS,
        'facilityName',
        'Tên cơ sở y tế đã được đăng ký bởi cơ sở y tế khác',
      );
    }
  }
}
