import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  Matches,
} from 'class-validator';

/**
 * 5 trạng thái vòng đời CSYT + ALL dùng cho bộ lọc trên /admin/facilities.
 * Thứ tự ưu tiên phân loại: SUSPENDED > ACTIVE > REJECTED > LEGAL_SUBMITTED > PENDING_LEGAL.
 */
export const ADMIN_FACILITY_ONBOARDING_STATUSES = [
  'ALL',
  'LEGAL_SUBMITTED',
  'PENDING_LEGAL',
  'ACTIVE',
  'REJECTED',
  'SUSPENDED',
] as const;

export type AdminFacilityOnboardingStatusFilter =
  (typeof ADMIN_FACILITY_ONBOARDING_STATUSES)[number];

/** 3 tiêu chí sắp xếp whitelist (rule VAL-SORT-BE-01). */
export const ADMIN_FACILITY_SORT_OPTIONS = [
  'WAIT_LONGEST',
  'NEWEST',
  'NAME_ASC',
] as const;

export type AdminFacilitySortOption =
  (typeof ADMIN_FACILITY_SORT_OPTIONS)[number];

/**
 * Query DTO cho GET /api/v1/admin/facilities (rule DEC-04, DEC-05, DEC-07).
 * Mọi tham số sai định dạng/ngoài whitelist đều bị chặn trả HTTP 422
 * kèm `invalidParams: [{ field, ... }]` trước khi vào tầng service.
 */
export class ListAdminFacilitiesQueryDto {
  @ApiPropertyOptional({
    description: 'Lọc theo verificationStatus gốc (tương thích ngược)',
    enum: ['PENDING', 'ACTIVE', 'SUSPENDED'],
  })
  @IsOptional()
  @IsString()
  status?: string;

  @ApiPropertyOptional({
    description:
      'Lọc theo trạng thái vòng đời CSYT (phân biệt hoa/thường). Mặc định LEGAL_SUBMITTED',
    enum: ADMIN_FACILITY_ONBOARDING_STATUSES,
    example: 'LEGAL_SUBMITTED',
  })
  @IsOptional()
  @IsIn(ADMIN_FACILITY_ONBOARDING_STATUSES as unknown as string[], {
    message:
      'Trạng thái lọc không hợp lệ (chỉ nhận ALL, LEGAL_SUBMITTED, PENDING_LEGAL, ACTIVE, REJECTED, SUSPENDED)',
  })
  onboardingStatus?: AdminFacilityOnboardingStatusFilter;

  @ApiPropertyOptional({
    description:
      'Tìm kiếm theo tên CSYT / tên người đại diện / email / SĐT / hotline',
    maxLength: 100,
    example: 'An Sinh',
  })
  @IsOptional()
  @Transform(({ value }) =>
    typeof value === 'string'
      ? value.normalize('NFC').replace(/[\u200B\u00A0]/g, ' ').trim()
      : value,
  )
  @IsString({ message: 'Từ khóa tìm kiếm phải là chuỗi ký tự' })
  @MaxLength(100, { message: 'Từ khóa tìm kiếm tối đa 100 ký tự' })
  search?: string;

  @ApiPropertyOptional({
    description: 'Sắp xếp: WAIT_LONGEST | NEWEST | NAME_ASC',
    enum: ADMIN_FACILITY_SORT_OPTIONS,
    example: 'WAIT_LONGEST',
  })
  @IsOptional()
  @IsIn(ADMIN_FACILITY_SORT_OPTIONS as unknown as string[], {
    message:
      'Tiêu chí sắp xếp không hợp lệ (chỉ nhận WAIT_LONGEST, NEWEST, NAME_ASC)',
  })
  sort?: AdminFacilitySortOption;

  @ApiPropertyOptional({
    description: 'Số trang (số nguyên dương >= 1)',
    example: 1,
  })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @Matches(/^\d+$/, {
    message: 'Trang phải là số nguyên dương (>= 1)',
  })
  page?: string | number;

  @ApiPropertyOptional({
    description: 'Số bản ghi mỗi trang (1..50, mặc định 10)',
    example: 10,
  })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @Matches(/^\d+$/, {
    message: 'Số bản ghi mỗi trang phải là số nguyên dương',
  })
  limit?: string | number;
}
