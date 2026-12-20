import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  DoctorClinicalTier,
  FacilityCategory,
  FacilityOwnershipType,
  FacilityTechnicalLevel,
  HospitalGrade,
} from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
} from 'class-validator';

const CODE_REGEX = /^[A-Z][A-Z0-9_]{1,39}$/;
const CODE_MSG =
  'Mã phải bắt đầu bằng chữ cái in hoa, chỉ gồm chữ in hoa, số và dấu gạch dưới (2-40 ký tự).';

const trimStr = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

export class CreateFacilityPricingTierDto {
  @ApiProperty({ example: 'INTERNATIONAL_HOSPITAL' })
  @Transform(trimStr)
  @IsString()
  @Matches(CODE_REGEX, { message: CODE_MSG })
  code!: string;

  @ApiProperty({ example: 'Bệnh viện Quốc tế' })
  @Transform(trimStr)
  @IsString()
  @IsNotEmpty({ message: 'Tên hiển thị không được để trống.' })
  @MaxLength(120)
  nameVi!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trimStr)
  @IsString()
  @MaxLength(500)
  description?: string;

  @ApiPropertyOptional({ default: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  sortOrder?: number;
}

export class UpdateFacilityPricingTierDto {
  @ApiPropertyOptional({ description: 'Immutable; rejected if changed' })
  @IsOptional()
  @Transform(trimStr)
  @IsString()
  code?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trimStr)
  @IsString()
  @IsNotEmpty({ message: 'Tên hiển thị không được để trống.' })
  @MaxLength(120)
  nameVi?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trimStr)
  @IsString()
  @MaxLength(500)
  description?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  sortOrder?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class CreateDoctorPricingGroupDto {
  @ApiProperty({ example: 'GROUP_4' })
  @Transform(trimStr)
  @IsString()
  @Matches(CODE_REGEX, { message: CODE_MSG })
  code!: string;

  @ApiProperty({ example: 'Chuyên gia đầu ngành' })
  @Transform(trimStr)
  @IsString()
  @IsNotEmpty({ message: 'Tên hiển thị không được để trống.' })
  @MaxLength(120)
  nameVi!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trimStr)
  @IsString()
  @MaxLength(500)
  description?: string;

  @ApiProperty({ example: 5, minimum: 1 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  rankOrder!: number;

  @ApiPropertyOptional({ default: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  sortOrder?: number;
}

export class UpdateDoctorPricingGroupDto {
  @ApiPropertyOptional({ description: 'Immutable; rejected if changed' })
  @IsOptional()
  @Transform(trimStr)
  @IsString()
  code?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trimStr)
  @IsString()
  @IsNotEmpty({ message: 'Tên hiển thị không được để trống.' })
  @MaxLength(120)
  nameVi?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trimStr)
  @IsString()
  @MaxLength(500)
  description?: string;

  @ApiPropertyOptional({ minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  rankOrder?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  sortOrder?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class CreateFacilityTierCatalogDto {
  @ApiProperty()
  @Transform(trimStr)
  @IsString()
  @Matches(CODE_REGEX, { message: CODE_MSG })
  code!: string;

  @ApiProperty()
  @Transform(trimStr)
  @IsString()
  @IsNotEmpty({ message: 'Tên hạng không được để trống.' })
  @MaxLength(120)
  nameVi!: string;

  @ApiProperty({ enum: HospitalGrade })
  @IsEnum(HospitalGrade)
  hospitalGrade!: HospitalGrade;

  @ApiProperty({ enum: FacilityTechnicalLevel })
  @IsEnum(FacilityTechnicalLevel)
  technicalLevel!: FacilityTechnicalLevel;

  @ApiProperty({ enum: FacilityCategory })
  @IsEnum(FacilityCategory)
  facilityCategory!: FacilityCategory;

  @ApiPropertyOptional({ enum: FacilityOwnershipType, default: FacilityOwnershipType.ANY })
  @IsOptional()
  @IsEnum(FacilityOwnershipType)
  ownershipType?: FacilityOwnershipType;

  @ApiProperty({ example: 'CENTRAL' })
  @Transform(trimStr)
  @IsString()
  @IsNotEmpty()
  @MaxLength(40)
  pricingTier!: string;

  @ApiPropertyOptional({ default: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  sortOrder?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trimStr)
  @IsString()
  @MaxLength(500)
  description?: string;
}

export class UpdateFacilityTierCatalogDto {
  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trimStr)
  @IsString()
  code?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trimStr)
  @IsString()
  @IsNotEmpty({ message: 'Tên hạng không được để trống.' })
  @MaxLength(120)
  nameVi?: string;

  @ApiPropertyOptional({ enum: HospitalGrade })
  @IsOptional()
  @IsEnum(HospitalGrade)
  hospitalGrade?: HospitalGrade;

  @ApiPropertyOptional({ enum: FacilityTechnicalLevel })
  @IsOptional()
  @IsEnum(FacilityTechnicalLevel)
  technicalLevel?: FacilityTechnicalLevel;

  @ApiPropertyOptional({ enum: FacilityCategory })
  @IsOptional()
  @IsEnum(FacilityCategory)
  facilityCategory?: FacilityCategory;

  @ApiPropertyOptional({ enum: FacilityOwnershipType })
  @IsOptional()
  @IsEnum(FacilityOwnershipType)
  ownershipType?: FacilityOwnershipType;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trimStr)
  @IsString()
  @IsNotEmpty()
  @MaxLength(40)
  pricingTier?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  sortOrder?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trimStr)
  @IsString()
  @MaxLength(500)
  description?: string;
}

export class CreateDoctorGroupMappedCatalogDto {
  @ApiProperty()
  @Transform(trimStr)
  @IsString()
  @Matches(/^[A-Z][A-Z0-9_]{1,29}$/, { message: CODE_MSG })
  code!: string;

  @ApiProperty()
  @Transform(trimStr)
  @IsString()
  @IsNotEmpty({ message: 'Tên hiển thị không được để trống.' })
  @MaxLength(120)
  nameVi!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trimStr)
  @IsString()
  @MaxLength(40)
  shortName?: string;

  @ApiProperty({ example: 'GROUP_1' })
  @Transform(trimStr)
  @IsString()
  @IsNotEmpty()
  @MaxLength(40)
  priceGroup!: string;

  @ApiPropertyOptional({ default: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  sortOrder?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trimStr)
  @IsString()
  @MaxLength(500)
  description?: string;
}

export class UpdateDoctorGroupMappedCatalogDto {
  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trimStr)
  @IsString()
  code?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trimStr)
  @IsString()
  @IsNotEmpty({ message: 'Tên hiển thị không được để trống.' })
  @MaxLength(120)
  nameVi?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trimStr)
  @IsString()
  @MaxLength(40)
  shortName?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trimStr)
  @IsString()
  @IsNotEmpty()
  @MaxLength(40)
  priceGroup?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  sortOrder?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trimStr)
  @IsString()
  @MaxLength(500)
  description?: string;
}

