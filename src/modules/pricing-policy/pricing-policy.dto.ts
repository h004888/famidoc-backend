import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { FacilityTier } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import {
  Equals,
  IsBoolean,
  IsDivisibleBy,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

const MAX_SURCHARGE = 50_000_000;
const AMOUNT_STEP = 1_000;

/** 6 câu message dùng chung cho validation phụ thu (khớp frontend). */
const MSG = {
  NOT_INT: 'Phụ thu phải là số nguyên.',
  MIN: 'Phụ thu không được nhỏ hơn 0 đ.',
  MAX: 'Phụ thu không được vượt quá 50.000.000 đ.',
  STEP: 'Phụ thu phải là bội số của 1.000 đ.',
  BASE: 'Dòng mức cơ bản phải bằng 0 đ.',
  NOTE: 'Ghi chú tối đa 500 ký tự.',
} as const;

export class SurchargeRateDto {
  @ApiProperty({ minimum: 0, description: 'Phụ thu mỗi lượt khám tại nhà (VND)' })
  @Type(() => Number)
  @IsInt({ message: MSG.NOT_INT })
  @Min(0, { message: MSG.MIN })
  @Max(MAX_SURCHARGE, { message: MSG.MAX })
  @IsDivisibleBy(AMOUNT_STEP, { message: MSG.STEP })
  homeVisitVnd!: number;

  @ApiProperty({ minimum: 0, description: 'Phụ thu mỗi lượt tư vấn video (VND)' })
  @Type(() => Number)
  @IsInt({ message: MSG.NOT_INT })
  @Min(0, { message: MSG.MIN })
  @Max(MAX_SURCHARGE, { message: MSG.MAX })
  @IsDivisibleBy(AMOUNT_STEP, { message: MSG.STEP })
  videoVnd!: number;
}

/** Dòng mức cơ bản (STANDARD_CLINIC / BASIC) bắt buộc bằng 0. */
export class ZeroSurchargeRateDto {
  @ApiProperty({ minimum: 0, description: 'Phụ thu mỗi lượt khám tại nhà (VND)' })
  @Type(() => Number)
  @IsInt({ message: MSG.NOT_INT })
  @Equals(0, { message: MSG.BASE })
  homeVisitVnd!: number;

  @ApiProperty({ minimum: 0, description: 'Phụ thu mỗi lượt tư vấn video (VND)' })
  @Type(() => Number)
  @IsInt({ message: MSG.NOT_INT })
  @Equals(0, { message: MSG.BASE })
  videoVnd!: number;
}

export class FacilityTierSurchargesDto {
  @ValidateNested() @Type(() => ZeroSurchargeRateDto) STANDARD_CLINIC!: ZeroSurchargeRateDto;
  @ValidateNested() @Type(() => SurchargeRateDto) PREMIUM_PRIVATE!: SurchargeRateDto;
  @ValidateNested() @Type(() => SurchargeRateDto) PROVINCIAL!: SurchargeRateDto;
  @ValidateNested() @Type(() => SurchargeRateDto) CENTRAL!: SurchargeRateDto;
}

export class DoctorGroupSurchargesDto {
  @ValidateNested() @Type(() => ZeroSurchargeRateDto) BASIC!: ZeroSurchargeRateDto;
  @ValidateNested() @Type(() => SurchargeRateDto) GROUP_1!: SurchargeRateDto;
  @ValidateNested() @Type(() => SurchargeRateDto) GROUP_2!: SurchargeRateDto;
  @ValidateNested() @Type(() => SurchargeRateDto) GROUP_3!: SurchargeRateDto;
}

export class PublishPricingPolicyDto {
  @ApiProperty({ type: FacilityTierSurchargesDto })
  @ValidateNested()
  @Type(() => FacilityTierSurchargesDto)
  facilityTierSurcharges!: FacilityTierSurchargesDto;

  @ApiProperty({ type: DoctorGroupSurchargesDto })
  @ValidateNested()
  @Type(() => DoctorGroupSurchargesDto)
  doctorGroupSurcharges!: DoctorGroupSurchargesDto;

  @ApiPropertyOptional({ description: 'Ghi chú thay đổi', maxLength: 500 })
  @IsOptional()
  @IsString()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @MaxLength(500, { message: MSG.NOTE })
  note?: string;
}

export class DeclareFacilityTierDto {
  @ApiProperty({
    enum: FacilityTier,
    description: 'Hạng CSYT tự khai (cần Admin xác nhận nếu cao hơn phòng khám thường)',
  })
  @IsEnum(FacilityTier)
  facilityTier!: FacilityTier;
}

export class AdminSetFacilityTierDto {
  @ApiPropertyOptional({ enum: FacilityTier })
  @IsOptional()
  @IsEnum(FacilityTier)
  facilityTier?: FacilityTier;

  @ApiPropertyOptional({
    description: 'UUID hạng CSYT trong bảng facility_tier_catalogs (tự đồng bộ facilityTier & technicalLevel)',
  })
  @IsOptional()
  @IsUUID('4', { message: 'Mã hạng cơ sở y tế không hợp lệ.' })
  facilityTierId?: string;

  @ApiProperty({ description: 'true = xác nhận hạng (có hiệu lực tính giá); false = bỏ xác nhận' })
  @IsBoolean()
  verified!: boolean;
}
