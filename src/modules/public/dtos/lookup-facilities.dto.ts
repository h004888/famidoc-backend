import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import type { FacilityTier } from '../../pricing-policy/pricing-tiers';

export class LookupHealthcareFacilitiesDto {
  @ApiPropertyOptional({
    description: 'Từ khóa tìm kiếm theo tên cơ sở y tế',
    example: 'Bạch Mai',
    maxLength: 100,
  })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString({ message: 'Từ khóa tìm kiếm phải là chuỗi ký tự' })
  @MaxLength(100, { message: 'Từ khóa tìm kiếm tối đa 100 ký tự' })
  search?: string;

  @ApiPropertyOptional({
    description: 'Lọc theo tỉnh/thành phố của cơ sở y tế',
    example: 'Hà Nội',
  })
  @IsOptional()
  @IsString()
  city?: string;

  @ApiPropertyOptional({
    example: 'CENTRAL',
    description: 'Lọc theo hạng cơ sở y tế',
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(40)
  facilityTier?: FacilityTier;

  @ApiPropertyOptional({
    description: 'Chỉ hiển thị cơ sở y tế có ít nhất 1 bác sĩ gia đình đang hoạt động',
    example: true,
  })
  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true')
  @IsBoolean()
  onlyWithDoctors?: boolean;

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
    description: 'Số lượng cơ sở y tế mỗi trang (tối đa 50)',
    default: 10,
    example: 10,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number = 10;
}
