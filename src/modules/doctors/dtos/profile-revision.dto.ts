import { ApiProperty, ApiPropertyOptional, OmitType, PartialType, PickType } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { SubmitDoctorCredentialsDto } from './submit-credentials.dto';
import { SubmitFacilityLegalProfileDto } from './submit-facility-legal-profile.dto';

/**
 * Bản chỉnh sửa của bác sĩ: chỉ chuyên khoa, học hàm/học vị và giấy tờ.
 * Trường khác (bio, hạng lâm sàng...) bị forbidNonWhitelisted từ chối.
 */
export class SubmitDoctorRevisionDto extends PartialType(
  PickType(SubmitDoctorCredentialsDto, [
    'doctorName',
    'academicTitle',
    'specialty',
    'specialtyIds',
    'degreeId',
    'academicTitleId',
    'experienceYears',
    'credentials',
  ] as const),
) {}

/** Bản chỉnh sửa pháp lý của CSYT: trừ hotline (sửa ngay) và taxCode (bất biến theo hợp đồng). */
export class SubmitFacilityRevisionDto extends PartialType(
  OmitType(SubmitFacilityLegalProfileDto, ['hotline', 'taxCode'] as const),
) {}

export class ReviewProfileRevisionDto {
  @ApiProperty({ example: true })
  @IsBoolean({ message: 'Quyết định duyệt phải là true hoặc false' })
  approved!: boolean;

  @ApiPropertyOptional({ description: 'Bắt buộc khi từ chối' })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString({ message: 'Lý do từ chối phải là chuỗi ký tự' })
  @MaxLength(500, { message: 'Lý do từ chối tối đa 500 ký tự' })
  rejectionReason?: string;
}

export const REVISION_STATUSES = [
  'PENDING_FACILITY_REVIEW',
  'PENDING_ADMIN_REVIEW',
  'APPROVED',
  'REJECTED',
  'CANCELLED',
] as const;

export class ListProfileRevisionsQueryDto {
  @ApiPropertyOptional({ enum: ['DOCTOR', 'FACILITY'] })
  @IsOptional()
  @IsIn(['DOCTOR', 'FACILITY'], { message: 'Loại hồ sơ không hợp lệ' })
  subjectType?: 'DOCTOR' | 'FACILITY';

  @ApiPropertyOptional({ enum: REVISION_STATUSES })
  @IsOptional()
  @IsIn(REVISION_STATUSES, { message: 'Trạng thái bản chỉnh sửa không hợp lệ' })
  status?: (typeof REVISION_STATUSES)[number];

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: 'Số trang phải là số nguyên' })
  @Min(1, { message: 'Số trang tối thiểu là 1' })
  page?: number;

  @ApiPropertyOptional({ default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: 'Số bản ghi mỗi trang phải là số nguyên' })
  @Min(1, { message: 'Số bản ghi mỗi trang tối thiểu là 1' })
  @Max(100, { message: 'Số bản ghi mỗi trang tối đa là 100' })
  limit?: number;
}