export class CreateDoctorClinicalTierCatalogDto {
  @ApiProperty()
  @Transform(trimStr)
  @IsString()
  @Matches(/^[A-Z][A-Z0-9_]{1,29}$/, { message: CODE_MSG })
  code!: string;

  @ApiProperty({ enum: DoctorClinicalTier })
  @IsEnum(DoctorClinicalTier)
  clinicalTier!: DoctorClinicalTier;

  @ApiProperty()
  @Transform(trimStr)
  @IsString()
  @IsNotEmpty({ message: 'Tên hiển thị không được để trống.' })
  @MaxLength(120)
  nameVi!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trimStr)
  @IsString()
  @MaxLength(40)
  shortName?: string;

  @ApiPropertyOptional({ default: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  sortOrder?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trimStr)
  @IsString()
  @MaxLength(500)
  description?: string;
}

export class UpdateDoctorClinicalTierCatalogDto {
  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trimStr)
  @IsString()
  code?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trimStr)
  @IsString()
  @IsNotEmpty({ message: 'Tên hiển thị không được để trống.' })
  @MaxLength(120)
  nameVi?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trimStr)
  @IsString()
  @MaxLength(40)
  shortName?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  sortOrder?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trimStr)
  @IsString()
  @MaxLength(500)
  description?: string;
}
