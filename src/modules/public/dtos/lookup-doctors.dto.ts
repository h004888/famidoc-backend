import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { DoctorClinicalTier } from '@prisma/client';
import type {
  DoctorPriceGroup,
  FacilityTier,
} from '../../pricing-policy/pricing-tiers';
import { SortOrder } from './search-public-packages.dto';

export enum DoctorSortBy {
  RATING_AVG = 'ratingAvg',
  EXPERIENCE_YEARS = 'experienceYears',
  DOCTOR_NAME = 'doctorName',
}

export class LookupDoctorDirectoryDto {
  @ApiPropertyOptional({
    description: 'Từ khóa tìm kiếm theo tên bác sĩ, chuyên khoa hoặc tiểu sử',
    example: 'Nguyễn Văn A',
  })
  @IsOptional()
  @IsString()
  search?: string;

  @ApiPropertyOptional({
    description: 'Lọc theo ID cơ sở y tế trực thuộc',
    example: '3fa85f64-5717-4562-b3fc-2c963f66afa6',
  })
  @IsOptional()
  @IsUUID('4')
  facilityId?: string;

  @ApiPropertyOptional({
    description: 'Lọc theo chuyên khoa y tế',
    example: 'Y học gia đình',
  })
  @IsOptional()
  @IsString()
  specialty?: string;

  @ApiPropertyOptional({
    description: 'Lọc theo UUID chuyên khoa chuẩn hóa',
  })
  @IsOptional()
  @IsUUID('4')
  specialtyId?: string;

  @ApiPropertyOptional({
    description: 'Lọc theo học hàm / học vị (PGS, CKII, ThS, CKI, BSNT...)',
    example: 'CKII',
  })
  @IsOptional()
  @IsString()
  academicTitle?: string;

  @ApiPropertyOptional({
    description: 'Lọc theo tỉnh/thành phố của cơ sở y tế',
    example: 'Hà Nội',
  })
  @IsOptional()
  @IsString()
  city?: string;

  @ApiPropertyOptional({
    description: 'Số năm kinh nghiệm tối thiểu',
    example: 5,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  minExperienceYears?: number;

  @ApiPropertyOptional({
    description: 'Lọc theo phân hạng bác sĩ (JUNIOR, STANDARD, SENIOR)',
    enum: DoctorClinicalTier,
  })
  @IsOptional()
  @IsEnum(DoctorClinicalTier)
  clinicalTier?: DoctorClinicalTier;

  @ApiPropertyOptional({ example: 'STANDARD_CLINIC', description: 'Lọc theo hạng CSYT (đã được xác nhận)' })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(40)
  facilityTier?: FacilityTier;

  @ApiPropertyOptional({ example: 'BASIC', description: 'Lọc theo trình độ tối thiểu (văn bằng đã duyệt)' })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(40)
  doctorGroup?: DoctorPriceGroup;

  @ApiPropertyOptional({
    description: 'Chỉ hiển thị bác sĩ còn slot tiếp nhận hộ gia đình',
    example: true,
  })
  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true')
  @IsBoolean()
  onlyAvailable?: boolean;

  @ApiPropertyOptional({
    description: 'Trang hiện tại (bắt đầu từ 1)',
    default: 1,
    example: 1,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({
    description: 'Số lượng bác sĩ mỗi trang (tối đa 50)',
    default: 10,
    example: 10,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number = 10;

  @ApiPropertyOptional({
    description: 'Trường sắp xếp kết quả',
    enum: DoctorSortBy,
    default: DoctorSortBy.RATING_AVG,
  })
  @IsOptional()
  @IsEnum(DoctorSortBy)
  sortBy?: DoctorSortBy = DoctorSortBy.RATING_AVG;

  @ApiPropertyOptional({
    description: 'Thứ tự sắp xếp (asc: tăng dần, desc: giảm dần)',
    enum: SortOrder,
    default: SortOrder.DESC,
  })
  @IsOptional()
  @IsEnum(SortOrder)
  sortOrder?: SortOrder = SortOrder.DESC;
}
